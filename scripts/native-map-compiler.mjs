import path from 'node:path';
import { startMapCompiler } from '../src/lib/native-map/compiler-service.ts';
import { compilerConfiguration } from '../src/lib/native-map/compiler-protocol.ts';

if (process.env.MAP_PROVIDER === 'dynmap' || process.env.BLOCKCANVAS_NATIVE_MAP_ENABLED === '0') {
  throw new Error('Map compiler is disabled in the existing configuration.');
}
const { port, token } = compilerConfiguration(process.env);
const sourceRoot = process.env.MC_SERVER_DIR;
if (!sourceRoot || !path.isAbsolute(sourceRoot)) throw new Error('An absolute MC_SERVER_DIR is required for the map compiler');
const service = await startMapCompiler({ sourceRoot, cacheDir: path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || '.blockcanvas-map-cache'), port, token });
console.log(JSON.stringify({ event: 'map-compiler-listening', pid: process.pid, host: '127.0.0.1', port, at: new Date().toISOString() }));
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (closing) return; closing = true;
  try { await service.close(); process.exitCode = 0; } catch { process.exitCode = 1; }
});
