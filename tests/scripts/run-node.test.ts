import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSupportedNodeVersion } from '../../scripts/run-node.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const launcher = join(root, 'scripts', 'run-node.mjs');
const portableNode = join(root, 'tools', 'node-v24.22.1', 'node.exe');

test('runtime gate accepts patched stable Node 24 and rejects vulnerable or different majors', () => {
  for (const version of ['v24.22.1', '24.22.2', 'v24.23.0']) {
    assert.equal(isSupportedNodeVersion(version), true, version);
  }
  for (const version of ['v24.22.0', 'v24.21.9', 'v22.99.0', 'v25.0.0', 'v26.1.0', 'v24.22.1-rc.1', 'v24.22', 'garbage']) {
    assert.equal(isSupportedNodeVersion(version), false, version);
  }
});

test('launcher uses the verified executable and passes arguments without shell interpretation', () => {
  const args = ['with spaces', 'quote"and\'single', '$() & | ;', '한글', '--literal-option'];
  const program = 'process.stdout.write(JSON.stringify({ version: process.version, executable: process.execPath, node: process.env.NODE, args: process.argv.slice(1) })); process.exitCode = 7;';
  const result = spawnSync(process.execPath, [launcher, '-e', program, '--', ...args], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 7, result.stderr);
  const output = JSON.parse(result.stdout);
  const expectedExecutable = process.platform === 'win32' && existsSync(portableNode)
    ? portableNode
    : process.execPath;
  assert.equal(isSupportedNodeVersion(output.version), true);
  assert.equal(output.executable, expectedExecutable);
  assert.equal(output.node, expectedExecutable);
  assert.deepEqual(output.args, args);
});

test('launcher reports missing arguments instead of starting an interactive Node session', () => {
  const result = spawnSync(process.execPath, [launcher], {
    cwd: dirname(root), encoding: 'utf8', windowsHide: true, timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: node scripts\/run-node\.mjs/);
});
