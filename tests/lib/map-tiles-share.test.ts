import test from "node:test";
import assert from "node:assert/strict";
import { isMapShareToken, mapSharePath, mapShareUrl, MAP_SHARE_HEADER } from "../../src/lib/map-tiles/share.ts";

const T = "Ab_-".repeat(8);

test("a share token is exactly 32 base64url characters", () => {
  assert.equal(isMapShareToken(T), true);
  for (const value of [T.slice(1), `${T}A`, `${T.slice(1)}+`, `${T.slice(1)}/`, `${T.slice(1)}=`, `${T.slice(1)}\n`, ` ${T.slice(1)}`, "", null, undefined, 32, { length: 32 }]) {
    assert.equal(isMapShareToken(value), false, JSON.stringify(value));
  }
  assert.equal(MAP_SHARE_HEADER, "X-Map-Share");
  assert.equal(mapSharePath(T), `/map/s/${T}`);
});

test("the link handed out is on the main site, not the creator subdomain the dashboard runs on", () => {
  assert.equal(mapShareUrl(T, "https://steve.craftopia.work"), `https://craftopia.work/map/s/${T}`);
  assert.equal(mapShareUrl(T, "https://craftopia.work"), `https://craftopia.work/map/s/${T}`);
  assert.equal(mapShareUrl(T, "https://STEVE.Craftopia.Work"), `https://craftopia.work/map/s/${T}`);
  // Locally: localhost, keeping the port (a subdomain of localhost is the creator's site there too).
  assert.equal(mapShareUrl(T, "http://steve.localhost:3101"), `http://localhost:3101/map/s/${T}`);
  assert.equal(mapShareUrl(T, "http://localhost:3000"), `http://localhost:3000/map/s/${T}`);
  // Any other host (a preview, a test server): its own origin.
  assert.equal(mapShareUrl(T, "https://preview.example.test"), `https://preview.example.test/map/s/${T}`);
  assert.equal(mapShareUrl(T, "https://craftopia.work.example.test"), `https://craftopia.work.example.test/map/s/${T}`);
  assert.equal(mapShareUrl(T, "not a url"), `/map/s/${T}`);
});
