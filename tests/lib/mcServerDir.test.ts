import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { nodeFileTrace } = require('next/dist/compiled/@vercel/nft');
const swc = require('next/dist/build/swc');
const root = fileURLToPath(new URL('../../', import.meta.url));
const moduleUrl = new URL('../../src/lib/mcServerDir.ts', import.meta.url);
const moduleSource = readFileSync(moduleUrl, 'utf8');

// The tracer sees only a virtual source file and an empty virtual storage
// directory. Every asset is rejected before globbing, so this test never scans
// the actual Minecraft server, even when the regression control is traced.
async function traceStorageReferences(source: string): Promise<string[]> {
  const entry = path.join(root, 'src', 'lib', '__mc-server-dir-trace-test__.js');
  const storage = path.join(root, 'MC_SER', 'Server');
  const references: string[] = [];
  const result = await nodeFileTrace([entry], {
    base: root,
    processCwd: root,
    mixedModules: true,
    readFile: async (file: string) => file === entry ? source : null,
    readlink: async () => null,
    stat: async (file: string) => {
      if (file === entry) {
        return { isFile: () => true, isDirectory: () => false };
      }
      if (file === storage) {
        return { isFile: () => false, isDirectory: () => true };
      }
      return null;
    },
    ignore: (file: string) => {
      const relative = file.replaceAll('\\', '/');
      if (/^MC_SER(?:\/|$)/.test(relative)) references.push(relative);
      return true;
    },
  });
  assert.equal(result.warnings.size, 0, 'The tracer must parse and analyze the fixture');
  return references;
}

test('Minecraft storage uses the existing default path and preserves explicit environment overrides', async () => {
  const original = process.env.MC_SERVER_DIR;
  try {
    delete process.env.MC_SERVER_DIR;
    const defaultModule = await import(`${moduleUrl.href}?mc-dir-test=default`);
    assert.equal(defaultModule.MC_SERVER_DIR, path.join(process.cwd(), 'MC_SER', 'Server'));

    process.env.MC_SERVER_DIR = '';
    const emptyModule = await import(`${moduleUrl.href}?mc-dir-test=empty`);
    assert.equal(emptyModule.MC_SERVER_DIR, defaultModule.MC_SERVER_DIR);

    const override = path.join(root, 'scratch', '별도 Minecraft 서버');
    process.env.MC_SERVER_DIR = override;
    const overrideModule = await import(`${moduleUrl.href}?mc-dir-test=override`);
    assert.equal(overrideModule.MC_SERVER_DIR, override);
  } finally {
    if (original === undefined) delete process.env.MC_SERVER_DIR;
    else process.env.MC_SERVER_DIR = original;
  }
});

test('Next file tracing leaves runtime Minecraft storage opaque before and after SWC minification', async () => {
  const originalThreads = process.env.RAYON_NUM_THREADS;
  if (originalThreads === undefined) process.env.RAYON_NUM_THREADS = '1';
  try {
    await swc.loadBindings();
    const control = 'import path from "node:path"; export const MC_SERVER_DIR = process.env.MC_SERVER_DIR || path.join(process.cwd(), "MC_SER", "Server");';
    for (const [name, source] of [['static-path control', control], ['runtime module', moduleSource]]) {
      const minified = await swc.minify(source, {
        compress: { inline: 2 },
        mangle: true,
        module: 'unknown',
        output: { comments: false },
      });
      for (const [phase, content] of [['source', source], ['minified', minified.code]]) {
        const references = await traceStorageReferences(content);
        if (name === 'static-path control') {
          assert.ok(references.includes('MC_SER/Server'), `${phase}: control must detect the storage directory`);
        } else {
          assert.deepEqual(references, [], `${phase}: runtime storage must not become a deployment dependency`);
        }
      }
    }
  } finally {
    if (originalThreads === undefined) delete process.env.RAYON_NUM_THREADS;
    else process.env.RAYON_NUM_THREADS = originalThreads;
  }
});
