import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import path from "node:path";

test("compiler registry renewal stays active when autonomous prebuild is disabled and never starts a local writer", async t => {
  const old = process.env.BLOCKCANVAS_MAP_PREBUILD; process.env.BLOCKCANVAS_MAP_PREBUILD = "0";
  const isolated = {} as { __bcMapCompilerPublisher?: { timer: ReturnType<typeof setTimeout> | null; stopped: boolean } };
  t.after(() => { if (old === undefined) delete process.env.BLOCKCANVAS_MAP_PREBUILD; else process.env.BLOCKCANVAS_MAP_PREBUILD = old;
    const publisher = isolated.__bcMapCompilerPublisher; if (publisher) { publisher.stopped = true; if (publisher.timer) clearTimeout(publisher.timer); } });
  let publications = 0;
  const output = { exports: {} as { startNativeMapPrebuild(): unknown; nativeMapPrebuildStatus(world: string): unknown } };
  const code = ts.transpileModule(readFileSync("src/lib/native-map/prebuild-runtime.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", "globalThis", code)((name: string) => {
    if (name === "node:path") return path;
    if (name.endsWith("mcServerDir")) return { MC_SERVER_DIR: "unused" };
    if (name === "./compiler-client") return { nativeMapCompilerEnabled: () => true, mapCompilerCall: async (command: string, input: unknown) => {
      assert.equal(command, "sources"); assert.deepEqual(input, { sources: [{ name: "void", directory: "authorized" }] }); publications++; return { prebuild: {} };
    } };
    if (name === "./catalog") return { listNativeMapPrebuildSources: async () => [{ name: "void", directory: "authorized" }] };
    if (name === "./store") return { getNativeMapStore: () => { throw new Error("A web writer must not start"); } };
    if (["./prebuild", "./zone-runtime", "./zone-mesh"].includes(name)) return {};
    throw new Error(name);
  }, output, output.exports, isolated);
  assert.equal(output.exports.startNativeMapPrebuild(), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(publications, 1); assert.ok(isolated.__bcMapCompilerPublisher?.timer);
  output.exports.startNativeMapPrebuild(); await new Promise(resolve => setImmediate(resolve)); assert.equal(publications, 1, "One publisher per web process");
});
