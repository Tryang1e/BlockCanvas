import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React, { act, type ComponentType } from "react";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);

// Server actions and avatars are replaced before loading either component. No request or transaction can run.
function loadComponent(file: string) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} as { default: ComponentType<Record<string, unknown>> } };
  function localRequire(name: string) {
    if (name === "@/app/actions/minecraft") return {
      getPlotPublicInfo: async () => ({ success: true, found: true, mine: true, ownerName: "Owner", trusted: [], memberCount: 0 }),
      getPlayerPublicInfo: async () => ({ success: true, registered: false }),
    };
    if (name === "@/lib/plotWorlds") return { plotWorldTitle: (world: string) => world };
    if (name === "./McAvatar") return { default: () => React.createElement("span") };
    if (["react", "react/jsx-runtime", "react-dom", "lucide-react"].includes(name)) return require(name);
    throw new Error(`Unexpected dependency: ${name}`);
  }
  new Function("require", "module", "exports", output)(localRequire, loadedModule, loadedModule.exports);
  return loadedModule.exports.default;
}

test("native map menus preserve confirmation, balance checks, transaction identity and management", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost" });
  const globals = {
    window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    const PlotMenu = loadComponent("../../src/components/dashboard/MapPlotContextMenu.tsx");
    const PlayerMenu = loadComponent("../../src/components/dashboard/MapPlayerContextMenu.tsx");
    const plot = { id: "2;3", world: "plot_300", status: "empty", owner: "", price: 40, minX: 0, minZ: 0, maxX: 300, maxZ: 300 };
    const selection = { plot, clientX: 10000, clientY: 10000 };
    const calls: string[][] = [], busy: boolean[] = [];
    let dismisses = 0;
    let resolveClaim: (result: { success: boolean }) => void = () => { throw new Error("Purchase not started"); };
    const claim = (id: string, world: string) => {
      calls.push([id, world]);
      return new Promise((resolve) => { resolveClaim = resolve; });
    };
    const forbidden = () => { throw new Error("Unexpected auction action"); };
    const props = { selection, onDismiss: () => dismisses++, onClaim: claim, onBuyAuction: forbidden, onBusyChange: (value: boolean) => busy.push(value), balance: 100 };
    const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === label);
    const click = async (element: HTMLButtonElement | undefined) => { assert.ok(element); await act(async () => element.click()); };
    const mount = async (Component: ComponentType<Record<string, unknown>>, props: Record<string, unknown>, key: string) => {
      await act(async () => root.render(React.createElement(Component, { ...props, key })));
    };

    await mount(PlotMenu, props, "purchase");
    assert.equal(calls.length, 0);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    assert.ok(Number.parseInt(dialog.style.left) <= window.innerWidth - 8);
    assert.ok(Number.parseInt(dialog.style.top) <= window.innerHeight - 8);
    await click(button("구매 40코인"));
    assert.equal(calls.length, 0, "First click must only open confirmation");
    assert.match(document.body.textContent, /내 잔액/);
    await click(button("구매 확정"));
    assert.deepEqual(calls, [["2;3", "plot_300"]]);
    assert.equal(button("구매 중...")!.disabled, true);
    await click(button("구매 중..."));
    assert.equal(calls.length, 1, "Disabled confirm must not buy twice");
    await act(async () => resolveClaim({ success: true }));
    assert.equal(dismisses, 1);
    assert.deepEqual(busy, [true, false]);

    await mount(PlotMenu, { ...props, balance: 10 }, "insufficient");
    await click(button("구매 40코인"));
    assert.equal(button("구매 확정")!.disabled, true);
    await click(button("구매 확정"));
    assert.equal(calls.length, 1, "Insufficient balance must not invoke purchase");

    await mount(PlotMenu, { ...props, readOnly: true }, "readonly");
    assert.equal(button("구매 40코인"), undefined);

    let managed: string[] | undefined;
    await mount(PlotMenu, {
      ...props, selection: { ...selection, plot: { ...plot, status: "owned", owner: "Owner" } },
      onManage: (...args: string[]) => { managed = args; },
    }, "manage");
    await click(button("내 플롯 — 관리 열기"));
    assert.deepEqual(managed, ["2;3", "plot_300"]);

    let invited: string | undefined;
    await mount(PlayerMenu, {
      selection: { player: { name: "표시 닉네임", account: "ActualAccount", world: "plot_300", x: 0, y: 64, z: 0 }, clientX: 20, clientY: 20 },
      actions: [{ label: "초대", run: (name: string) => { invited = name; } }], onDismiss: () => {},
    }, "player");
    await click(button("초대"));
    assert.equal(invited, "ActualAccount", "Invite must target account, not display nickname");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
