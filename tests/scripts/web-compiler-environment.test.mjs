import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNextProductionStart, loadWebCompilerCredential } from '../../scripts/web-compiler-environment.mjs';

test('only Next production start loads compiler credentials', () => {
  assert.equal(isNextProductionStart(['--dns-result-order=ipv4first','node_modules/next/dist/bin/next','start','--hostname','localhost']), true);
  assert.equal(isNextProductionStart(['C:\\project\\node_modules\\next\\dist\\bin\\next','start']), true);
  for (const command of ['dev','build']) assert.equal(isNextProductionStart(['node_modules/next/dist/bin/next',command]), false);
  assert.equal(isNextProductionStart(['--test','test.mjs']), false);
});

test('web startup needs no retired compiler credential after switching to Dynmap', () => {
  for (const flags of [{ MAP_PROVIDER: 'dynmap' }, { BLOCKCANVAS_NATIVE_MAP_ENABLED: '0' }]) {
    const env = { ...flags, BLOCKCANVAS_MAP_COMPILER: '1', BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE: 'absent', BLOCKCANVAS_MAP_COMPILER_PORT: '3019', PORT: '3000' };
    const before = { ...env };
    assert.doesNotThrow(() => loadWebCompilerCredential(env, 'absent-project'));
    assert.deepEqual(env, before);
  }
});

test('manual start reads the existing key without modifying ports or writing it to configuration', () => {
  const root=mkdtempSync(join(tmpdir(),'map-start-'));
  try {
    const token='a'.repeat(64);
    writeFileSync(join(root,'private.env'),`BLOCKCANVAS_MAP_COMPILER_TOKEN=${token}\n`);
    const env={BLOCKCANVAS_MAP_COMPILER:'1',BLOCKCANVAS_MAP_COMPILER_PORT:'3019',PORT:'3000',BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE:'private.env'};
    loadWebCompilerCredential(env,root);
    assert.equal(env.BLOCKCANVAS_MAP_COMPILER_TOKEN,token);
    assert.equal(env.PORT,'3000'); assert.equal(env.BLOCKCANVAS_MAP_COMPILER_PORT,'3019');
    const explicit={...env,BLOCKCANVAS_MAP_COMPILER_TOKEN:'b'.repeat(64),BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE:'absent'};
    loadWebCompilerCredential(explicit,root); assert.equal(explicit.BLOCKCANVAS_MAP_COMPILER_TOKEN,'b'.repeat(64));
    assert.doesNotThrow(()=>loadWebCompilerCredential({BLOCKCANVAS_MAP_COMPILER:'0'},root));
    assert.throws(()=>loadWebCompilerCredential({...env,BLOCKCANVAS_MAP_COMPILER_TOKEN:'secret-invalid'},root), error=>error.message==='Invalid map compiler credential.');
    assert.throws(()=>loadWebCompilerCredential({BLOCKCANVAS_MAP_COMPILER:'1'},root),/credential missing/);
    assert.throws(()=>loadWebCompilerCredential({BLOCKCANVAS_MAP_COMPILER:'1',BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE:'absent'},root),/Cannot read/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
