import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import nextEnv from '@next/env';
import { isSupportedNodeVersion } from './run-node.mjs';
import { loadWebCompilerCredential } from './web-compiler-environment.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));
const runtimeFiles = [
  'scripts/native-map-compiler.mjs',
  'scripts/native-map-register.mjs',
  'scripts/native-map-worker.mjs',
  'scripts/native-map-zone-worker.mjs',
  'src/lib/native-map/compiler-service.ts',
  'src/lib/native-map/compiler-protocol.ts',
];
const isFile = file => { try { return statSync(file).isFile(); } catch { return false; } };

/** Build an explicit foreground launch; never log the returned environment. */
export function createMapCompilerLaunchPlan(root, environment, dependencies = {}) {
  const env = { ...environment }, cwd = resolve(root);
  if (env.MAP_PROVIDER === 'dynmap' || env.BLOCKCANVAS_NATIVE_MAP_ENABLED === '0' || env.BLOCKCANVAS_MAP_COMPILER !== '1') {
    throw new Error('Map compiler is disabled in the existing configuration.');
  }
  const port = Number(env.BLOCKCANVAS_MAP_COMPILER_PORT || 3019);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid configured map compiler port.');
  // Match the web application's world-directory default, independently of the
  // frozen renderer location. All cache, worker and transfer budgets pass through.
  env.MC_SERVER_DIR ||= join(cwd, 'MC_SER', 'Server');
  if (!isAbsolute(env.MC_SERVER_DIR)) throw new Error('MC_SERVER_DIR must be an absolute server directory.');
  const runtimeRoot = resolve(cwd, env.BLOCKCANVAS_MAP_RUNTIME_DIR || '.');
  const checkFile = dependencies.isFile ?? isFile;
  if (!runtimeFiles.every(file => checkFile(join(runtimeRoot, file)))) {
    throw new Error('Configured map renderer runtime is incomplete. Restore the validated runtime before starting it.');
  }
  (dependencies.loadCredential ?? loadWebCompilerCredential)(env, cwd);
  return {
    executable: dependencies.executable ?? process.execPath,
    args: ['--experimental-transform-types', '--import', pathToFileURL(join(runtimeRoot, 'scripts/native-map-register.mjs')).href,
      join(runtimeRoot, 'scripts/native-map-compiler.mjs')],
    options: { cwd, env, stdio: 'inherit', windowsHide: true, detached: false, shell: false },
  };
}

/** Called only by the explicit command. Importing this file never starts work. */
export function launchMapCompiler(plan, dependencies = {}) {
  const createProcess = dependencies.spawn ?? spawn, control = dependencies.control ?? process;
  const reportError = dependencies.reportError ?? (message => console.error(message));
  const child = createProcess(plan.executable, plan.args, plan.options);
  const handlers = new Map();
  const cleanup = () => { for (const [signal, handler] of handlers) control.removeListener(signal, handler); };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const handler = () => { if (!child.killed) child.kill(signal); };
    handlers.set(signal, handler); control.on(signal, handler);
  }
  let failed = false;
  child.once('error', () => {
    failed = true; cleanup(); control.exitCode = 1;
    reportError('[map:compiler] Unable to start the configured compiler. Check the Node runtime and file access.');
  });
  child.once('close', (code, signal) => {
    cleanup();
    if (!failed) control.exitCode = code ?? (signal ? 128 + (constants.signals[signal] || 1) : 1);
  });
  return child;
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    if (!isSupportedNodeVersion(process.version)) throw new Error('Use npm run map:compiler with the verified Node 24 runtime.');
    // Use the same production .env precedence as `npm start`. This only reads
    // configuration; no server is touched until the foreground child is spawned.
    const env = nextEnv.loadEnvConfig(projectRoot, false).combinedEnv;
    launchMapCompiler(createMapCompilerLaunchPlan(projectRoot, env));
  } catch (error) {
    console.error(`[map:compiler] ${error instanceof Error ? error.message : 'Unable to prepare the configured compiler.'}`);
    process.exitCode = 1;
  }
}
