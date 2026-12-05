import test from "node:test";
import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { isLiteOrAbove } from "../../src/lib/roles.ts";

const compile = (file: string) => ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const routeSource = compile("src/app/api/itemsadder-pack/route.ts");
const throttleSource = compile("src/lib/uploadThrottle.ts");
const policy = {} as { qosWeight: (role?: string | null) => number };
runInNewContext(compile("src/lib/qosPolicy.ts"), { exports: policy, require(id: string) {
  if (id === "@/lib/roles") return { isLiteOrAbove };
  throw new Error(`Unexpected QoS dependency ${id}`);
} });

async function fixture(bytes: Buffer | null, options: {
  blocked?: boolean;
  failOpen?: boolean;
  profile?: { id: string; role: string } | null;
  onProfile?: () => void;
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "blockcanvas-pack-qos-"));
  const file = path.join(directory, "generated.zip");
  if (bytes) await writeFile(file, bytes);
  const state = { sessions: [] as { weight: number; key: string }[], grants: [] as number[], ended: false,
    source: null as Readable | null, opens: 0, wakes: [] as (() => void)[], highWaterMark: 0 };
  const throttleExports = {} as { throttledReadable: (source: Readable, session: unknown, signal?: AbortSignal) => Readable };
  runInNewContext(throttleSource, { exports: throttleExports, console, process: { env: {} }, setTimeout, clearTimeout,
    require(id: string) {
      if (id === "stream") return { Readable };
      if (id === "@/lib/qosPolicy") return { QOS_TOTAL_DEFAULT_MBPS: 4 };
      throw new Error(`Unexpected throttle dependency ${id}`);
    },
  });
  const routeExports = {} as { GET(request: Request): Promise<Response> };
  runInNewContext(routeSource, { exports: routeExports, process: { env: { ITEMSADDER_PACK_PATH: file } }, console,
    require(id: string) {
      if (id === "next/server") return { NextResponse: Response };
      if (id === "path") return path;
      if (id === "stream") return { Readable };
      if (id === "@/lib/mcServerDir") return { MC_SERVER_DIR: directory };
      if (id === "@/lib/transferIdentity") return { guestTransferKey: () => "guest:shared" };
      if (id === "@/lib/server-auth") return { sessionProfile: async () => { options.onProfile?.(); return options.profile ?? null; } };
      if (id === "@/lib/qosPolicy") return policy;
      if (id === "fs") return { promises: { stat }, createReadStream(target: string, settings: { highWaterMark: number }) {
        state.opens++; state.highWaterMark = settings.highWaterMark;
        if (options.failOpen) throw new Error("private path cannot be opened");
        state.source = createReadStream(target, settings);
        return state.source;
      } };
      if (id === "@/lib/uploadThrottle") return {
        throttledReadable: throttleExports.throttledReadable,
        openDownloadSession(weight: number, key: string) {
          state.sessions.push({ weight, key });
          return { gate: async (length: number) => {
            state.grants.push(length);
            if (options.blocked) await new Promise<void>(resolve => state.wakes.push(resolve));
          }, end: () => { state.ended = true; state.wakes.splice(0).forEach(wake => wake()); } };
        },
      };
      throw new Error(`Unexpected pack dependency ${id}`);
    },
  });
  return { get: routeExports.GET, state, async close() {
    state.source?.destroy(); state.wakes.splice(0).forEach(wake => wake());
    await new Promise(resolve => setImmediate(resolve));
    await rm(directory, { recursive: true, force: true });
  } };
}

test("public resource packs preserve bytes and download headers while sharing the guest download budget", async () => {
  const bytes = Buffer.alloc(1024 * 1024 + 123, 91), f = await fixture(bytes);
  try {
    const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack", {
      headers: { Cookie: "role=admin", "x-role": "admin" },
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "application/zip");
    assert.equal(response.headers.get("Content-Length"), String(bytes.length));
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="blockcanvas-pack.zip"');
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Accel-Buffering"), "no");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.deepEqual(f.state.sessions, [{ weight: 1, key: "guest:shared" }], "Public game requests retain the guest share regardless of claimed roles");
    assert.equal(f.state.highWaterMark, 65536);
    assert.ok(f.state.grants.every(length => length <= 65536));
    assert.equal(f.state.grants.reduce((sum, length) => sum + length, 0), bytes.length);
    assert.equal(f.state.ended, true);
  } finally { await f.close(); }
});

test("authenticated resource-pack requests use the same raw profile identity and role weight as map and file downloads", async () => {
  for (const [role, weight] of [["user", 1], ["lite", 2], ["creator", 2], ["official", 2], ["manager", 2], ["admin", 2]] as const) {
    const bytes = Buffer.from("pack"), f = await fixture(bytes, { profile: { id: "profile-123", role } });
    try {
      for (let tab = 0; tab < 2; tab++) {
        const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack", {
          headers: { "x-role": "admin", "x-profile-id": `forged-tab-${tab}` },
        }));
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      }
      assert.deepEqual(f.state.sessions, [{ weight, key: "profile-123" }, { weight, key: "profile-123" }]);
    } finally { await f.close(); }
  }
});

test("resource-pack requests aborted while resolving their profile never open a transfer", async () => {
  const abort = new AbortController();
  const f = await fixture(Buffer.from("pack"), { profile: { id: "profile-123", role: "creator" }, onProfile: () => abort.abort() });
  try {
    const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack", { signal: abort.signal }));
    assert.equal(response.status, 499);
    assert.equal(f.state.sessions.length, 0); assert.equal(f.state.opens, 0);
  } finally { await f.close(); }
});

test("missing and empty resource packs return private 404 errors without registering transfers", async () => {
  for (const bytes of [null, Buffer.alloc(0)]) {
    const f = await fixture(bytes);
    try {
      const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack"));
      assert.equal(response.status, 404);
      const body = await response.text();
      assert.ok(body.includes("ItemsAdder pack not found"));
      assert.equal(body.includes("blockcanvas-pack-qos-"), false);
      assert.equal(f.state.sessions.length, 0); assert.equal(f.state.opens, 0);
    } finally { await f.close(); }
  }
});

test("a pre-aborted resource-pack request creates neither a stream nor a shared registration", async () => {
  const f = await fixture(Buffer.from("pack")), abort = new AbortController(); abort.abort();
  try {
    const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack", { signal: abort.signal }));
    assert.equal(response.status, 499);
    assert.equal(f.state.sessions.length, 0); assert.equal(f.state.opens, 0);
  } finally { await f.close(); }
});

test("pack stream construction failure returns its shared budget registration", async () => {
  const f = await fixture(Buffer.from("pack"), { failOpen: true });
  try {
    const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack"));
    assert.equal(response.status, 404); assert.equal(f.state.ended, true);
    assert.equal((await response.text()).includes("private path"), false);
  } finally { await f.close(); }
});

test("cancelling an unread resource-pack response closes the file and shared session", async () => {
  const f = await fixture(Buffer.alloc(1024 * 1024), { blocked: true });
  try {
    const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack"));
    await response.body!.cancel();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.state.ended, true); assert.equal(f.state.source?.destroyed, true);
  } finally { await f.close(); }
});

test("disconnecting or cancelling during a shared-budget wait releases the pack stream promptly", async () => {
  for (const mode of ["abort", "cancel"]) {
    const f = await fixture(Buffer.alloc(1024 * 1024), { blocked: true }), abort = new AbortController();
    try {
      const response = await f.get(new Request("https://example.invalid/api/itemsadder-pack", { signal: abort.signal }));
      const reader = response.body!.getReader();
      const pending = reader.read().then(() => true, () => true);
      for (let i = 0; i < 100 && f.state.grants.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 2));
      assert.equal(f.state.grants.length, 1);
      if (mode === "abort") abort.abort(); else await reader.cancel();
      assert.equal(await pending, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.state.ended, true); assert.equal(f.state.source?.destroyed, true);
    } finally { await f.close(); }
  }
});
