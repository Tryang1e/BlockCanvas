import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
import type * as Presence from "../../src/lib/presence.ts";

const player = { uuid: "ab123456-1234-5678-9012-123456789abc", name: "Builder", nick: "건축가", world: "w_public", x: -120.5, y: 64, z: 750 };
const environment = { name: "w_public", time: 6000, storm: false, thunder: false };
const snapshot = { server_id: "main", startedAt: 900_000, sequence: 1, players: [player], worlds: [environment] };

function load<T>(relative: string, globals: Record<string, unknown>): T {
  const exports = {};
  const source = readFileSync(new URL(relative, import.meta.url), "utf8");
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, ...globals });
  return exports as T;
}

function fixture(signatureValid = true) {
  let now = 1_000_000;
  const presence = load<typeof Presence>("../../src/lib/presence.ts", {
    Date: { now: () => now },
    require(id: string) {
      assert.equal(id, "@/lib/mcServers");
      return { MC_SERVER_IDS: ["main", "project"] };
    },
  });
  const route = load<{ POST(request: Request): Promise<Response> }>("../../src/app/api/minecraft/map-live/route.ts", {
    Buffer, Response,
    require(id: string) {
      if (id === "@/lib/presence") return presence;
      if (id === "@/lib/minecraft") return { verifyInboundSignature: (raw: string, timestamp: string, signature: string) => {
        assert.ok(raw.length > 0);
        assert.equal(timestamp, "test-timestamp");
        assert.equal(signature, "test-signature");
        return signatureValid;
      } };
      // The map feed must not acquire database/quest/activity dependencies from normal presence.
      throw new Error(`Unexpected map telemetry dependency: ${id}`);
    },
  });
  return {
    ...presence,
    advance(ms: number) { now += ms; },
    send(body: unknown) {
      return route.POST(new Request("http://localhost/api/minecraft/map-live", {
        method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "X-Timestamp": "test-timestamp", "X-Signature": "test-signature" },
      }));
    },
  };
}

test("map-only telemetry updates players and environment without ordinary presence side effects", async () => {
  const f = fixture();
  const response = await f.send(snapshot);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(f.getMapPresence().players[0].world, player.world);
  assert.equal(f.getMapEnvironment().worlds[0].time, environment.time);
  assert.equal(f.getPresence().online, false);
  assert.equal(f.getPresence().updatedAt, null);
  assert.equal(f.findPlayerServer(player.uuid), null);
  assert.equal(f.getMapPresence("project").playersAvailable, false);
});

test("unsigned map telemetry and other server IDs cannot inject coordinates", async () => {
  const unsigned = fixture(false);
  assert.equal((await unsigned.send(snapshot)).status, 401);
  assert.equal(unsigned.getMapPresence().updatedAt, null);
  const signed = fixture();
  for (const body of [null, {}, { ...snapshot, server_id: "project" }]) {
    assert.equal((await signed.send(body)).status, 400);
  }
  assert.equal(signed.getMapPresence().updatedAt, null);
});

test("a hidden/disconnected player's removal cannot be undone by ordinary presence or an old packet", async () => {
  const f = fixture();
  f.setPresence("main", 1, [{ uuid: player.uuid, name: player.name }], [player], [environment]);
  assert.equal((await f.send(snapshot)).status, 200);
  assert.equal((await f.send({ ...snapshot, sequence: 2, players: [] })).status, 200);
  f.setPresence("main", 1, [{ uuid: player.uuid, name: player.name }], [player], [environment]);
  assert.equal((await f.send(snapshot)).status, 409);
  assert.equal(f.getMapPresence().playersAvailable, true);
  assert.equal(f.getMapPresence().players.length, 0);
  assert.equal(f.getPresence().count, 1);
  assert.equal("world" in f.getPresence().players[0], false);
});

test("map telemetry expires after 15 seconds without falling back to older coordinates", async () => {
  const f = fixture();
  await f.send(snapshot);
  f.advance(15_000);
  assert.equal(f.getMapPresence().playersAvailable, true);
  f.advance(1);
  f.setPresence("main", 1, [{ uuid: player.uuid, name: player.name }], [player], [environment]);
  assert.equal(f.getMapPresence().playersAvailable, false);
  assert.equal(f.getMapPresence().players.length, 0);
  assert.equal(f.getMapEnvironment().environmentAvailable, false);
  assert.equal(f.getMapEnvironment().worlds.length, 0);
  assert.equal(f.getPresence().online, true);
});

test("server restart accepts a fresh sequence and rejects the old boot or future timestamps", async () => {
  const f = fixture();
  await f.send({ ...snapshot, sequence: 200 });
  assert.equal((await f.send({ ...snapshot, startedAt: 950_000, sequence: 1, players: [] })).status, 200);
  assert.equal((await f.send({ ...snapshot, sequence: 201 })).status, 409);
  assert.equal((await f.send({ ...snapshot, startedAt: 1_030_001 })).status, 409);
  assert.equal(f.getMapPresence().players.length, 0);
});

test("malformed map telemetry is rejected atomically with bounded counts and canonical identifiers", async () => {
  const f = fixture();
  await f.send(snapshot);
  for (const invalid of [
    { startedAt: 0 }, { sequence: -1 }, { sequence: 1.5 },
    { players: [{ ...player, uuid: "invalid" }] },
    { players: [{ ...player, name: "too_long_player_name" }] },
    { players: [{ ...player, x: 30_000_001 }] },
    { players: [{ ...player, world: "minecraft:w_public" }] },
    { players: [{ ...player, world: "../private" }] },
    { players: [{ ...player, nick: "a".repeat(65) }] },
    { players: [player, { ...player, uuid: player.uuid.replaceAll("-", "").toUpperCase() }] },
    { players: Array(501).fill(player) },
    { worlds: [{ ...environment, storm: "false" }] },
    { worlds: [environment, environment] },
    { worlds: Array(513).fill(environment) },
  ]) {
    assert.equal((await f.send({ ...snapshot, sequence: 2, ...invalid })).status, 400);
    assert.equal(f.getMapPresence().players.length, 1);
  }
  assert.equal((await f.send("{broken")).status, 400);
  assert.equal((await f.send(" ".repeat(256 * 1024 + 1))).status, 413);
  assert.equal(f.getMapPresence().players[0].name, player.name);
});

test("a supported empty snapshot keeps the player layer available", async () => {
  const f = fixture();
  assert.equal((await f.send({ ...snapshot, players: [], worlds: [] })).status, 200);
  assert.equal(f.getMapPresence().playersAvailable, true);
  assert.equal(f.getMapPresence().players.length, 0);
  assert.equal(f.getMapEnvironment().environmentAvailable, true);
});

test("the public map route filters dedicated telemetry through the viewer's allowed worlds", async () => {
  const f = fixture();
  await f.send({ ...snapshot, players: [player, {
    ...player, uuid: "cd123456-1234-5678-9012-123456789abc", name: "PrivateBuilder", world: "w_private",
  }], worlds: [environment, { ...environment, name: "w_private", time: 18000 }] });
  const route = load<{ GET(request: Request): Promise<Response> }>("../../src/app/api/map/worlds/route.ts", {
    Response,
    require(id: string) {
      if (id === "@/lib/presence") return f;
      if (id === "@/lib/native-map/request-admission") return mapAdmissionMock();
      if (id === "@/lib/native-map/request-abort") return requestAbort;
      if (id === "@/lib/native-map/service-status") return serviceStatus;
      if (id === "@/lib/native-map/catalog") return {
        listNativeMapWorlds: async () => [{ name: "w_public", title: "Public world" }],
        MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store" },
      };
      throw new Error(`Unexpected map worlds dependency: ${id}`);
    },
  });
  const response = await route.GET(new Request("https://example.invalid/api/map/worlds"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.playersAvailable, true);
  assert.equal(body.players.length, 1);
  assert.equal(body.players[0].account, player.name);
  assert.equal(body.players[0].name, player.nick);
  assert.equal(body.worlds.length, 1);
  assert.equal(body.worlds[0].time, environment.time);
  assert.equal(JSON.stringify(body).includes("w_private"), false);
  assert.equal(JSON.stringify(body).includes("PrivateBuilder"), false);
});
