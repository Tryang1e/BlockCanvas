import test from "node:test";
import assert from "node:assert/strict";
import { dynmapResource, dynmapFrameUrl, DYNMAP_URLS, filterDynmapConfiguration, filterDynmapUpdate, sanitizeDynmapMarkers } from "../src/lib/dynmap.ts";

test("Dynmap permits only read-only, bounded resource paths", () => {
  assert.equal(dynmapResource([])?.kind, "html");
  assert.equal(dynmapResource(["standalone", "config.js"])?.kind, "bootstrap");
  assert.equal(dynmapResource(["up", "world", "w_private", "12345"])?.world, "w_private");
  assert.equal(dynmapResource(["tiles", "w_private", "flat", "-1_0", "z_0_1.png"])?.world, "w_private");
  assert.equal(dynmapResource(["tiles", "_markers_", "marker_w_private.json"])?.world, "w_private");
  for (const parts of [
    ["up", "sendmessage"], ["up", "login"], ["up", "register"], ["standalone", "dynmap_config.json"],
    ["tiles", "w_private", "..", "secret.png"], ["tiles", "w_private", "%2e%2e", "secret.png"],
    ["tiles", "w_private", "a/b.png"], ["tiles", "w_private", "a\\b.png"], ["tiles", "w_private", "secret.json"],
    ["js", "..", "configuration.txt"], ["images", "evil.svg"], ["up", "world", "w_private", "-1"],
  ]) assert.equal(dynmapResource(parts), null, parts.join("/"));
});

test("Dynmap configuration hides inaccessible worlds and disables write endpoints", () => {
  const input = { worlds: [{ name: "plotworld" }, { name: "private_world" }], defaultworld: "private_world", url: { tiles: "http://private/" }, components: [{ type: "markers" }, { type: "chat" }, { type: "unknown" }], allowchat: true, allowwebchat: true, "login-enabled": true };
  const filtered = filterDynmapConfiguration(input, new Set(["plotworld"]));
  assert.deepEqual(filtered.worlds, [{ name: "plotworld" }]);
  assert.equal(filtered.defaultworld, "plotworld");
  assert.deepEqual(filtered.components, [{ type: "markers" }]);
  assert.deepEqual(filtered.url, DYNMAP_URLS);
  assert.equal(filtered.allowchat, false);
  assert.equal(filtered.allowwebchat, false);
  assert.equal(filtered["login-enabled"], false);
  assert.equal(input.worlds.length, 2);
  assert.deepEqual(filterDynmapConfiguration(input, new Set()).worlds, []);
});

test("Dynmap update cannot expose private players or global chat and join events", () => {
  const tile = { type: "tile", name: "flat/0_0/0_0.png" };
  const marker = { type: "component", ctype: "markers", world: "plotworld" };
  const filtered = filterDynmapUpdate({ players: [{ account: "Visible", world: "plotworld" }, { account: "Hidden", world: "private_world" }], currentcount: 2, updates: [tile, marker, { ...marker, world: "private_world" }, { type: "playerjoin", playerName: "Hidden" }, { type: "playerquit" }, { type: "chat", message: "secret" }] }, new Set(["plotworld"]), "plotworld");
  assert.deepEqual(filtered.players, [{ account: "Visible", name: "Visible", world: "plotworld" }]);
  assert.equal(filtered.currentcount, 1);
  assert.deepEqual(filtered.updates, [tile, marker]);
});

test("Dynmap links preserve valid locations and map old native views to installed flat tiles", () => {
  const url = new URL(dynmapFrameUrl({ world: "w_private", x: -160, y: 64, z: -53, map: "isometric", zoom: -30 }), "https://example.test");
  assert.equal(url.pathname, "/dynmap-proxy/");
  assert.equal(url.searchParams.get("worldname"), "w_private");
  assert.equal(url.searchParams.get("x"), "-160");
  assert.equal(url.searchParams.get("mapname"), "flat");
  assert.equal(url.searchParams.get("zoom"), "0");
  const invalid = new URL(dynmapFrameUrl({ world: "../../secret", x: Infinity, z: 30_000_001, zoom: NaN }), "https://example.test");
  assert.equal(invalid.searchParams.has("worldname"), false);
  assert.equal(invalid.searchParams.has("x"), false);
  assert.equal(invalid.searchParams.has("z"), false);
  assert.equal(invalid.searchParams.get("zoom"), "3");
});

test("Dynmap player and marker text cannot inject HTML into the same-origin viewer", () => {
  const payload = { sets: { public: { label: '<img src=x onerror="alert(1)">', markers: { spawn: { label: "A & B", desc: "<script>alert(1)</script>", markup: true, icon: "../../secret" } } } } };
  const result = sanitizeDynmapMarkers(payload) as typeof payload;
  assert.equal(result.sets.public.label.includes("<"), false);
  assert.equal(result.sets.public.markers.spawn.desc.includes("<"), false);
  assert.equal(result.sets.public.markers.spawn.label, "A &amp; B");
  assert.equal(result.sets.public.markers.spawn.markup, false);
  assert.equal(result.sets.public.markers.spawn.icon, "default");
  assert.deepEqual(sanitizeDynmapMarkers(JSON.parse('{"__proto__":{"polluted":true}}')), {});
  const update = filterDynmapUpdate({ players: [{ world: "plotworld", account: "ValidPlayer", name: "<svg/onload=alert(1)>" }, { world: "plotworld", account: "<bad>" }, { world: "plotworld", account: "__proto__" }], updates: [] }, new Set(["plotworld"]), "plotworld");
  assert.equal((update.players as unknown[]).length, 1);
  assert.equal((update.players as {name: string}[])[0].name, "&lt;svg/onload=alert(1)&gt;");
});
