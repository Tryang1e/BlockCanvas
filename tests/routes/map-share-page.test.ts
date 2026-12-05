import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// 지도 링크 공유 페이지(/map/s/{token}) — 실제 페이지 코드를 그리고, 바깥만(링크 판정·지도 컴포넌트) 가짜로 바꾼다.
const code = ts.transpileModule(await readFile(new URL("../../src/app/map/s/[token]/page.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

type Node = { type: unknown; props: Record<string, unknown> };
type World = { name: string; title: string; center: { x: number; y: number; z: number } };
const NOT_FOUND = new Error("NEXT_NOT_FOUND");
const named = (name: string) => Object.assign(() => null, { displayName: name });
const TileWorldMap = named("TileWorldMap");
const TOKEN = "t".repeat(32);

function load(o: { tiles?: boolean; worlds?: Record<string, World> } = {}) {
  const lookups: string[] = [];
  const exports: Record<string, unknown> = {};
  runInNewContext(code, {
    exports, Promise,
    require(specifier: string) {
      if (specifier === "react/jsx-runtime") return { jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }), jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }), Fragment: "Fragment" };
      if (specifier === "react") return { cache: <T,>(fn: T) => fn };
      if (specifier === "next/navigation") return { notFound: () => { throw NOT_FOUND; } };
      if (specifier === "next/link") return { default: named("Link") };
      if (specifier === "@/lib/map-tiles/server") return { mapTilesEnabled: () => o.tiles !== false };
      if (specifier === "@/lib/native-map/catalog") return { getSharedMapWorld: async (token: string) => { lookups.push(token); return o.worlds?.[token] ?? null; } };
      if (specifier === "@/components/dashboard/TileWorldMap") return { default: TileWorldMap };
      throw new Error(`Unexpected dependency: ${specifier}`);
    },
  });
  const page = exports.default as (props: { params: Promise<{ token: string }> }) => Promise<Node>;
  const metadata = exports.generateMetadata as (props: { params: Promise<{ token: string }> }) => Promise<Record<string, unknown>>;
  const params = (token: string) => ({ params: Promise.resolve({ token }) });
  return { lookups, exports, render: (token: string) => page(params(token)), metadata: (token: string) => metadata(params(token)) };
}
function find(node: unknown, type: unknown): Node | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const child of node) { const found = find(child, type); if (found) return found; } return null; }
  const element = node as Node;
  if (element.type === type) return element;
  return find(element.props?.children, type);
}
const text = (node: unknown): string => !node ? "" : typeof node === "string" || typeof node === "number" ? String(node)
  : Array.isArray(node) ? node.map(text).join("") : typeof node === "object" ? text((node as Node).props?.children) : "";

test("a link that opens shows only that world's map, view only, with the link's token on its requests", async () => {
  const world = { name: "w_one", title: "내 월드", center: { x: 120, y: 64, z: -40 } };
  const { render, metadata, exports, lookups } = load({ worlds: { [TOKEN]: world } });
  assert.equal(exports.dynamic, "force-dynamic");
  const page = await render(TOKEN);
  const map = find(page, TileWorldMap);
  assert.ok(map, "the map is shown");
  assert.deepEqual({ world: map.props.world, share: map.props.share, x: map.props.x, z: map.props.z, title: map.props.title },
    { world: "w_one", share: TOKEN, x: 120, z: -40, title: "내 월드" });
  assert.equal(map.props.fallback, undefined, "no Dynmap stand-in: it would not carry the link");
  assert.match(text(page), /보기 전용/);
  const meta = await metadata(TOKEN);
  assert.equal(meta.title, "내 월드 지도 | BlockCanvas");
  assert.deepEqual({ ...meta.robots as object }, { index: false, follow: false }); // spread: the page runs in its own VM realm
  assert.equal(meta.referrer, "no-referrer", "the token in the address is not sent on to other sites");
  assert.deepEqual(lookups, [TOKEN, TOKEN]);
});

test("a link that does not open (turned off, replaced, junk) is a plain not-found, with a neutral title", async () => {
  const { render, metadata } = load({ worlds: {} });
  await assert.rejects(render(TOKEN), NOT_FOUND);
  await assert.rejects(render("not-a-token"), NOT_FOUND);
  const meta = await metadata(TOKEN);
  assert.equal(meta.title, "공유된 지도 | BlockCanvas");
  assert.deepEqual({ ...meta.robots as object }, { index: false, follow: false }); // spread: the page runs in its own VM realm
});

test("while the web map is off, no link opens and nothing is looked up", async () => {
  const world = { name: "w_one", title: "내 월드", center: { x: 0, y: 64, z: 0 } };
  const { render, metadata, lookups } = load({ tiles: false, worlds: { [TOKEN]: world } });
  await assert.rejects(render(TOKEN), NOT_FOUND);
  assert.equal((await metadata(TOKEN)).title, "공유된 지도 | BlockCanvas");
  assert.deepEqual(lookups, []);
});
