import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React, { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";
import * as shareModule from "../../src/lib/map-tiles/share.ts";

// 건축 대시보드 월드 지도의 "링크 공유" 창 — 실제 컴포넌트를 실제 React 로 그리고, 서버 액션만 기록용 가짜로 바꾼다.
// 대시보드는 크리에이터 서브도메인에서 열리지만, 건네는 링크는 메인 사이트(craftopia.work) 주소다.
const require = createRequire(import.meta.url);
const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "https://steve.craftopia.work/minecraft" });
for (const [key, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
// react-dom 은 전역 window 를 만든 뒤에 불러온다(정적 import 는 끌어올려져 window 보다 먼저 실행된다).
const { createRoot } = await import("react-dom/client");

type State = { success: true; token: string | null } | { success: false; error: string };
const calls: unknown[][] = [];
const copied: string[] = [];
let replies: { get: State[]; share: State[]; unshare: State[] } = { get: [], share: [], unshare: [] };
const next = (list: State[]): State => list.shift() ?? { success: false, error: "no reply scripted" };
Object.defineProperty(dom.window.navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });

const code = ts.transpileModule(readFileSync(new URL("../../src/components/dashboard/WorldMapShareDialog.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} as Record<string, unknown> };
new Function("require", "module", "exports", code)((id: string) => {
  if (id === "@/app/actions/worldMapShare") return {
    getWorldMapShare: async (...args: unknown[]) => { calls.push(["get", ...args]); return next(replies.get); },
    shareWorldMap: async (...args: unknown[]) => { calls.push(["share", ...args]); return next(replies.share); },
    unshareWorldMap: async (...args: unknown[]) => { calls.push(["unshare", ...args]); return next(replies.unshare); },
  };
  if (id === "@/lib/map-tiles/share") return shareModule;
  if (id === "./WorldActionDialog") return { default: ({ children, title }: { children?: ReactNode; title: string }) => React.createElement("div", { "aria-label": title }, children) };
  if (id === "./WorldDetail.module.css") return { default: {} };
  if (id === "lucide-react") return new Proxy({}, { get: () => () => null });
  return require(id);
}, loaded, loaded.exports);
const WorldMapShareDialog = loaded.exports.default as (props: Record<string, unknown>) => ReactNode;

// 테스트마다 새 컨테이너. DOM 요소를 assert 에 바로 넘기지 말 것 — 실패 메시지가 JSDOM 객체 전체를 출력하려다 끝나지 않는다.
async function withDialog(props: Record<string, unknown>, body: (host: HTMLElement, closed: () => number) => Promise<void>) {
  calls.length = 0; copied.length = 0;
  let closes = 0;
  const host = dom.window.document.createElement("section");
  dom.window.document.body.append(host);
  const root: Root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(WorldMapShareDialog, { worldId: "world-1", worldName: "내 월드", onClose: () => { closes++; }, ...props })));
    await body(host, () => closes);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}
const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")].map(button => button.textContent?.trim() ?? "");
async function press(host: HTMLElement, label: string) {
  const button = [...host.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
  assert.ok(button !== undefined, `button "${label}" among ${JSON.stringify(buttons(host))}`);
  await act(async () => { button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
}
const link = (host: HTMLElement) => host.querySelector<HTMLInputElement>("input[readonly]")?.value ?? null;
const alerts = (host: HTMLElement) => [...host.querySelectorAll("[role=alert]")].map(node => node.textContent ?? "");
const A = "a".repeat(32), B = "b".repeat(32);

test("the owner makes a link, copies it, replaces it with a new one, and turns sharing off", () => {
  replies = { get: [{ success: true, token: null }], share: [{ success: true, token: A }, { success: true, token: B }], unshare: [{ success: true, token: null }] };
  return withDialog({}, async (host) => {
    assert.match(host.textContent ?? "", /로그인하지 않아도/);
    assert.match(host.textContent ?? "", /둘러보기만/);
    assert.equal(link(host), null);
    await press(host, "링크 만들기");
    assert.equal(link(host), `https://craftopia.work/map/s/${A}`);
    await press(host, "복사");
    assert.deepEqual(copied, [`https://craftopia.work/map/s/${A}`]);
    assert.match(host.textContent ?? "", /복사했어요/);
    await press(host, "새 링크로 바꾸기");
    assert.equal(link(host), `https://craftopia.work/map/s/${B}`);
    assert.match(host.textContent ?? "", /예전 링크는 이제 열리지 않아요/);
    await press(host, "공유 끄기");
    assert.equal(link(host), null);
    assert.ok(buttons(host).includes("링크 만들기"));
    assert.deepEqual(calls, [["get", "world-1"], ["share", "world-1", false], ["share", "world-1", true], ["unshare", "world-1"]]);
  });
});

test("a link already on shows at once; closing goes through onClose", () => {
  replies = { get: [{ success: true, token: A }], share: [], unshare: [] };
  return withDialog({}, async (host, closed) => {
    assert.equal(link(host), `https://craftopia.work/map/s/${A}`);
    assert.ok(!buttons(host).includes("링크 만들기"));
    await press(host, "닫기");
    assert.equal(closed(), 1);
  });
});

test("a failure is shown, and the link stays as it was", () => {
  replies = { get: [{ success: true, token: A }], share: [{ success: false, error: "링크 공유를 처리하지 못했습니다." }], unshare: [] };
  return withDialog({}, async (host) => {
    await press(host, "새 링크로 바꾸기");
    assert.deepEqual(alerts(host), ["링크 공유를 처리하지 못했습니다."]);
    assert.equal(link(host), `https://craftopia.work/map/s/${A}`);
  });
});

test("when the state cannot be read, nothing is offered but closing", () => {
  replies = { get: [{ success: false, error: "월드를 찾을 수 없습니다." }], share: [], unshare: [] };
  return withDialog({}, async (host) => {
    assert.deepEqual(alerts(host), ["월드를 찾을 수 없습니다."]);
    assert.deepEqual(buttons(host), ["닫기"]);
  });
});

test("a world staff suspended from sharing: no new link, the link is not shown, but sharing can be turned off", () => {
  replies = { get: [{ success: true, token: A }], share: [], unshare: [{ success: true, token: null }] };
  return withDialog({ suspended: true }, async (host) => {
    assert.match(alerts(host).join(" "), /관리자가 이 월드의 공유를 정지/);
    assert.equal(link(host), null);
    assert.deepEqual(buttons(host), ["닫기", "공유 끄기"]);
    await press(host, "공유 끄기");
    assert.deepEqual(buttons(host), ["닫기"]);
  });
});
