import test from "node:test";
import assert from "node:assert/strict";
import { decodeSavedChunks, fullSavedChunkBounds, groundAtScreen, MAX_VISIBLE_CHUNKS, MIN_MAP_ZOOM, savedBoundsKey, type SavedChunkBounds, type SavedChunkSnapshot } from "../../src/lib/native-map/client-3d.ts";
import { MAX_SAVED_PAGES, MAX_SAVED_PAGE_BYTES, planSavedPages, readSavedPageResponse, SavedChunkPages, SAVED_PAGE_LIFETIME_MS } from "../../src/lib/native-map/saved-chunk-pages.ts";
import type { CoverageProof } from "../../src/lib/native-map/coverage-proof.ts";

const scope = "a".repeat(64), assets = "b".repeat(64), revision = "c".repeat(64);
const contains = (bounds: SavedChunkBounds, x: number, z: number) => x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
const snapshot = (bounds: SavedChunkBounds, chunks: [number, number][] = []): SavedChunkSnapshot => ({ source: "saved", available: true,
  bounds, chunks, updatedAt: 1, bytesPerSecond: 4 * 1024 * 1024, concurrency: 2, assetsRevision: assets, cacheScope: scope, metadata: [], zoneSize: 2 });

test("same-source coverage renews only bound page membership and suppresses redundant refresh until the proof expires", () => {
  const pages = new SavedChunkPages(), bounds = { minX: 0, maxX: 7, minZ: 0, maxZ: 7 }, authority = { world: "void", scope, assetsRevision: assets };
  const proof = (checkedAt: number): CoverageProof => ({ ...authority, revision, checkedAt, expiresAt: checkedAt + 90_000 });
  pages.configure(planSavedPages(bounds, 0, 0), "world", authority);
  assert.equal(pages.setCoverageProof(proof(1000), 1000), "accepted");
  const request = pages.begin(1000)!; pages.accept(request, { ...snapshot(bounds, [[0, 0]]), sourceRevision: revision }, 1000); pages.finish(request);
  assert.equal(pages.begin(11_001), null, "The live source proof substitutes for the old ten-second page poll");
  pages.setCoverageProof(proof(90_000), 90_000);
  assert.deepEqual(pages.snapshot(91_001)!.snapshot.chunks, [[0, 0]]);
  assert.equal(pages.snapshot(91_001)!.snapshot.sourceRevision, revision);
  assert.equal(pages.snapshot(91_001)!.expiresAt, 180_000);
  assert.equal(pages.recent(0, 0, 91_001), true); assert.equal(pages.confirmedMissing(1, 1, 91_001), true);
  assert.equal(pages.progress(91_001).checked, 1);
  assert.equal(pages.snapshot(180_000), null); assert.equal(pages.recent(0, 0, 180_000), false);
  assert.equal(pages.confirmedMissing(1, 1, 180_000), false); assert.equal(pages.progress(180_000).checked, 0);
  assert.ok(pages.begin(180_000), "Expired global proof falls back to an ordinary fresh metadata request");
});

test("coverage cannot retroactively renew old or in-flight cross-epoch pages, or cross world/assets/scope", () => {
  for (const changeDuringRequest of [false, true]) {
    const pages = new SavedChunkPages(), bounds = { minX: 0, maxX: 7, minZ: 0, maxZ: 7 }, authority = { world: "void", scope, assetsRevision: assets };
    const proof = (checkedAt: number, epoch = revision): CoverageProof => ({ ...authority, revision: epoch, checkedAt, expiresAt: checkedAt + 90_000 });
    pages.configure(planSavedPages(bounds, 0, 0), "world", authority);
    if (changeDuringRequest) pages.setCoverageProof(proof(1000), 1000);
    const request = pages.begin(1000)!;
    pages.setCoverageProof(proof(1001, "d".repeat(64)), 1001);
    pages.accept(request, { ...snapshot(bounds, [[0, 0]]), sourceRevision: request.coverage?.revision ?? "d".repeat(64) }, 1001); pages.finish(request);
    pages.setCoverageProof(proof(90_000, "d".repeat(64)), 90_000);
    assert.equal(pages.snapshot(91_002), null, "A newer epoch cannot certify an older in-flight request");
  }
  const pages = new SavedChunkPages(), bounds = { minX: 0, maxX: 7, minZ: 0, maxZ: 7 }, authority = { world: "void", scope, assetsRevision: assets };
  const proof: CoverageProof = { ...authority, revision, checkedAt: 1000, expiresAt: 91_000 };
  pages.configure(planSavedPages(bounds, 0, 0), "world", authority);
  for (const wrong of [{ ...proof, world: "other" }, { ...proof, scope: "d".repeat(64) }, { ...proof, assetsRevision: "d".repeat(64) }])
    assert.equal(pages.setCoverageProof(wrong, 1000), "invalid");
  pages.setCoverageProof(proof, 1000); const request = pages.begin(1000)!;
  pages.configure(planSavedPages(bounds, 0, 0), "world", { ...authority, world: "other" });
  assert.equal(pages.accept(request, snapshot(bounds, [[0, 0]]), 1001), false);
});

test("source echo validation and page aggregate binding never turn legacy or mixed-epoch membership into long-lived authority", () => {
  const bounds = { minX: 0, maxX: 7, minZ: 0, maxZ: 7 }, authority = { world: "void", scope, assetsRevision: assets };
  assert.equal(decodeSavedChunks({ ...snapshot(bounds), sourceRevision: revision }).sourceRevision, revision);
  for (const invalid of ["bad", 1, null]) assert.throws(() => decodeSavedChunks({ ...snapshot(bounds), sourceRevision: invalid }), /source revision/);
  for (const echo of [undefined, "d".repeat(64)]) {
    const pages = new SavedChunkPages(); pages.configure(planSavedPages(bounds, 0, 0), "world", authority);
    pages.setCoverageProof({ ...authority, revision, checkedAt: 1000, expiresAt: 91_000 }, 1000);
    const request = pages.begin(1000)!; pages.accept(request, { ...snapshot(bounds, [[0, 0]]), sourceRevision: echo }, 1000); pages.finish(request);
    assert.equal(pages.snapshot(1001)!.snapshot.sourceRevision, undefined);
    pages.setCoverageProof({ ...authority, revision, checkedAt: 90_000, expiresAt: 180_000 }, 90_000);
    assert.equal(pages.snapshot(91_001), null);
  }
  const pages = new SavedChunkPages(); pages.configure(planSavedPages({ minX: -512, maxX: 511, minZ: -512, maxZ: 511 }, 0, 0), "world", authority);
  pages.setCoverageProof({ ...authority, revision, checkedAt: 1000, expiresAt: 91_000 }, 1000);
  const first = pages.begin(1000)!; pages.accept(first, snapshot(first.bounds), 1000); pages.finish(first);
  const second = pages.begin(1001)!; pages.accept(second, { ...snapshot(second.bounds), sourceRevision: revision }, 1001); pages.finish(second);
  assert.equal(pages.snapshot(1002)!.snapshot.sourceRevision, undefined, "The newest page's proof cannot cover an older legacy page in the aggregate");
});

test("sparse visible bounds discover every corner incrementally with one bounded request at a time", () => {
  const view = { x: 0, y: 64, z: 0, yaw: 45, pitch: 30, map: "isometric" as const, zoom: MIN_MAP_ZOOM };
  const bounds = fullSavedChunkBounds(view, 1920, 1080), plan = planSavedPages(bounds, 0, 0), pages = new SavedChunkPages();
  assert.ok(plan.pages.length > 1 && !plan.limited, "Tall models need multiple bounded discovery pages even at the reference pixel scale");
  const corners: [number, number][] = [[bounds.minX, bounds.minZ], [bounds.minX, bounds.maxZ], [bounds.maxX, bounds.minZ], [bounds.maxX, bounds.maxZ], [0, 0]];
  pages.configure(plan, "world:scope:assets");
  let requested = 0;
  for (;;) {
    const request = pages.begin(1000);
    if (!request) break;
    assert.equal(pages.begin(1000), null, "No parallel control request can be admitted");
    const { bounds: pageBounds } = request;
    assert.ok((pageBounds.maxX - pageBounds.minX + 1) * (pageBounds.maxZ - pageBounds.minZ + 1) <= 16384);
    pages.accept(request, snapshot(pageBounds, corners.filter(([x, z]) => contains(pageBounds, x, z))), 1000);
    pages.finish(request); requested++;
    if (requested === 1) assert.ok(pages.snapshot(1000), "First page can render before the outer pages are fetched");
    assert.ok(requested <= MAX_SAVED_PAGES);
  }
  assert.equal(requested, plan.pages.length);
  assert.equal(pages.progress(1000).pending, false);
  assert.equal(pages.progress(1000).limited, false);
  assert.deepEqual(pages.snapshot(1000)!.snapshot.chunks.sort(), corners.sort());
});

test("ordinary viewport plans cover visible terrain corners and ultra-wide discovery remains bounded", () => {
  for (const [width, height] of [[1920, 1080], [3840, 300], [390, 844]]) {
    for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 90, 225]) for (const pitch of [30, 55, 90]) {
      const view = { x: -1234, y: 64, z: 4567, yaw, pitch, map, zoom: MIN_MAP_ZOOM };
      const bounds = fullSavedChunkBounds(view, width, height), plan = planSavedPages(bounds, view.x / 16, view.z / 16);
      assert.ok(plan.pages.length <= MAX_SAVED_PAGES && !plan.limited);
      for (const y of [-2050, view.y, 2050]) for (const [px, py] of [[0, 0], [width, 0], [0, height], [width, height]]) {
        const point = groundAtScreen(view, width, height, px, py, y), x = Math.floor(point.x / 16), z = Math.floor(point.z / 16);
        assert.ok(plan.pages.some(page => contains(page, x, z)), `${width}x${height}, ${map}/${yaw}/${pitch}: missing visible ${x},${z}`);
      }
    }
  }
  for (const [x, z] of [[-1234, 4567], [29_999_900, -29_999_900]]) for (const yaw of [0, 45, 90, 225]) {
    const view = { x, y: 64, z, yaw, pitch: 30, map: "isometric" as const, zoom: MIN_MAP_ZOOM };
    const plan = planSavedPages(fullSavedChunkBounds(view, 100000, 200), x / 16, z / 16);
    assert.equal(plan.pages.length, Math.min(plan.total, MAX_SAVED_PAGES));
    assert.equal(plan.limited, plan.total > MAX_SAVED_PAGES);
    assert.ok(plan.pages.some(page => contains(page, Math.floor(x / 16), Math.floor(z / 16))), "A capped frontier must still begin near the camera");
    for (const page of plan.pages) {
      assert.ok(Object.values(page).every(value => Number.isInteger(value) && Math.abs(value) <= 1_875_000));
      assert.ok((page.maxX - page.minX + 1) * (page.maxZ - page.minZ + 1) <= MAX_VISIBLE_CHUNKS);
    }
  }
  const enormous = planSavedPages({ minX: -1875000, maxX: 1875000, minZ: -1875000, maxZ: 1875000 }, 0, 0);
  assert.equal(enormous.pages.length, MAX_SAVED_PAGES);
  assert.ok(enormous.total > 800_000_000);
  assert.equal(enormous.limited, true);
});

test("dense discovery stops at the unchanged membership cap without rotating remaining pages", () => {
  const plan = planSavedPages({ minX: -1024, maxX: 1023, minZ: -1024, maxZ: 1023 }, 0, 0);
  const pages = new SavedChunkPages(); pages.configure(plan, "world");
  const fetched = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const request = pages.begin(1000)!; fetched.add(request.key);
    const chunks: [number, number][] = [];
    for (let z = request.bounds.minZ; z <= request.bounds.maxZ; z++) for (let x = request.bounds.minX; x <= request.bounds.maxX; x++) chunks.push([x, z]);
    assert.equal(pages.accept(request, snapshot(request.bounds, chunks), 1000), true); pages.finish(request);
  }
  assert.equal(pages.snapshot(1000)!.snapshot.chunks.length, MAX_VISIBLE_CHUNKS);
  assert.equal(pages.begin(1000), null);
  assert.equal(pages.progress(1000).membershipLimited, true);
  assert.equal(pages.progress(1000).pending, false);
  assert.equal(pages.progress(1000).checked, 8);
  const refresh = pages.begin(11001)!;
  assert.ok(fetched.has(refresh.key), "Only an already retained page refreshes at the dense cap");
  pages.accept(refresh, snapshot(refresh.bounds), 11001); pages.finish(refresh);
  const resumed = pages.begin(11002)!;
  assert.ok(!fetched.has(resumed.key), "An actual deletion frees capacity for a previously unrequested page");
});

test("new pages cannot extend earlier page access; unknown holes and expired pages are not deletions", () => {
  const pages = new SavedChunkPages(), plan = planSavedPages({ minX: -512, maxX: 511, minZ: -512, maxZ: 511 }, 0, 0);
  pages.configure(plan, "world");
  const first = pages.begin(1000)!;
  pages.accept(first, snapshot(first.bounds, [[first.bounds.minX, first.bounds.minZ]]), 1000); pages.finish(first);
  const second = pages.begin(2000)!;
  assert.equal(pages.confirmedMissing(second.bounds.minX, second.bounds.minZ, 2000), false);
  pages.accept(second, snapshot(second.bounds), 2000); pages.finish(second);
  assert.equal(pages.snapshot(2000)!.expiresAt, 1000 + SAVED_PAGE_LIFETIME_MS);
  assert.equal(pages.confirmedMissing(first.bounds.maxX, first.bounds.maxZ, 2000), true);
  assert.equal(pages.confirmedMissing(first.bounds.maxX, first.bounds.maxZ, 91000), false);
  assert.equal(pages.snapshot(91000)!.snapshot.chunks.length, 0, "Expired page geometry is excluded even when another page is live");
  assert.equal(pages.snapshot(92000), null);
});

test("page revision replacement and removal are local; world/scope/assets reset rejects in-flight responses", () => {
  const pages = new SavedChunkPages(), plan = planSavedPages({ minX: -1024, maxX: -1, minZ: -1024, maxZ: -1 }, -1, -1);
  pages.configure(plan, "world1:scope1:assets1");
  const first = pages.begin(0)!, x = first.bounds.minX, z = first.bounds.minZ;
  pages.accept(first, { ...snapshot(first.bounds, [[x, z]]), metadata: [[x, z, 1, 8, revision]] }, 0); pages.finish(first);
  const other = pages.begin(1)!; pages.accept(other, snapshot(other.bounds, [[other.bounds.minX, other.bounds.minZ]]), 1); pages.finish(other);
  // Fill the remaining sparse pages before testing ordinary refresh order.
  for (;;) {
    const pending = pages.begin(2);
    if (!pending) break;
    pages.accept(pending, snapshot(pending.bounds), 2); pages.finish(pending);
  }
  const refresh = pages.begin(10001)!;
  assert.equal(refresh.key, first.key);
  pages.accept(refresh, snapshot(refresh.bounds), 10001); pages.finish(refresh);
  assert.equal(pages.confirmedMissing(x, z, 10001), true);
  assert.equal(pages.confirmedMissing(other.bounds.minX, other.bounds.minZ, 10001), false);
  const stale = pages.begin(10002)!;
  pages.configure(plan, "world2:scope2:assets2");
  assert.equal(pages.accept(stale, snapshot(stale.bounds), 10003), false);
  assert.equal(pages.snapshot(10003), null);
  const current = pages.begin(10003)!;
  pages.accept(current, snapshot(current.bounds), 10003); pages.finish(current);
  const mismatched = pages.begin(10004)!;
  assert.equal(pages.accept(mismatched, { ...snapshot(mismatched.bounds), assetsRevision: "d".repeat(64) }, 10004), true);
  assert.equal(pages.snapshot(10004)!.snapshot.assetsRevision, "d".repeat(64));
  assert.equal(pages.progress(10004).checked, 1, "A new atlas clears all earlier page proofs before publishing");
  assert.equal(savedBoundsKey(pages.snapshot(10004)!.snapshot.bounds), savedBoundsKey(plan.bounds));
});

test("unavailable pages do not renew authorization or declare deletions, and close views keep a single request", () => {
  const bounds = { minX: -96, maxX: 63, minZ: -96, maxZ: 63 }, plan = planSavedPages(bounds, 0, 0);
  assert.equal(plan.pages.length, 1);
  const pages = new SavedChunkPages(); pages.configure(plan, "world");
  const request = pages.begin(0)!; pages.accept(request, snapshot(bounds, [[0, 0]]), 0); pages.finish(request);
  assert.equal(pages.confirmedMissing(-95, -95, 1), true, "Single-page absence respects its arbitrary bounds");
  assert.equal(pages.confirmedMissing(-97, -95, 1), false);
  const refresh = pages.begin(10001)!;
  assert.equal(pages.accept(refresh, { ...snapshot(bounds), available: false }, 10001), false); pages.finish(refresh);
  assert.equal(pages.snapshot(10001)!.expiresAt, SAVED_PAGE_LIFETIME_MS);
  assert.equal(pages.confirmedMissing(0, 0, 10001), false);
  assert.equal(pages.snapshot(SAVED_PAGE_LIFETIME_MS), null);
});

test("decoded control response bytes are bounded before JSON parsing and oversized streams are cancelled", async () => {
  assert.deepEqual(await readSavedPageResponse(new Response('{"ok":true}')), { ok: true });
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(MAX_SAVED_PAGE_BYTES + 1)); }, cancel() { cancelled = true; } });
  await assert.rejects(readSavedPageResponse(new Response(body)), /exceeds page limit/);
  assert.equal(cancelled, true);
});
