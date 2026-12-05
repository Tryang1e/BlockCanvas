import test from "node:test";
import assert from "node:assert/strict";
import { CoverageLease, parseCoverageProof, type CoverageProof } from "../../src/lib/native-map/coverage-proof.ts";

const context = { world: "void", scope: "a".repeat(64), assetsRevision: "b".repeat(64) };
const revision = "c".repeat(64);
const response = () => ({ version: 1, available: true, world: context.world, cacheScope: context.scope, assetsRevision: context.assetsRevision,
  sourceRevision: revision, checkedAt: 1_000_000, expiresAt: 1_090_000, serverNow: 1_010_000 });
const proof = (checkedAt = 1000): CoverageProof => ({ ...context, revision, checkedAt, expiresAt: checkedAt + 90_000 });

test("coverage leases normalize server clocks conservatively from request start, never network receipt", () => {
  const value = parseCoverageProof(response(), context, 20_000, 22_000)!;
  assert.deepEqual(value, { ...context, revision, checkedAt: 10_000, expiresAt: 100_000 });
  assert.equal(parseCoverageProof(response(), context, 20_000, 100_000), null, "A slow response cannot renew an already expired proof");
  assert.equal(Object.isFrozen(value), true);
});

test("coverage rejects unbounded, expired, future, malformed and cross-authority proof responses", () => {
  const invalid: unknown[] = [null, [], {}, { ...response(), version: 2 }, { ...response(), available: false },
    { ...response(), world: "other" }, { ...response(), cacheScope: "d".repeat(64) }, { ...response(), assetsRevision: "d".repeat(64) },
    { ...response(), sourceRevision: "bad" }, { ...response(), expiresAt: 1_100_000 }, { ...response(), serverNow: 1_090_000 },
    { ...response(), checkedAt: 1_010_001 }, { ...response(), serverNow: NaN }, { ...response(), checkedAt: -1 }, { ...response(), serverNow: "1010000" }];
  for (const value of invalid) assert.equal(parseCoverageProof(value, context, 20_000, 22_000), null);
  assert.equal(parseCoverageProof(response(), context, 23_000, 22_000), null);
});

test("only metadata captured in the live epoch receives a same-source lease renewal", () => {
  const lease = new CoverageLease();
  const unbound = lease.capture(context, 1000);
  assert.equal(unbound, undefined); assert.equal(lease.set(proof(), 1000, context), "accepted");
  const binding = lease.capture(context, 1001)!;
  assert.equal(lease.expires(binding, context, 91_000), 0);
  assert.equal(lease.set(proof(100_000), 100_000, context), "accepted");
  assert.equal(lease.expires(binding, context, 100_001), 190_000);
  assert.equal(lease.expires(unbound, context, 100_001), 0, "No retroactive binding of metadata requested before the first proof");
  assert.equal(lease.expires(binding, { ...context, world: "other" }, 100_001), 0);
  assert.equal(lease.set({ ...proof(100_001), revision: "d".repeat(64) }, 100_001, context), "changed");
  assert.equal(lease.expires(binding, context, 100_002), 0);
  lease.reset(); assert.equal(lease.capture(context, 100_002), undefined);
});

test("proof objects are copied, out-of-order renewal cannot replace newer authority, and invalid scope revokes the extension", () => {
  const lease = new CoverageLease(), input = { ...proof() };
  lease.set(input, 1000, context); const binding = lease.capture(context, 1000)!;
  input.expiresAt = Number.MAX_SAFE_INTEGER; input.revision = "d".repeat(64);
  assert.equal(lease.expires(binding, context, 1001), 91_000);
  assert.equal(lease.set(proof(2000), 2000, context), "accepted");
  assert.equal(lease.set(proof(1000), 2001, context), "invalid");
  assert.equal(lease.expires(binding, context, 2001), 92_000);
  assert.equal(lease.set({ ...proof(2001), scope: "e".repeat(64) }, 2001, context), "invalid");
  assert.equal(lease.expires(binding, context, 2001), 0);
});
