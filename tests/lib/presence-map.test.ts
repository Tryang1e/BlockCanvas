import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type * as Presence from "../../src/lib/presence.ts";

const player = { uuid: "ab123456-1234-5678-9012-123456789abc", name: "Builder", nick: "건축가" };
const position = { world: "w_example", x: -120.5, y: 64, z: 750 };

function fixture() {
  let now = 1_000_000;
  const source = readFileSync(new URL("../../src/lib/presence.ts", import.meta.url), "utf8");
  const exports = {} as typeof Presence;
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    Date: { now: () => now },
    require(id: string) {
      assert.equal(id, "@/lib/mcServers");
      return { MC_SERVER_IDS: ["main", "project"] };
    },
  });
  return { ...exports, advance(ms: number) { now += ms; } };
}

function presenceRoute(presence: ReturnType<typeof fixture>, signatureValid = true) {
  const source = readFileSync(new URL("../../src/app/api/minecraft/presence/route.ts", import.meta.url), "utf8");
  const exports = {} as { POST(req: unknown): Promise<{ status: number }> };
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    console,
    require(id: string) {
      if (id === "next/server") return { NextResponse: { json: (_body: unknown, init?: { status: number }) => ({ status: init?.status ?? 200 }) } };
      if (id === "@/lib/presence") return presence;
      if (id === "@/lib/minecraft") return { verifyInboundSignature: () => signatureValid };
      if (id === "@/lib/mcServers") return { isKnownMcServerId: (value: string) => value === "main" || value === "project" };
      if (id === "@/lib/serverUptime") return { recordHeartbeat: async () => {} };
      if (id === "@/lib/minecraftNick") return { syncMinecraftIdentitiesFromPresence: async () => {} };
      if (id === "@/lib/questActivity") return { recordWorldVisits: async () => {} };
      if (id === "@/lib/worldActivity") return { recordWorldActivity: async () => {} };
      throw new Error(`Unexpected presence route dependency: ${id}`);
    },
  });
  return (body: unknown) => exports.POST({ text: async () => JSON.stringify(body), headers: { get: () => null } });
}

test("map coordinates accept finite negative/fractional positions and Minecraft boundary values", () => {
  const f = fixture();
  assert.deepEqual({ ...f.parseMapPresencePosition(position) }, position);
  assert.ok(f.parseMapPresencePosition({ world: "world_nether", x: -30_000_000, y: -32_768, z: 30_000_000 }));
});

test("map coordinates reject non-numbers, non-finite or excessive values and unsafe world names", () => {
  const f = fixture();
  for (const value of [NaN, Infinity, -Infinity, "123", null, undefined]) {
    for (const axis of ["x", "y", "z"]) {
      assert.equal(f.parseMapPresencePosition({ ...position, [axis]: value }), null);
    }
  }
  for (const invalid of [
    { x: 30_000_001 }, { z: -30_000_001 }, { y: 32_769 },
    { world: "../private" }, { world: "world/region" }, { world: "world\\region" },
    { world: "" }, { world: ".." }, { world: "a".repeat(129) },
  ]) assert.equal(f.parseMapPresencePosition({ ...position, ...invalid }), null);
});

test("legacy presence and a supported plugin with no visible players are distinguishable", () => {
  const f = fixture();
  assert.equal(f.getMapPresence().updatedAt, null);
  f.setPresence("main", 1, [player]);
  assert.equal(f.getMapPresence().playersAvailable, false);
  f.setPresence("main", 1, [player], []);
  assert.equal(f.getMapPresence().playersAvailable, true);
  assert.equal(f.getMapPresence().players.length, 0);
  assert.equal(f.getPresence().count, 1);
  assert.equal(f.findPlayerServer(player.uuid), "main");
});

test("positions expire after 45 seconds while ordinary presence keeps its existing 150 second lifetime", () => {
  const f = fixture();
  f.setPresence("main", 1, [player], [{ ...player, ...position }]);
  f.advance(45_000);
  assert.equal(f.getMapPresence().players.length, 1);
  f.advance(1);
  assert.equal(f.getMapPresence().playersAvailable, false);
  assert.equal(f.getMapPresence().players.length, 0);
  assert.equal(f.getPresence().online, true);
  f.advance(105_000);
  assert.equal(f.getPresence().online, false);
});

test("a fresh hidden, disconnected or legacy snapshot removes prior coordinates", () => {
  for (const nextPlayers of [[], undefined]) {
    const f = fixture();
    f.setPresence("main", 1, [player], [{ ...player, ...position }]);
    f.setPresence("main", 1, [player], nextPlayers);
    assert.equal(f.getMapPresence().players.length, 0);
  }
});

test("map positions never enter the existing roster and stay isolated per server", () => {
  const f = fixture();
  f.setPresence("main", 1, [player], [{ ...player, ...position }]);
  f.setPresence("project", 0, [], []);
  assert.deepEqual(f.getPresence().players[0], player);
  assert.equal("world" in f.getPresence().players[0], false);
  assert.equal(f.getMapPresence("project").players.length, 0);
  assert.equal(f.getMapPresence("main").players[0].x, position.x);
});

test("signed heartbeat accepts only supported valid positions while preserving the internal roster", async () => {
  const f = fixture();
  const send = presenceRoute(f);
  const body = {
    map_positions: true,
    players: [
      { ...player, ...position },
      { uuid: "hidden", name: "Hidden", world: position.world },
      { uuid: "invalid", name: "Invalid", ...position, x: 50_000_000 },
    ],
  };
  assert.equal((await send(body)).status, 200);
  assert.equal(f.getPresence().players.length, 3);
  assert.equal(f.getMapPresence().players.length, 1);
  assert.equal("x" in f.getPresence().players[0], false);
  assert.equal(f.getMapPresence().players[0].uuid, player.uuid);
  await send({ ...body, map_positions: undefined });
  assert.equal(f.getMapPresence().playersAvailable, false);
  assert.equal(f.getMapPresence().players.length, 0);
});

test("an unsigned heartbeat cannot inject map coordinates", async () => {
  const f = fixture();
  const result = await presenceRoute(f, false)({ map_positions: true, players: [{ ...player, ...position }] });
  assert.equal(result.status, 401);
  assert.equal(f.getMapPresence().updatedAt, null);
});

test("environment input accepts only canonical worlds, integer time and strict weather booleans", () => {
  const f = fixture();
  const world = { name: "plotworld", time: 23_999, storm: true, thunder: false };
  assert.deepEqual({ ...f.parseMapEnvironment({ ...world, private: "discard" }) }, world);
  for (const invalid of [
    { time: -1 }, { time: 24_000 }, { time: 1.5 }, { time: NaN }, { time: Infinity }, { time: "12000" },
    { storm: 1 }, { storm: "false" }, { thunder: null }, { thunder: undefined },
    { name: "../private" }, { name: "world/region" }, { name: "minecraft:plotworld" }, { name: "" }, { name: "a".repeat(129) },
  ]) assert.equal(f.parseMapEnvironment({ ...world, ...invalid }), null);
});

test("environment capability distinguishes legacy or malformed payloads and expires after 45 seconds", async () => {
  const f = fixture();
  const send = presenceRoute(f);
  const worlds = [{ name: "plotworld", time: 6000, storm: false, thunder: false }];
  await send({ players: [], worlds });
  assert.equal(f.getMapEnvironment().environmentAvailable, false);
  await send({ map_environment: true, worlds });
  assert.equal(f.getMapEnvironment().environmentAvailable, true);
  assert.equal(f.getMapEnvironment().worlds[0].time, 6000);
  assert.equal("worlds" in f.getPresence(), false);
  f.advance(45_000);
  assert.equal(f.getMapEnvironment().worlds.length, 1);
  f.advance(1);
  assert.equal(f.getMapEnvironment().environmentAvailable, false);
  assert.equal(f.getMapEnvironment().worlds.length, 0);
  await send({ map_environment: true, worlds: {} });
  assert.equal(f.getMapEnvironment().environmentAvailable, false);
  await send({ map_environment: true, worlds: [] });
  assert.equal(f.getMapEnvironment().environmentAvailable, true);
});

test("signed environment snapshots filter invalid records, deduplicate worlds and stay server isolated", async () => {
  const f = fixture();
  const send = presenceRoute(f);
  await send({ map_environment: true, worlds: [
    { name: "plotworld", time: 12000, storm: true, thunder: false },
    { name: "plotworld", time: 0, storm: false, thunder: false },
    { name: "w_invalid", time: 24000, storm: false, thunder: false },
  ] });
  assert.equal(f.getMapEnvironment().worlds.length, 1);
  assert.equal(f.getMapEnvironment().worlds[0].time, 12000);
  await send({ server_id: "project", map_environment: true, worlds: [{ name: "project", time: 18000, storm: false, thunder: true }] });
  assert.equal(f.getMapEnvironment("project").worlds[0].name, "project");
  assert.equal(f.getMapEnvironment().worlds[0].name, "plotworld");
  await send({ map_environment: true, worlds: Array.from({ length: 520 }, (_, index) => ({ name: `w_${index}`, time: 0, storm: false, thunder: false })) });
  assert.equal(f.getMapEnvironment().worlds.length, 512);
});

test("unsigned environment metadata cannot change the existing snapshot", async () => {
  const f = fixture();
  const result = await presenceRoute(f, false)({ map_environment: true, worlds: [{ name: "plotworld", time: 0, storm: false, thunder: false }] });
  assert.equal(result.status, 401);
  assert.equal(f.getMapEnvironment().updatedAt, null);
});
