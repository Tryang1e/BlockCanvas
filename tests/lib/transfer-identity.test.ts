import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as crypto from "node:crypto";
import * as net from "node:net";
import ts from "typescript";

function fixture(trusted: boolean) {
  const source = readFileSync(new URL("../../src/lib/transferIdentity.ts", import.meta.url), "utf8");
  const exports = {} as { guestTransferKey(request: Request): string };
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, process: { env: { BLOCKCANVAS_MAP_TRUST_PROXY: trusted ? "1" : "0" } },
    require(id: string) {
      if (id === "node:crypto") return crypto;
      if (id === "node:net") return net;
      throw new Error(`Unexpected identity dependency: ${id}`);
    },
  });
  return (headers: Record<string, string> = {}) => exports.guestTransferKey(new Request("http://localhost/api/map/worlds", { headers }));
}

test("untrusted proxy headers cannot create fresh anonymous bandwidth identities", () => {
  const key = fixture(false);
  assert.equal(key(), "guest:shared");
  assert.equal(key({ "cf-connecting-ip": "192.0.2.1", "x-forwarded-for": "198.51.100.10" }), "guest:shared");
  assert.equal(key({ "cf-connecting-ip": "192.0.2.2" }), "guest:shared");
});

test("trusted map and file requests share a validated pseudonymous IP identity", () => {
  const key = fixture(true);
  const mapKey = key({ "cf-connecting-ip": "192.0.2.1" });
  assert.equal(mapKey, key({ "x-real-ip": "192.0.2.1" }));
  assert.equal(mapKey, key({ "x-forwarded-for": "192.0.2.1, 198.51.100.10" }));
  assert.notEqual(mapKey, key({ "cf-connecting-ip": "192.0.2.2" }));
  assert.match(mapKey, /^guest:[a-f\d]{64}$/);
  assert.equal(mapKey.includes("192.0.2.1"), false);
  assert.equal(key({ "cf-connecting-ip": "not-an-ip" }), "guest:shared");
  assert.equal(key({ "cf-connecting-ip": "192.0.2.1, 192.0.2.2" }), "guest:shared");
});

test("IPv6 guests are one identity per /64, so one subscriber cannot mint fresh identities", () => {
  const key = fixture(true);
  const home = key({ "cf-connecting-ip": "2001:db8:1:2::1" });
  assert.equal(key({ "cf-connecting-ip": "2001:db8:1:2:ffff:ffff:ffff:fffe" }), home, "another address in the same /64");
  assert.equal(key({ "cf-connecting-ip": "2001:0DB8:0001:0002:0:0:0:9" }), home, "spelled out, upper case");
  assert.notEqual(key({ "cf-connecting-ip": "2001:db8:1:3::1" }), home, "the next /64");
  assert.equal(key({ "cf-connecting-ip": "::ffff:192.0.2.1" }), key({ "cf-connecting-ip": "192.0.2.1" }), "IPv4-mapped is the IPv4 address");
  assert.notEqual(key({ "cf-connecting-ip": "::ffff:192.0.2.1" }), key({ "cf-connecting-ip": "::ffff:192.0.2.2" }));
  assert.equal(key({ "cf-connecting-ip": "64:ff9b::192.0.2.1" }), key({ "cf-connecting-ip": "64:ff9b::1" }), "an embedded IPv4 tail lies past the /64");
  assert.match(home, /^guest:[a-f\d]{64}$/);
});
