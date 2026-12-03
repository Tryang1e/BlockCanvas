// BlockCanvas map refresh (prototype): one pass that brings the tile maps up to date.
//
// Runs the extractor incrementally on each mapped world (scripts/map-extract.mjs --incremental): it
// re-extracts only regions whose files changed, then bakes the far-view images (scripts/map-lod.mjs).
// Windows Task Scheduler runs a pass every few minutes through scripts/run-map-refresh.vbs (no console
// window); see docs/reference/map-tiles-api.md "자동 갱신".
//
// Worlds: by default every world that already has a map (<tiles root>/<world>/manifest.json) and whose
// world folder still exists, longest unrefreshed first. --all also maps worlds without one (a first full
// extraction each: slow for big or scattered worlds), smallest first; --worlds a,b runs just those.
// One pass at a time per tiles root (lock file .map-refresh.lock); after --budget-minutes a pass starts
// no more worlds (they come first next time). Reads world files only; writes below the tiles root and to
// --log. Exits with 1 when a world failed.
//
//   node scripts/map-refresh.mjs [--all | --worlds a,b] [--threads n] [--budget-minutes n]
//        [--root tiles dir] [--worlds-dir dir] [--log file] [--verbose] [--dry-run]
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : fallback; };
const flag = name => args.includes(`--${name}`);
const usage = message => { console.error(`${message}\nUsage: node scripts/map-refresh.mjs [--all | --worlds a,b] [--threads n] [--budget-minutes n] [--root dir] [--worlds-dir dir] [--log file] [--verbose] [--dry-run]`); process.exit(2); };

/** BLOCKCANVAS_MAP_TILES_DIR as the tile server gets it: the environment, else the .env files (only that key is read). */
function tilesDirSetting() {
  if (process.env.BLOCKCANVAS_MAP_TILES_DIR) return process.env.BLOCKCANVAS_MAP_TILES_DIR;
  for (const file of [".env.production.local", ".env.local", ".env.production", ".env"]) {
    let text;
    try { text = readFileSync(path.join(root, file), "utf8"); } catch { continue; }
    const match = /^[ \t]*(?:export[ \t]+)?BLOCKCANVAS_MAP_TILES_DIR[ \t]*=[ \t]*(.*)$/m.exec(text);
    if (!match) continue;
    const value = match[1].trim(), quoted = /^(['"`])(.*)\1$/.exec(value);
    return quoted ? quoted[2] : value.replace(/[ \t]+#.*$/, "");
  }
  return "";
}

const tilesRoot = path.resolve(root, opt("root") ?? (tilesDirSetting() || path.join(".blockcanvas-map-cache", "tiles-v1")));
const worldsDir = path.resolve(root, opt("worlds-dir", path.join("MC_SER", "Server", "world", "dimensions", "minecraft")));
const threads = Number(opt("threads", 2)), budgetMinutes = Number(opt("budget-minutes", 10));
if (!Number.isInteger(threads) || threads < 1 || threads > 16) usage("--threads must be 1..16");
if (!Number.isFinite(budgetMinutes) || budgetMinutes < 0) usage("--budget-minutes must be a number >= 0");
const logFile = opt("log") ? path.resolve(root, opt("log")) : null;
const interactive = process.stderr.isTTY;
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }

// ---- log: one JSON line per event on stdout, and with --log appended to a file (moved to .1 past 5 MiB)
const now = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
let logOpened = false;
function log(entry) {
  const line = JSON.stringify(entry);
  console.log(line);
  if (!logFile) return;
  if (!logOpened) {
    logOpened = true;
    mkdirSync(path.dirname(logFile), { recursive: true });
    try { if (statSync(logFile).size > 5 * 1048576) renameSync(logFile, `${logFile}.1`); } catch { /* no log yet, or it is open elsewhere */ }
  }
  appendFileSync(logFile, `${now()} [map] ${line}\n`);
}

// ---- worlds
const SERVABLE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/; // the tile server's world names (src/lib/map-tiles/pack-store.ts)
const sourceDir = name => path.join(worldsDir, name);
const hasRegions = name => SERVABLE.test(name) && existsSync(path.join(sourceDir(name), "region"));
const manifestOf = name => path.join(tilesRoot, name, "manifest.json");
const isMapped = name => existsSync(manifestOf(name));
const subdirs = dir => { try { return readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && SERVABLE.test(d.name)).map(d => d.name); } catch { return []; } };
const mtime = file => { try { return statSync(file).mtimeMs; } catch { return 0; } };
const regionFiles = name => { try { return readdirSync(path.join(sourceDir(name), "region")).filter(f => f.endsWith(".mca")).length; } catch { return 0; } };

let candidates = opt("worlds")?.split(",").map(name => name.trim()).filter(Boolean);
if (!candidates) {
  const mapped = subdirs(tilesRoot).filter(isMapped).sort((a, b) => mtime(manifestOf(a)) - mtime(manifestOf(b)));
  const unmapped = flag("all") ? subdirs(worldsDir).filter(name => !isMapped(name) && hasRegions(name)).map(name => [name, regionFiles(name)]).sort((a, b) => a[1] - b[1]).map(([name]) => name) : [];
  candidates = [...mapped, ...unmapped];
}
/** Mapped worlds whose folder is gone, and requested names without a world folder (or not servable). */
const missing = candidates.filter(name => !hasRegions(name));
const worlds = candidates.filter(name => hasRegions(name)).map(name => ({ name, new: !isMapped(name) }));
if (flag("dry-run")) { console.log(JSON.stringify({ tilesRoot, worldsDir, worlds, missing })); process.exit(0); }

const passStarted = performance.now();
const seconds = since => +((performance.now() - since) / 1000).toFixed(1);
if (!worlds.length) { log({ pass: "done", worlds: 0, ...(missing.length ? { missing } : {}), seconds: seconds(passStarted) }); process.exit(0); }

// ---- one pass at a time
const lockFile = path.join(tilesRoot, ".map-refresh.lock");
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };
const readLock = () => { try { return JSON.parse(readFileSync(lockFile, "utf8")); } catch { return null; } };
/** Takes the lock; returns the live holder's pid instead when another pass has it (a dead or 12 h old holder is replaced). */
function takeLock() {
  mkdirSync(tilesRoot, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = openSync(lockFile, "wx");
      try { writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })); } finally { closeSync(fd); }
      return null;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt > 0) return readLock()?.pid ?? "unknown"; // another pass replaced the same stale lock first
    }
    const holder = readLock();
    const since = holder ? Date.parse(holder.startedAt) : mtime(lockFile);
    // Unreadable: another pass is writing it right now, unless it was left half-written long ago.
    const stale = Date.now() - since > 12 * 3600_000 || (holder ? !alive(holder.pid) : Date.now() - since > 60_000);
    if (!stale) return holder?.pid ?? "unknown";
    rmSync(lockFile, { force: true });
  }
}
const busyWith = takeLock();
if (busyWith !== null) { log({ pass: "busy", holder: busyWith }); process.exit(0); }
const release = () => { if (readLock()?.pid === process.pid) rmSync(lockFile, { force: true }); };
process.on("exit", release);
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(signal, () => process.exit(130));

// ---- the pass
/** Runs the extractor on one world (it bakes the LOD itself); resolves with its output once it exits. */
function extract(world) {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(process.execPath, [path.join(root, "scripts", "map-extract.mjs"), "--world", sourceDir(world.name), "--out", tilesRoot, "--incremental", "--threads", String(threads)],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { out += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { err = (err + chunk).slice(-8192); if (interactive) process.stderr.write(chunk); });
    child.on("error", error => resolve({ code: null, out, err: `${err}\n${error.message}`, seconds: seconds(started) }));
    child.on("close", code => resolve({ code, out, err, seconds: seconds(started) }));
  });
}
const summaryOf = out => { try { return JSON.parse(out.trim().split("\n").at(-1)); } catch { return null; } };
/** The error line of a run that died before its summary (node prints "Error: ..." below the source line). */
const errorOf = run => {
  const lines = run.err.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.findLast(line => /^\w*Error\b/.test(line)) ?? lines.at(-1) ?? `extractor exited with ${run.code}`;
};

let changed = 0, failed = 0;
const notStarted = [];
for (const world of worlds) {
  if (performance.now() - passStarted > budgetMinutes * 60_000) { notStarted.push(world.name); continue; }
  const run = await extract(world), summary = summaryOf(run.out);
  const entry = { world: world.name, ...(world.new ? { new: true } : {}), seconds: run.seconds };
  let didWork = false;
  if (!summary) Object.assign(entry, { status: "failed", error: errorOf(run) });
  else {
    const lod = summary.lod ?? {};
    entry.status = lod.error ? "bake-failed" : "ok";
    entry.regions = `${summary.regionsBuilt}/${summary.regionsTotal}`; // re-extracted / all
    if (summary.packsPruned) entry.regionsRemoved = summary.packsPruned;
    if (summary.readErrors) entry.readErrors = summary.readErrors;
    entry.lod = lod.error ? { error: lod.error } : lod.skipped ? { skipped: lod.skipped }
      : { regionsDrawn: lod.regionsDrawn, packsWritten: lod.packsWritten, packsRemoved: lod.packsRemoved, seconds: lod.seconds };
    didWork = summary.regionsBuilt > 0 || summary.packsPruned > 0 || lod.packsWritten > 0 || lod.packsRemoved > 0;
  }
  if (didWork) changed++;
  if (entry.status !== "ok") failed++;
  if (didWork || entry.status !== "ok" || entry.lod?.skipped || flag("verbose")) log(entry);
}
log({ pass: "done", worlds: worlds.length, changed, failed, ...(notStarted.length ? { notStarted } : {}), ...(missing.length ? { missing } : {}), seconds: seconds(passStarted) });
process.exitCode = failed ? 1 : 0;
