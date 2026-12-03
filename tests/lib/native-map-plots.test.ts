import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
import type * as Plots from "../../src/lib/native-map/plots.ts";

const compiled = Object.fromEntries(Object.entries({
  plots: "../../src/lib/native-map/plots.ts",
  route: "../../src/app/api/map/plots/route.ts",
  discord: "../../src/app/api/discord/plot/route.ts",
}).map(([key, file]) => [key, ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText]));

function overlay(world = "plotworld") {
  return { id: "-2;3", world, status: "empty", owner: "", price: 120, minX: -300, minZ: 100, maxX: -200, maxZ: 200 };
}
function harness() {
  const state = { now: 1_000_000, calls: 0, authorizations: 0, allowed: true,
    payload: { plots: [overlay()], updatedAt: 1_000_000 } as unknown,
    success: true, wait: null as Promise<void> | null, env: { PUBLIC_BASE_DOMAIN: "craftopia.work" },
  };
  let plots = {} as typeof Plots;
  function load(key: string) {
    const exports: Record<string, unknown> = {};
    runInNewContext(compiled[key], { exports, Buffer, URL, URLSearchParams, Response, console, process: { env: state.env },
      Date: { now: () => state.now },
      require(name: string) {
        if (name === "@/lib/minecraft") return {
          verifyInboundSignature: () => true,
          sendToServer: async (server: string, endpoint: string, payload: { world: string }, timeout: number) => {
            assert.equal(server, "main"); assert.equal(endpoint, "/api/map/plots"); assert.equal(timeout, 8000);
            assert.ok(["plotworld", "plot_300", "plot_500", "plot_1000"].includes(payload.world));
            state.calls++; await state.wait;
            return { success: state.success, status: state.success ? 200 : 500, message: typeof state.payload === "string" ? state.payload : JSON.stringify(state.payload) };
          },
        };
        if (name === "@/lib/native-map/catalog") return {
          MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" },
          getAuthorizedMapWorld: async () => { state.authorizations++; return state.allowed ? { name: "plotworld" } : null; },
        };
        if (name === "@/lib/native-map/plots") return plots;
        if (name === "@/lib/native-map/request-admission") return mapAdmissionMock();
        if (name === "@/lib/native-map/request-abort") return requestAbort;
        if (name === "@/lib/native-map/service-status") return serviceStatus;
        if (name === "next/server") return { NextResponse: { json: Response.json } };
        if (name === "@/lib/discordApiSecret") return { DISCORD_API_SECRET: "test-key" };
        if (name === "@/lib/prisma") return { prisma: {
          profile: { findFirst: async () => ({ id: "owner", minecraft_username: "Tester" }) },
          minecraftPlot: { findFirst: async () => ({ id: "plot", plot_id: "-2;3", world: "plot_300", center_x: -250, center_z: 150, members: "[]", trusted_players: "[]" }) },
        } };
        throw new Error(`Unexpected dependency ${name}`);
      },
    });
    return exports;
  }
  plots = load("plots") as typeof Plots;
  const route = load("route") as { GET(req: Request): Promise<Response> };
  const discord = load("discord") as { POST(req: Request): Promise<Response> };
  return { state, plots, route, discord };
}

test("plot snapshots validate every record, negative coordinates, freshness and bounded payloads", () => {
  const { state, plots } = harness();
  const parse = (data: unknown) => plots.parseMapPlotSnapshot(JSON.stringify(data), "plotworld");
  assert.equal(parse(state.payload).plots[0].minX, -300);
  for (const change of [
    { id: "2,3" }, { id: "2147483648;1" }, { world: "plot_300" }, { status: "free" },
    { price: -1 }, { price: "10" }, { owner: "x\nname" }, { owner: "x".repeat(81) },
    { minX: -30_000_001 }, { maxX: -300 }, { minZ: "0" },
  ]) assert.throws(() => parse({ plots: [{ ...overlay(), ...change }], updatedAt: state.now }));
  assert.throws(() => parse({ plots: [overlay(), overlay()], updatedAt: state.now }));
  assert.throws(() => parse({ plots: Array.from({ length: 2001 }, () => overlay()), updatedAt: state.now }));
  assert.throws(() => parse({ plots: [], updatedAt: state.now - 90_001 }));
  assert.throws(() => parse({ plots: [], updatedAt: state.now + 5_001 }));
  assert.throws(() => parse({ plots: [], updatedAt: state.now, ignored: "가".repeat(400_000) }));
  assert.throws(() => plots.parseMapPlotSnapshot("not JSON", "plotworld"));
  assert.throws(() => plots.parseMapPlotSnapshot(JSON.stringify(state.payload), "w_private"));
});

test("plot requests deduplicate by world, expire in ten seconds and never turn failure into empty or stale data", async () => {
  const { state, plots } = harness();
  let release!: () => void;
  state.wait = new Promise<void>((resolve) => { release = resolve; });
  const first = plots.getNativeMapPlots("plotworld"), second = plots.getNativeMapPlots("plotworld");
  assert.equal(state.calls, 1); release();
  const [a, b] = await Promise.all([first, second]); assert.equal(a, b);
  state.now += 9999; assert.equal(await plots.getNativeMapPlots("plotworld"), a); assert.equal(state.calls, 1);
  state.now += 1; state.success = false; state.payload = "secret upstream failure";
  await assert.rejects(plots.getNativeMapPlots("plotworld"), /unavailable/); assert.equal(state.calls, 2);
  state.success = true; state.payload = { plots: [], updatedAt: state.now };
  assert.equal((await plots.getNativeMapPlots("plotworld")).plots.length, 0); assert.equal(state.calls, 3);
  await plots.getNativeMapPlots("plot_300"); assert.equal(state.calls, 4, "different worlds have separate cache entries");
});

test("a cached snapshot expires at ninety seconds of source age even before its cache TTL", async () => {
  const { state, plots } = harness();
  state.payload = { plots: [overlay()], updatedAt: state.now - 89_000 };
  await plots.getNativeMapPlots("plotworld");
  state.now += 1001;
  await assert.rejects(plots.getNativeMapPlots("plotworld"));
  assert.equal(state.calls, 2);
});

test("plot HTTP route rechecks authorization before cache and redacts upstream failures", async () => {
  const { state, route } = harness();
  const request = (world = "plotworld") => route.GET(new Request(`https://craftopia.work/api/map/plots?world=${world}`));
  assert.equal((await request("w_private")).status, 404); assert.equal(state.calls, 0); assert.equal(state.authorizations, 0);
  let response = await request(); assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control") || "", /private, no-store/);
  assert.equal(response.headers.get("Vary"), "Cookie");
  response = await request(); assert.equal(response.status, 200); assert.equal(state.calls, 1); assert.equal(state.authorizations, 2);
  state.allowed = false; assert.equal((await request()).status, 404); assert.equal(state.calls, 1);
  state.allowed = true; state.now += 10_001; state.success = false; state.payload = "sensitive upstream URL and secret";
  response = await request(); assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /sensitive|secret|upstream/);
});

test("Discord plot links restore native map coordinates and use canonical configuration rather than request headers", async () => {
  const { state, discord } = harness();
  const request = () => new Request("https://evil.example/api/discord/plot", { method: "POST", headers: { host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "javascript" }, body: JSON.stringify({ discord_id: "123", plot_id: "-2;3" }) });
  let response = await discord.POST(request());
  const data = await response.json();
  const url = new URL(data.plot.mapUrl);
  assert.equal(url.origin, "https://craftopia.work"); assert.equal(url.pathname, "/map");
  assert.deepEqual(Object.fromEntries(url.searchParams), { world: "plot_300", x: "-250", y: "64", z: "150", zoom: "3" });
  state.env.PUBLIC_BASE_DOMAIN = "maps.example.org";
  response = await discord.POST(request()); assert.equal(new URL((await response.json()).plot.mapUrl).origin, "https://maps.example.org");
  state.env.PUBLIC_BASE_DOMAIN = "example.org@evil.example/path";
  response = await discord.POST(request()); assert.equal(new URL((await response.json()).plot.mapUrl).origin, "https://craftopia.work");
});
