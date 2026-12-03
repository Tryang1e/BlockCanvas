import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { isLiteOrAbove } from "../../src/lib/roles.ts";
import { minecraftUuidVariants } from "../../src/lib/minecraftUuid.ts";

const compile = (file: string) => ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const routeSource = compile("src/app/api/minecraft/status-card/route.ts");
const throttleSource = compile("src/lib/uploadThrottle.ts");
const policy = {} as { qosWeight: (role?: string | null) => number };
runInNewContext(compile("src/lib/qosPolicy.ts"), { exports: policy, require(id: string) {
  if (id === "@/lib/roles") return { isLiteOrAbove };
  throw new Error(`Unexpected QoS dependency ${id}`);
} });

function fixture(options: {
  authorized?: boolean; linked?: boolean; profile?: { id: string; role: string } | null;
  blocked?: boolean; renderFails?: boolean; onProfile?: () => void;
} = {}) {
  const bytes = Buffer.alloc(256 * 1024 + 37, 93);
  const state = { sessions: [] as { weight: number; key: string }[], grants: [] as number[], ended: false,
    source: null as Readable | null, statusCalls: 0, lookups: [] as unknown[], wakes: [] as (() => void)[] };
  const throttle = {} as { throttledReadable: (source: Readable, session: unknown, signal?: AbortSignal) => Readable };
  runInNewContext(throttleSource, { exports: throttle, console, process: { env: {} }, setTimeout, clearTimeout,
    require(id: string) {
      if (id === "stream") return { Readable };
      if (id === "@/lib/qosPolicy") return { QOS_TOTAL_DEFAULT_MBPS: 4 };
      throw new Error(`Unexpected throttle dependency ${id}`);
    },
  });
  const route = {} as { GET(request: Request & { nextUrl: URL }): Promise<Response> };
  runInNewContext(routeSource, { exports: route, Buffer, AbortSignal, console, fetch: async () => new Response(null, { status: 404 }),
    require(id: string) {
      if (id === "next/server") return { NextResponse: Response };
      if (id === "node:stream") return { Readable };
      if (id === "@/lib/minecraft") return { verifyCardUrlSignature: () => options.authorized !== false };
      if (id === "@/lib/minecraftStatus") return { getMinecraftStatus: async () => { state.statusCalls++; return { linked: options.linked ?? false, role: "admin" }; } };
      if (id === "@/lib/minecraftUuid") return { minecraftUuidVariants };
      if (id === "@/lib/qosPolicy") return policy;
      if (id === "@/lib/transferIdentity") return { guestTransferKey: () => "guest:shared" };
      if (id === "@/lib/prisma") return { prisma: { profile: { findFirst: async (query: unknown) => {
        state.lookups.push(JSON.parse(JSON.stringify(query))); options.onProfile?.(); return options.profile ?? null;
      } } } };
      if (id === "@/lib/statusCardPack") return {
        statusToCardData: () => ({}), renderLinkedTiles: async () => [], renderUnlinkedTiles: async () => [],
        loadIaFontAssets: () => [], sha1Hex: () => "existing-pack-hash",
        buildResourcePackZip: () => { if (options.renderFails) throw new Error("Render failed"); return bytes; },
      };
      if (id === "@/lib/uploadThrottle") return {
        throttledReadable(source: Readable, session: unknown, signal?: AbortSignal) { state.source = source; return throttle.throttledReadable(source, session, signal); },
        openDownloadSession(weight: number, key: string) {
          state.sessions.push({ weight, key });
          return { gate: async (length: number) => {
            state.grants.push(length); if (options.blocked) await new Promise<void>(resolve => state.wakes.push(resolve));
          }, end() { state.ended = true; state.wakes.splice(0).forEach(wake => wake()); } };
        },
      };
      throw new Error(`Unexpected status-card dependency ${id}`);
    },
  });
  return { bytes, state, get(signal?: AbortSignal) {
    const request = new Request("https://example.invalid/api/minecraft/status-card?uuid=12345678123412341234123456789ABC&ign=player&ttl=123&sig=signed", {
      signal, headers: { Cookie: "role=admin", "x-profile-id": "forged-profile" },
    });
    return route.GET(Object.assign(request, { nextUrl: new URL(request.url) }));
  } };
}

test("status-card signature rejection and pre-aborted requests never query profiles or register transfers", async () => {
  const rejected = fixture({ authorized: false });
  assert.equal((await rejected.get()).status, 401);
  assert.equal(rejected.state.statusCalls, 0); assert.equal(rejected.state.lookups.length, 0); assert.equal(rejected.state.sessions.length, 0);
  const aborted = fixture(), abort = new AbortController(); abort.abort();
  assert.equal((await aborted.get(abort.signal)).status, 499);
  assert.equal(aborted.state.statusCalls, 0); assert.equal(aborted.state.sessions.length, 0);
});

test("signed linked game UUIDs share their web profile identity and role allowance", async () => {
  for (const [role, weight] of [["user", 1], ["lite", 2], ["admin", 2]] as const) {
    const f = fixture({ linked: true, profile: { id: "web-profile-id", role } });
    const response = await f.get();
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), f.bytes);
    assert.deepEqual(f.state.sessions, [{ weight, key: "web-profile-id" }]);
    assert.deepEqual(f.state.lookups, [{ where: { minecraft_uuid: { in: minecraftUuidVariants("12345678123412341234123456789ABC") } }, select: { id: true, role: true } }]);
    assert.equal(f.state.grants.reduce((sum, length) => sum + length, 0), f.bytes.length);
    assert.ok(f.state.grants.every(length => length <= 65536));
    assert.equal(f.state.ended, true);
  }
});

test("unlinked or no-longer-linked status cards keep guest sharing and existing ZIP/cache headers", async () => {
  for (const linked of [false, true]) {
    const f = fixture({ linked, profile: null }), response = await f.get();
    assert.equal(response.headers.get("Content-Type"), "application/zip");
    assert.match(response.headers.get("Content-Disposition") ?? "", /^inline; filename="bc_status_/);
    assert.equal(response.headers.get("X-Pack-Sha1"), "existing-pack-hash");
    assert.equal(response.headers.get("Content-Length"), String(f.bytes.length));
    assert.equal(response.headers.get("X-Accel-Buffering"), "no");
    assert.match(response.headers.get("Cache-Control") ?? "", /private, no-store/);
    for (const header of ["CDN-Cache-Control", "Cloudflare-CDN-Cache-Control", "Surrogate-Control"]) assert.equal(response.headers.get(header), "no-store");
    await response.arrayBuffer();
    assert.deepEqual(f.state.sessions, [{ weight: 1, key: "guest:shared" }]);
    assert.equal(f.state.lookups.length, linked ? 1 : 0);
  }
});

test("failed rendering and cancellation during profile resolution never leave a status-card session", async () => {
  const failed = fixture({ renderFails: true });
  assert.equal((await failed.get()).status, 500); assert.equal(failed.state.sessions.length, 0);
  const abort = new AbortController(), aborted = fixture({ linked: true, onProfile: () => abort.abort() });
  assert.equal((await aborted.get(abort.signal)).status, 499); assert.equal(aborted.state.sessions.length, 0);
});

test("disconnect or reader cancellation releases a status-card transfer waiting on the shared budget", async () => {
  for (const mode of ["abort", "cancel"]) {
    const f = fixture({ blocked: true }), abort = new AbortController(), response = await f.get(abort.signal);
    const reader = response.body!.getReader(), pending = reader.read().then(() => true, () => true);
    for (let i = 0; i < 100 && f.state.grants.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal(f.state.grants.length, 1);
    if (mode === "abort") abort.abort(); else await reader.cancel();
    assert.equal(await pending, true);
    assert.equal(f.state.ended, true); assert.equal(f.state.source?.destroyed, true);
  }
});
