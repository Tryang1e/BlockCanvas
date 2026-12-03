import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(readFileSync(new URL("../../src/lib/minecraft.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
type MinecraftExports = {
  sendToServer: (server: string, endpoint: string, payload: object) => Promise<{ success: boolean; status: number }>;
  verifyInboundSignature: (body: string, timestamp: string, signature: string, secret: string) => boolean;
  verifyCardUrlSignature: (uuid: string, name: string, expiry: string, signature: string, secret: string) => boolean;
};

function loadClient(env: Record<string, string | undefined>) {
  const exports = {} as MinecraftExports;
  runInNewContext(compiled, {
    exports, process: { env }, Buffer, Date, AbortSignal,
    console: { warn() {}, error() {} },
    fetch: () => assert.fail("disabled Link must not send network requests"),
    require: (id: string) => {
      if (id === "crypto") return require(id);
      if (id === "@/lib/mcServers") return { mcServerUrl: () => assert.fail("disabled Link must not resolve a destination") };
      assert.ok(id.startsWith("@/lib/"), `unexpected dependency ${id}`);
      return {};
    },
  });
  return exports;
}

test("disabled Link can load in production without a retired secret and returns immediately without HTTP", async () => {
  const client = loadClient({ NODE_ENV: "production", MINECRAFT_LINK_ENABLED: "0" });
  for (const server of ["main", "project"]) {
    const result = await client.sendToServer(server, "/api/world/create", {});
    assert.equal(result.success, false);
    assert.equal(result.status, 410);
  }
});

test("disabled Link rejects even valid signed callbacks and resource URLs", () => {
  const secret = "test-secret-that-is-long-enough";
  const disabled = loadClient({ NODE_ENV: "production", MINECRAFT_LINK_ENABLED: "0", MINECRAFT_API_SECRET: secret });
  const enabled = loadClient({ NODE_ENV: "production", MINECRAFT_API_SECRET: secret });
  const body = "{}", timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const uuid = "test-player", name = "card", expiry = String(Math.floor(Date.now() / 1000) + 300);
  const urlSignature = createHmac("sha256", secret).update(`${uuid}:${name}:${expiry}`).digest("hex");
  assert.equal(disabled.verifyInboundSignature(body, timestamp, signature, secret), false);
  assert.equal(disabled.verifyCardUrlSignature(uuid, name, expiry, urlSignature, secret), false);
  assert.equal(enabled.verifyInboundSignature(body, timestamp, signature, secret), true);
  assert.equal(enabled.verifyCardUrlSignature(uuid, name, expiry, urlSignature, secret), true);
  assert.throws(() => loadClient({ NODE_ENV: "production" }), /MINECRAFT_API_SECRET/);
});
