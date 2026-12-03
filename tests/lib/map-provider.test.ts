import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mapProvider, nativeMapEnabled } from "../../src/lib/map-provider.ts";

test("provider defaults preserve native operation until explicitly retired", () => {
  assert.equal(mapProvider({}), "native");
  assert.equal(nativeMapEnabled({}), true);
  assert.equal(mapProvider({ MAP_PROVIDER: "dynmap" }), "dynmap");
  assert.equal(nativeMapEnabled({ MAP_PROVIDER: "dynmap", BLOCKCANVAS_MAP_COMPILER: "1" }), false);
  assert.equal(nativeMapEnabled({ BLOCKCANVAS_NATIVE_MAP_ENABLED: "0", BLOCKCANVAS_MAP_PREBUILD: "1" }), false);
});

test("Dynmap web startup does not even import the prebuilder despite leftover enabled worker flags", async () => {
  const compiled = ts.transpileModule(readFileSync(new URL("../../src/instrumentation.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const flags of [{ MAP_PROVIDER: "dynmap" }, { BLOCKCANVAS_NATIVE_MAP_ENABLED: "0" }]) {
    const env = { ...flags, NEXT_RUNTIME: "nodejs", BLOCKCANVAS_MAP_PREBUILD: "1", BLOCKCANVAS_MAP_COMPILER: "1" };
    const exports: { register?: () => Promise<void> } = {};
    runInNewContext(compiled, {
      exports, process: { env },
      require: (id: string) => {
        assert.equal(id, "./lib/map-provider", "no renderer dependency may be initialized");
        return { nativeMapEnabled: () => nativeMapEnabled(env) };
      },
    });
    await exports.register!();
  }
});
