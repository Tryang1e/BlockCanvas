import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

export function isNextProductionStart(args) {
  return args.some((arg, index) => /(?:^|\/)node_modules\/next\/dist\/bin\/next(?:\.js)?$/.test(arg.replaceAll('\\', '/')) && args[index + 1] === 'start');
}

/** Load an existing credential only; never start a compiler or change a port. */
export function loadWebCompilerCredential(env, root) {
  if (env.MAP_PROVIDER === 'dynmap' || env.BLOCKCANVAS_NATIVE_MAP_ENABLED === '0' || env.BLOCKCANVAS_MAP_COMPILER !== '1') return;
  let token = env.BLOCKCANVAS_MAP_COMPILER_TOKEN;
  if (!token) {
    const file = env.BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE;
    if (!file) throw new Error('Map compiler credential missing: configure BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE before starting the web server.');
    try { token = parse(readFileSync(resolve(root, file))).BLOCKCANVAS_MAP_COMPILER_TOKEN; }
    catch { throw new Error('Cannot read the protected map compiler credential file. Check this account\'s file access.'); }
  }
  if (!/^[a-f0-9]{64}$/.test(token || '')) throw new Error('Invalid map compiler credential.');
  env.BLOCKCANVAS_MAP_COMPILER_TOKEN = token;
}
