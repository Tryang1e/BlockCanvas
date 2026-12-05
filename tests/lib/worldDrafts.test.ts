import test from 'node:test';
import assert from 'node:assert/strict';
import { readWorldDrafts, writeWorldDrafts, type WorldDrafts } from '../../src/lib/worldDrafts.ts';

test('unsaved world inputs survive a page remount, including empty and incomplete input', () => {
  const pending: WorldDrafts = { 'world-1': { name: '', border: '6000', centerX: '-', centerZ: '1.5' }, 'world-2': { name: '작업 중' } };
  assert.deepEqual(readWorldDrafts(writeWorldDrafts(pending, 1000), 2000), pending);
  delete pending['world-2'];
  assert.deepEqual(readWorldDrafts(writeWorldDrafts(pending, 2000), 3000), pending);
});

test('expired, malformed and unsupported drafts cannot restore stale inputs', () => {
  assert.deepEqual(readWorldDrafts('{broken'), {});
  assert.deepEqual(readWorldDrafts(writeWorldDrafts({ one: { name: 'old' } }, 0), 86_400_001), {});
  assert.deepEqual(readWorldDrafts('{"version":2,"savedAt":1000,"drafts":{}}', 1000), {});
  assert.deepEqual(readWorldDrafts('{"version":1,"savedAt":1000,"drafts":{"one":{"name":42,"border":"3000","injected":"ignored"}}}', 1000), { one: { border: '3000' } });
});
