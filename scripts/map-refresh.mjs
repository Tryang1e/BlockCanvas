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
// The tiles root: --root, else BLOCKCANVAS_MAP_TILES_DIR, else tiles-v2 in the map cache (BLOCKCANVAS_MAP_CACHE_DIR, else
// .blockcanvas-map-cache), in tile version 2. Sites built before version 2 read tiles-v1 instead: while that folder
// is there and no root is configured, a pass first brings it up to date in version 1, as a pass of its own (see
// "tiles-v1" below). Delete tiles-v1 once every site reads version 2.
// One pass at a time per tiles root (lock file .map-refresh.lock, scripts/map-lock.mjs); after
// --budget-minutes a pass starts no more worlds (they come first next time), and a world's extraction
// (with its bake) running longer than --world-timeout-minutes is stopped with everything it started.
// Reads world files only; writes below the tiles root and to --log. Exits with 1 when a world failed or
// a pass has been holding the lock for over 3 hours ("stuck"). Worlds read with errors, with chunks in
// formats the extractor does not decode, or with blocks the registry does not know are logged every pass
// as "warn" (their regions are tried again; the pass still succeeds); a world another run is extracting
// or baking right now is "busy".
//
// Worlds deleted for good: deleting one (src/lib/map-tiles/cleanup.ts) removes its map and leaves a
// tombstone, <tiles root>/.removed/<world>. Each pass removes the map of every tombstoned world again, under
// its world lock (a map another run is writing waits for a later pass: "removing"), then drops the
// tombstone ("removed"). While the deleted world's own game folder is still there it is not mapped again
// and its tombstone stays; a game folder made after the deletion is a new world and gets a new map.
//
//   node scripts/map-refresh.mjs [--all | --worlds a,b] [--threads n] [--budget-minutes n] [--world-timeout-minutes n]
//        [--root tiles dir] [--tile-format 1|2] [--worlds-dir dir] [--log file] [--verbose] [--dry-run]
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { killTree } from "./map-extract-lib.mjs";
import { exitOnSignals, takeLock } from "./map-lock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : fallback; };
const flag = name => args.includes(`--${name}`);
const usage = message => { console.error(`${message}\nUsage: node scripts/map-refresh.mjs [--all | --worlds a,b] [--threads n] [--budget-minutes n] [--world-timeout-minutes n] [--root dir] [--tile-format 1|2] [--worlds-dir dir] [--log file] [--verbose] [--dry-run]`); process.exit(2); };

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

const cacheDir = path.resolve(root, process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache");
const configuredRoot = opt("root") ?? tilesDirSetting();
const tilesRoot = path.resolve(root, configuredRoot || path.join(cacheDir, "tiles-v2"));
/** Tile version for the extractor; by default it picks (scripts/map-extract.mjs: 1 in tiles-v1, else 2). */
const tileFormat = opt("tile-format");
if (tileFormat !== undefined && tileFormat !== "1" && tileFormat !== "2") usage("--tile-format must be 1 or 2");
const worldsDir = path.resolve(root, opt("worlds-dir", path.join("MC_SER", "Server", "world", "dimensions", "minecraft")));
const threads = Number(opt("threads", 2)), budgetMinutes = Number(opt("budget-minutes", 10)), worldTimeoutMinutes = Number(opt("world-timeout-minutes", 120));
if (!Number.isInteger(threads) || threads < 1 || threads > 16) usage("--threads must be 1..16");
if (!Number.isFinite(budgetMinutes) || budgetMinutes < 0) usage("--budget-minutes must be a number >= 0");
if (!Number.isFinite(worldTimeoutMinutes) || worldTimeoutMinutes <= 0) usage("--world-timeout-minutes must be a number > 0");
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

// ---- tiles-v1, while sites built before tile version 2 read it (src/lib/map-tiles/root.ts pointed there)
// Without a configured root, a pass first brings tiles-v1 up to date in version 1: this script again with --root
// tiles-v1 (its own lock and log lines). Those sites remove a world deleted for good from tiles-v1 only, so its
// tombstones are copied here first: the world's map here goes too (below).
const legacyRoot = configuredRoot ? null : path.join(cacheDir, "tiles-v1");
if (legacyRoot && existsSync(legacyRoot)) {
  if (!flag("dry-run")) {
    try {
      for (const entry of readdirSync(path.join(legacyRoot, ".removed"), { withFileTypes: true })) {
        const target = path.join(tilesRoot, ".removed", entry.name);
        if (!entry.isFile() || !SERVABLE.test(entry.name) || existsSync(target)) continue;
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(path.join(legacyRoot, ".removed", entry.name), target);
      }
    } catch { /* no tombstones there */ }
  }
  const passOn = args.filter((arg, i) => arg !== "--tile-format" && !(args[i - 1] === "--tile-format" && !arg.startsWith("--")));
  const legacy = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...passOn, "--root", legacyRoot, "--tile-format", "1"],
    { cwd: root, stdio: "inherit", windowsHide: true });
  if (legacy.status !== 0) process.exitCode = 1; // reported by its own lines; this pass still runs
}

// Worlds deleted for good (src/lib/map-tiles/cleanup.ts): their maps go this pass (below, under the pass lock).
const NOT_WORLDS = new Set(["client"]); // beside the worlds in the tiles root: the renderer's assets
const tombstonesDir = path.join(tilesRoot, ".removed"), tombstoneOf = name => path.join(tombstonesDir, name);
const tombstones = (() => {
  try { return readdirSync(tombstonesDir, { withFileTypes: true }).filter(d => d.isFile() && SERVABLE.test(d.name) && !NOT_WORLDS.has(d.name)).map(d => d.name).sort(); }
  catch { return []; }
})();
/** When the world was deleted: the tombstone's time, else when the tombstone was written. */
const deletedAt = name => {
  try { const at = Date.parse(JSON.parse(readFileSync(tombstoneOf(name), "utf8")).at); if (Number.isFinite(at)) return at; } catch { /* unreadable */ }
  return mtime(tombstoneOf(name));
};
/** Deleted worlds whose own game folder is still there (made before the deletion): not mapped again until it goes. */
const notYetGone = new Set(tombstones.filter(name => {
  try { const folder = statSync(sourceDir(name)); return (folder.birthtimeMs || folder.mtimeMs) <= deletedAt(name); } catch { return false; }
}));

let candidates = opt("worlds")?.split(",").map(name => name.trim()).filter(Boolean);
if (!candidates) {
  const mapped = subdirs(tilesRoot).filter(isMapped).sort((a, b) => mtime(manifestOf(a)) - mtime(manifestOf(b)));
  const unmapped = flag("all") ? subdirs(worldsDir).filter(name => !isMapped(name) && hasRegions(name)).map(name => [name, regionFiles(name)]).sort((a, b) => a[1] - b[1]).map(([name]) => name) : [];
  candidates = [...mapped, ...unmapped];
}
/** Mapped worlds whose folder is gone, and requested names without a world folder (or not servable); not the deleted ones. */
const missing = candidates.filter(name => !hasRegions(name) && !tombstones.includes(name));
// A deleted world made again under its name starts over: its old map goes first.
let worlds = candidates.filter(name => hasRegions(name) && !notYetGone.has(name)).map(name => ({ name, new: !isMapped(name) || tombstones.includes(name) }));
if (flag("dry-run")) {
  console.log(JSON.stringify({ tilesRoot, ...(tileFormat ? { tileFormat: Number(tileFormat) } : {}), worldsDir, worlds, missing, ...(tombstones.length ? { removing: tombstones } : {}) }));
  process.exit();
}

const passStarted = performance.now();
const seconds = since => +((performance.now() - since) / 1000).toFixed(1);
if (!worlds.length && !tombstones.length) { log({ pass: "done", worlds: 0, ...(missing.length ? { missing } : {}), seconds: seconds(passStarted) }); process.exit(); }

// ---- one pass at a time (a holder that died stops touching the lock and is replaced after 2 minutes)
mkdirSync(tilesRoot, { recursive: true });
exitOnSignals();
const lock = takeLock(path.join(tilesRoot, ".map-refresh.lock"), { by: "map-refresh" });
if (lock.busy) {
  // A live pass this old is not making progress (worlds time out after --world-timeout-minutes): say so loudly.
  const since = Date.parse(lock.busy.startedAt ?? "");
  if (Number.isFinite(since) && Date.now() - since > 3 * 3600_000) { log({ pass: "stuck", holder: lock.busy.pid ?? "unknown", since: lock.busy.startedAt }); process.exit(1); }
  log({ pass: "busy", holder: lock.busy.pid ?? "unknown" });
  process.exit();
}

// ---- the maps of worlds deleted for good, removed under their world lock: never from under an extraction or bake
const removed = [], removing = [];
for (const name of tombstones) {
  try {
    const folder = path.join(tilesRoot, name);
    if (existsSync(folder)) {
      const worldLock = takeLock(path.join(folder, ".map-world.lock"), { by: "map-refresh", removing: true });
      if (worldLock.busy) { removing.push(name); continue; } // another run is writing it: a later pass
      try { rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
      finally { worldLock.release(); } // gone with the folder (this stops its heartbeat), or left for a later pass
    }
    if (notYetGone.has(name)) { removing.push(name); continue; } // kept until the game folder goes
    rmSync(tombstoneOf(name), { force: true });
    removed.push(name);
  } catch (error) { // a file held open, say: the tombstone stays for a later pass
    log({ world: name, status: "remove-failed", error: error.message });
    removing.push(name);
  }
}
worlds = worlds.filter(world => !removing.includes(world.name)); // a new world whose old map is still there: next pass

// ---- the pass
/**
 * Runs the extractor on one world (it bakes the LOD itself); resolves with its output once it exits.
 * One running longer than --world-timeout-minutes is stopped with its bake (timedOut).
 */
function extract(world) {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(process.execPath, [path.join(root, "scripts", "map-extract.mjs"), "--world", sourceDir(world.name), "--out", tilesRoot, "--incremental", "--threads", String(threads),
      ...(tileFormat ? ["--tile-format", tileFormat] : [])],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, worldTimeoutMinutes * 60_000);
    child.stdout.setEncoding("utf8").on("data", chunk => { out = (out + chunk).slice(-(4 << 20)); });
    child.stderr.setEncoding("utf8").on("data", chunk => { err = (err + chunk).slice(-8192); if (interactive) process.stderr.write(chunk); });
    child.on("error", error => { clearTimeout(timer); resolve({ code: null, out, err: `${err}\n${error.message}`, seconds: seconds(started), timedOut }); });
    child.on("close", code => { clearTimeout(timer); resolve({ code, out, err, seconds: seconds(started), timedOut }); });
  });
}
/** Exit code of an extractor that found its world locked by another run (scripts/map-extract.mjs). */
const WORLD_BUSY = 75;
const summaryOf = out => { try { return JSON.parse(out.trim().split("\n").at(-1)); } catch { return null; } };
/** The error line of a run that died before its summary (node prints "Error: ..." below the source line). */
const errorOf = run => {
  const lines = run.err.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.findLast(line => /^\w*Error\b/.test(line)) ?? lines.at(-1) ?? `extractor exited with ${run.code}`;
};

let changed = 0, failed = 0, warned = 0;
const notStarted = [], busy = [];
for (const world of worlds) {
  if (performance.now() - passStarted > budgetMinutes * 60_000) { notStarted.push(world.name); continue; }
  const run = await extract(world), summary = summaryOf(run.out);
  const entry = { world: world.name, ...(world.new ? { new: true } : {}), seconds: run.seconds };
  let didWork = false;
  if (run.timedOut) Object.assign(entry, { status: "failed", error: `stopped after ${worldTimeoutMinutes} minutes` });
  else if (run.code === WORLD_BUSY) { busy.push(world.name); continue; } // a manual run has it: next pass
  else if (!summary) Object.assign(entry, { status: "failed", error: errorOf(run) });
  else {
    const lod = summary.lod ?? {};
    // Problems that do not stop the map but should not go unnoticed: logged every pass until they are gone.
    const warnings = {
      ...(summary.readErrors ? { readErrors: summary.readErrors, regionsWithErrors: summary.regionsWithErrors } : {}),
      ...(summary.unsupportedChunks ? { unsupportedChunks: summary.unsupportedChunks } : {}),
      ...(summary.unknownStates ? { unknownStates: summary.unknownStates, unknownSample: summary.unknownSample } : {}),
      ...(lod.badPacks || lod.badTiles ? { lodInputDamaged: { badPacks: lod.badPacks ?? 0, badTiles: lod.badTiles ?? 0 } } : {}),
    };
    entry.status = lod.error ? "bake-failed" : Object.keys(warnings).length ? "warn" : "ok";
    entry.regions = `${summary.regionsBuilt}/${summary.regionsTotal}`; // re-extracted / all
    if (summary.packsPruned) entry.regionsRemoved = summary.packsPruned;
    Object.assign(entry, warnings);
    entry.lod = lod.error ? { error: lod.error } : lod.skipped ? { skipped: lod.skipped }
      : { regionsDrawn: lod.regionsDrawn, packsWritten: lod.packsWritten, packsRemoved: lod.packsRemoved, seconds: lod.seconds };
    didWork = summary.regionsBuilt > 0 || summary.packsPruned > 0 || lod.packsWritten > 0 || lod.packsRemoved > 0;
  }
  if (didWork) changed++;
  if (entry.status === "warn") warned++;
  else if (entry.status !== "ok") failed++;
  if (didWork || entry.status !== "ok" || entry.lod?.skipped || flag("verbose")) log(entry);
}
log({
  pass: "done", worlds: worlds.length, changed, failed, ...(warned ? { warned } : {}), ...(busy.length ? { busy } : {}),
  ...(notStarted.length ? { notStarted } : {}), ...(missing.length ? { missing } : {}), ...(removed.length ? { removed } : {}),
  ...(removing.length ? { removing } : {}), seconds: seconds(passStarted),
});
if (failed) process.exitCode = 1;
