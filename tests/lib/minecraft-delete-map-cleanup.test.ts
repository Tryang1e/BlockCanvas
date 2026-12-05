import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(readFileSync(new URL("../../src/lib/minecraft.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

type DeleteResult = { success: boolean; status: number; error?: string };
type Client = { deleteMinecraftWorld: (folder: string, preserveSettings?: boolean) => Promise<DeleteResult> };

/** minecraft.ts with the game server answering `status` to /api/world/delete, and the map cleanup recorded. */
function loadClient(status: number, cleanup: (world: string) => Promise<string> = async () => "removed") {
  const exports = {} as Client;
  const cleaned: string[] = [];
  runInNewContext(compiled, {
    exports, Buffer, Date, AbortSignal,
    process: { env: { MINECRAFT_API_SECRET: "test-secret-that-is-long-enough" } },
    console: { warn() {}, error() {} },
    fetch: async () => ({ ok: status < 400, status, text: async () => (status < 400 ? "{}" : JSON.stringify({ error: "busy" })) }),
    require: (id: string) => {
      if (id === "crypto") return require(id);
      if (id === "@/lib/mcServers") return { mcServerUrl: () => "http://mc.test", activeMcServerIds: () => ["main"] };
      if (id === "@/lib/map-tiles/cleanup") return { removeWorldMapFiles: async (world: string) => { cleaned.push(world); return cleanup(world); } };
      assert.ok(id.startsWith("@/lib/"), `unexpected dependency ${id}`);
      return {};
    },
  });
  return { client: exports, cleaned };
}

test("deleting a world for good also removes its map files", async () => {
  const { client, cleaned } = loadClient(200);
  const result = await client.deleteMinecraftWorld("w_gone");
  assert.equal(result.success, true);
  assert.deepEqual([...cleaned], ["w_gone"]);
});

test("archiving a world keeps its map, so a restored world still has one", async () => {
  const { client, cleaned } = loadClient(200);
  const result = await client.deleteMinecraftWorld("w_archived", true);
  assert.equal(result.success, true);
  assert.equal(cleaned.length, 0);
});

test("a deletion the game server refused leaves the map alone", async () => {
  const { client, cleaned } = loadClient(409);
  const result = await client.deleteMinecraftWorld("w_busy");
  assert.equal(result.success, false);
  assert.equal(result.error, "busy");
  assert.equal(cleaned.length, 0);
});

test("a map cleanup that fails does not turn a done deletion into a failure", async () => {
  const { client, cleaned } = loadClient(200, async () => { throw new Error("EPERM"); });
  const result = await client.deleteMinecraftWorld("w_gone");
  assert.equal(result.success, true);
  assert.equal(result.status, 200);
  assert.deepEqual([...cleaned], ["w_gone"]);
});
