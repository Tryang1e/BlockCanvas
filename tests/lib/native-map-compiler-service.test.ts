import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { request, type ClientRequest, type IncomingMessage } from "node:http";
import { startMapCompiler } from "../../src/lib/native-map/compiler-service.ts";
import { mapCompilerCall } from "../../src/lib/native-map/compiler-client.ts";

test("compiler is authenticated, loopback-only, a sole cache owner, and retains its registry across web clients/restarts", async t => {
  const temporary = await mkdtemp(path.join(tmpdir(), "bc-compiler-")), root = await realpath(temporary);
  const directory = path.join(root, "void", "region"), cacheDir = path.join(root, "cache");
  await mkdir(directory, { recursive: true }); await writeFile(path.join(directory, "r.0.0.mca"), Buffer.alloc(8192));
  let meshCalls = 0, largePage = false;
  const sourceChecks: boolean[] = [];
  const backend = { store: { artifactAssetsRevision: async () => "a".repeat(64), get: async () => { meshCalls++; return { status: "missing" as const }; }, close: async () => {} },
    zones: { manifest: async (_directory: string, _zones: unknown, _signal?: AbortSignal, _format?: number, fresh = false) => { sourceChecks.push(fresh); return { assetsRevision: "a".repeat(64), zones: [] }; }, page: async () => largePage ?
      { status: "ready" as const, bytes: Buffer.alloc(16 * 1024 * 1024, 3), rawBytes: 16 * 1024 * 1024, assetsRevision: "a".repeat(64), revision: "b".repeat(64), encoding: "identity" as const } : { status: "stale" as const },
      getMetadata: async (_directory: string, _chunks: unknown, _signal?: AbortSignal, fresh = false) => { sourceChecks.push(fresh); return { assetsRevision: "a".repeat(64), metadata: [] }; }, prepareChunk: async () => ({ status: "ready" as const }),
      nextChangedPreparation: async () => null, enqueue: () => true, close: async () => {} } };
  const config = { sourceRoot: root, cacheDir, token: "a".repeat(64), port: 0, env: {}, backend };
  let service = await startMapCompiler(config);
  const oldPort = process.env.BLOCKCANVAS_MAP_COMPILER_PORT, oldToken = process.env.BLOCKCANVAS_MAP_COMPILER_TOKEN;
  t.after(async () => { await service.close();
    if (oldPort === undefined) delete process.env.BLOCKCANVAS_MAP_COMPILER_PORT; else process.env.BLOCKCANVAS_MAP_COMPILER_PORT = oldPort;
    if (oldToken === undefined) delete process.env.BLOCKCANVAS_MAP_COMPILER_TOKEN; else process.env.BLOCKCANVAS_MAP_COMPILER_TOKEN = oldToken;
    assert.equal(path.dirname(temporary), tmpdir()); assert.match(path.basename(temporary), /^bc-compiler-/); await rm(temporary, { recursive: true }); });
  const setPort = () => { const address = service.server.address(); assert.ok(address && typeof address === "object"); assert.equal(address.address, "127.0.0.1");
    process.env.BLOCKCANVAS_MAP_COMPILER_PORT = String(address.port); process.env.BLOCKCANVAS_MAP_COMPILER_TOKEN = config.token; return address.port; };
  const port = setPort();
  const denied = await fetch(`http://127.0.0.1:${port}/rpc`, { method: "POST", body: JSON.stringify({ command: "health", input: {} }) }); assert.equal(denied.status, 401); await denied.arrayBuffer();
  await assert.rejects(startMapCompiler(config), /already owned/);
  const before = await mapCompilerCall("health", {}); assert.equal(before.sources, 0);
  await mapCompilerCall("sources", { sources: [{ name: "void", directory }] });
  assert.deepEqual((await mapCompilerCall("chunks", { directory, bounds: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 } })).chunks, []);
  let coverage = await mapCompilerCall("coverage", { directory });
  for (let attempts = 0; coverage.status !== "ready" && attempts < 100; attempts++) {
    await new Promise(resolve => setTimeout(resolve, 5)); coverage = await mapCompilerCall("coverage", { directory });
  }
  assert.equal(coverage.status, "ready"); assert.equal(coverage.assetsRevision, "a".repeat(64));
  assert.deepEqual(coverage.proof.regionBounds, { minX: 0, maxX: 31, minZ: 0, maxZ: 31 });
  const sourceRevision = coverage.proof.sourceRevision;
  assert.equal((await mapCompilerCall("chunks", { directory, bounds: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 }, sourceRevision })).sourceRevision, sourceRevision);
  assert.equal((await mapCompilerCall("manifest", { directory, zones: [{ x: 0, z: 0 }], sourceRevision })).sourceRevision, sourceRevision);
  assert.deepEqual(sourceChecks, [false, true, true]);
  await assert.rejects(mapCompilerCall("chunks", { directory, bounds: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 }, sourceRevision: "f".repeat(64) }));
  await assert.rejects(mapCompilerCall("manifest", { directory, zones: [{ x: 0, z: 0 }], sourceRevision: "invalid" }));
  await assert.rejects(mapCompilerCall("mesh", { file: path.join(root, "other", "region", "r.0.0.mca"), x: 0, z: 0, options: {} })); assert.equal(meshCalls, 0);
  await mapCompilerCall("mesh", { file: path.join(directory, "r.0.0.mca"), x: 0, z: 0, options: {} }); assert.equal(meshCalls, 1);
  // Windows loopback may buffer a complete payload in the kernel despite a paused reader.
  // Hold end completion deterministically after real HTTP headers to model backpressure.
  largePage = true;
  const held: { req: ClientRequest; res: IncomingMessage }[] = [];
  const heldEnds: (() => void)[] = [];
  service.server.prependListener("request", (req, res) => {
    if (req.headers["x-audit-hold"] !== "1") return;
    const end = res.end;
    res.end = ((...args: Parameters<typeof res.end>) => {
      res.flushHeaders(); heldEnds.push(() => { if (!res.destroyed) end.apply(res, args); }); return res;
    }) as typeof res.end;
  });
  const pageInput = { directory, x: 0, z: 0, revision: "b".repeat(64), encoding: "identity" as const };
  const hold = () => new Promise<void>((resolve, reject) => {
    const body = Buffer.from(JSON.stringify({ command: "page", input: pageInput }));
    const req = request({ hostname: "127.0.0.1", port, path: "/rpc", method: "POST", headers: {
      Authorization: `Bearer ${config.token}`, "Content-Type": "application/json", "Content-Length": body.length, "X-Audit-Hold": "1" } }, res => {
        res.pause(); held.push({ req, res }); resolve();
      }); req.on("error", reject); req.end(body);
  });
  try {
    await hold(); await hold();
    await assert.rejects(mapCompilerCall("page", pageInput), { code: "SERVICE_BUSY" });
    assert.equal((await mapCompilerCall("health", {})).pid, process.pid, "Control requests remain available beside two paused data readers");
  } finally { for (const end of heldEnds) end(); for (const connection of held) { connection.res.destroy(); connection.req.destroy(); } }
  largePage = false;
  const afterClientReconnect = await mapCompilerCall("health", {}); assert.equal(afterClientReconnect.startedAt, before.startedAt); assert.equal(afterClientReconnect.sources, 1);
  await service.close(); service = await startMapCompiler(config); setPort();
  assert.equal((await mapCompilerCall("health", {})).sources, 1, "A valid persisted registry avoids waiting on a fresh web inventory");
  await mapCompilerCall("sources", { sources: [] });
  await assert.rejects(mapCompilerCall("coverage", { directory }));
  await assert.rejects(mapCompilerCall("chunks", { directory, bounds: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 } }));
});
