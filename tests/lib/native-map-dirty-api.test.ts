import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { parseMapDirtySnapshot } from "../../src/lib/native-map/dirty-chunks.ts";

test("signed dirty API authenticates before durable admission, bounds bodies, and keeps retry/conflict semantics", async () => {
  let enabled = true, authorized = true, calls = 0, conflict = false;
  const evaluated = { exports: {} as { POST(request: Request): Promise<Response> } };
  const code = ts.transpileModule(readFileSync("src/app/api/minecraft/map-dirty/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", code)((name: string) => {
    if (name.endsWith("/minecraft")) return { verifyInboundSignature: () => authorized };
    if (name.endsWith("/dirty-chunks")) return { parseMapDirtySnapshot };
    if (name.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => enabled, mapCompilerCall: async (command: string) => {
      assert.equal(command, "dirty"); calls++; if (conflict) throw Object.assign(new Error("conflict"), { code: "DIRTY_CONFLICT" }); return { accepted: true, duplicate: true };
    } };
    throw new Error(name);
  }, evaluated, evaluated.exports);
  const body = { server_id: "main", epoch: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", startedAt: Date.now() - 1000, sentAt: Date.now(), sequence: 1, changes: [], overflow: true };
  const post = (raw = JSON.stringify(body)) => evaluated.exports.POST(new Request("https://example.invalid/api/minecraft/map-dirty", { method: "POST", body: raw }));
  authorized = false; assert.equal((await post()).status, 401); assert.equal(calls, 0);
  authorized = true; assert.equal((await post("not JSON")).status, 400); assert.equal(calls, 0);
  assert.equal((await post("x".repeat(128 * 1024 + 1))).status, 413); assert.equal(calls, 0);
  assert.deepEqual(await (await post()).json(), { accepted: true, duplicate: true }); assert.equal(calls, 1);
  conflict = true; assert.equal((await post()).status, 409);
  enabled = false; assert.equal((await post()).status, 503); assert.equal(calls, 2);
});
