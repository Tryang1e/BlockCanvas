import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import nextEnv from '@next/env';
import { isNextProductionStart, loadWebCompilerCredential } from './web-compiler-environment.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));
const portableNode = join(projectRoot, 'tools', 'node-v24.22.1', 'node.exe');

export function isSupportedNodeVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major === 24 && (minor > 22 || (minor === 22 && patch >= 1));
}

function run(args) {
  if (!args.length) {
    throw new Error('Usage: node scripts/run-node.mjs <Node options or script> [arguments]');
  }

  const executable = process.platform === 'win32' && existsSync(portableNode)
    ? portableNode
    : process.execPath;
  const check = spawnSync(executable, ['--version'], {
    encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  if (check.error || check.status !== 0) {
    throw new Error(`Cannot verify Node at ${executable}: ${check.error?.message || check.stderr || 'version check failed'}`);
  }
  const version = check.stdout.trim();
  if (!isSupportedNodeVersion(version)) {
    throw new Error(
      `Node >=24.22.1 <25 is required; found ${version} at ${executable}. ` +
      (process.platform === 'win32'
        ? 'Install the verified portable runtime at tools/node-v24.22.1/node.exe or use a supported Node 24 runtime.'
        : 'Switch to a supported Node 24 runtime before running this command.'),
    );
  }

  // Scope PATH to this command so its workers also resolve the patched runtime.
  // Do not change the machine's Node installation or any running application.
  const env = { ...process.env, NODE: executable, npm_node_execpath: executable };
  if (isNextProductionStart(args)) {
    Object.assign(env, nextEnv.loadEnvConfig(projectRoot, false).combinedEnv);
    loadWebCompilerCredential(env, projectRoot);
  }
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  env[pathKey] = `${dirname(executable)}${delimiter}${env[pathKey] || ''}`;
  const child = spawn(executable, args, { stdio: 'inherit', windowsHide: true, env });
  let spawnFailed = false;
  const handlers = new Map();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const forward = () => child.kill(signal);
    handlers.set(signal, forward);
    process.on(signal, forward);
  }
  const cleanup = () => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
  };
  child.once('error', (error) => {
    spawnFailed = true;
    cleanup();
    console.error(`[run-node] ${error.message}`);
    process.exitCode = 1;
  });
  child.once('close', (code, signal) => {
    cleanup();
    if (spawnFailed) return;
    if (signal) {
      process.exitCode = 128 + (constants.signals[signal] || 1);
      // Preserve signal termination for POSIX supervisors. Windows reports the
      // conventional exit code because it does not implement POSIX signals.
      if (process.platform !== 'win32') process.kill(process.pid, signal);
    } else {
      process.exitCode = code ?? 1;
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(`[run-node] ${error.message}`);
    process.exitCode = 1;
  }
}
