// Lock files for the map scripts: one extraction or bake per world (<tiles root>/<world>/.map-world.lock,
// scripts/map-extract.mjs and scripts/map-lod.mjs), one refresh pass per tiles root (scripts/map-refresh.mjs).
//
// A holder touches its lock file every HEARTBEAT_MS, from a worker thread so that long synchronous work
// on its main thread (checking thousands of packs) cannot make it look gone. A lock is stale, and
// replaced, once its holder is known to be gone (no such process) or it has not been touched for
// STALE_MS: a holder that was killed, crashed or lost power stops touching it. The age alone decides
// when the process id cannot (Windows reuses process ids quickly, so a dead holder's id may belong to
// another process by now).
import { randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { Worker } from "node:worker_threads";

export const HEARTBEAT_MS = 15_000, STALE_MS = 120_000;

/** The lock's contents ({ token, pid, startedAt, ... }), or null when it is missing or unreadable. */
export function readLock(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

/** False only when no process has this id; permission errors mean one does (another user's). */
function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; }
}

/**
 * Takes the lock at `file` (its folder must exist): { token, release } when taken, { busy: holder }
 * when a live holder has it (holder: its contents, or { unknown: true } while it is being written).
 * `info` is recorded alongside (shown to whoever finds the lock busy). The lock is released on exit.
 */
export function takeLock(file, info = {}) {
  const token = randomBytes(8).toString("hex");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, "wx");
      try { writeSync(fd, JSON.stringify({ token, pid: process.pid, startedAt: new Date().toISOString(), ...info })); } finally { closeSync(fd); }
      return { token, release: hold(file, token) };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    let touched;
    try { touched = statSync(file).mtimeMs; } catch { continue; } // released meanwhile: try again
    const holder = readLock(file);
    // Unreadable: being written this very moment, unless it was left half-written long ago.
    const stale = Date.now() - touched > STALE_MS || (holder !== null && !processExists(holder.pid));
    if (!stale) return { busy: holder ?? { unknown: true } };
    rmSync(file, { force: true });
  }
  return { busy: readLock(file) ?? { unknown: true } };
}

/** The heartbeat thread: touches the lock while it still holds the token (another holder's is left alone). */
const HEARTBEAT_THREAD = `
const { workerData: { file, token, interval } } = require("node:worker_threads");
const { readFileSync, utimesSync } = require("node:fs");
setInterval(() => {
  let holder = null;
  try { holder = JSON.parse(readFileSync(file, "utf8")); } catch { return; }
  if (holder?.token !== token) return;
  try { const now = new Date(); utimesSync(file, now, now); } catch { /* touched again next time */ }
}, interval);
`;

/**
 * Touches the lock every HEARTBEAT_MS while it holds `token`; returns a function that stops. A parent may
 * pass its token down to a child, which then keeps the lock alive too while the parent waits for it.
 * The thread does not keep the process alive and ends with it.
 */
export function heartbeat(file, token, interval = HEARTBEAT_MS) {
  const thread = new Worker(HEARTBEAT_THREAD, { eval: true, workerData: { file, token, interval } });
  thread.on("error", () => { /* the lock then ages; a holder this broken is replaced after STALE_MS */ });
  thread.unref();
  return () => { void thread.terminate(); };
}

/** Keeps a lock this process took alive and releases it on exit; returns the release (removes the file only while it holds `token`). */
function hold(file, token) {
  const stop = heartbeat(file, token);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    stop();
    process.off("exit", release);
    if (readLock(file)?.token === token) rmSync(file, { force: true });
  };
  process.on("exit", release);
  return release;
}

/** True while `file` is held with `token` (a parent passed its lock down). */
export function holdsLock(file, token) {
  return typeof token === "string" && token.length > 0 && readLock(file)?.token === token;
}

/** Ctrl+C, a closed console or a service stop end the process through "exit", so its locks are released. */
export function exitOnSignals() {
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) {
    try { process.on(signal, () => process.exit(130)); } catch { /* not supported on this platform */ }
  }
}
