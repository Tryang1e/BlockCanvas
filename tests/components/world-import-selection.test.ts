import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React, { act, type ComponentType } from "react";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
function loadModal() {
  const code = ts.transpileModule(readFileSync("src/components/dashboard/WorldCreateModal.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} as { default: ComponentType<Record<string, unknown>> } };
  function mockedRequire(id: string) {
    if (["react", "react/jsx-runtime", "lucide-react"].includes(id)) return require(id);
    if (id === "@/app/actions/worlds") return { createWorld: () => { throw new Error("Unexpected basic creation"); } };
    if (id === "@/lib/worldIcons") return { WORLD_ICONS: [], worldIconSrc: () => null };
    if (id === "@/components/dashboard/FlatLayerEditor") return { FlatPresetPicker: () => null, FlatLayerEditor: () => null, flatSpecError: () => null };
    if (id === "@/lib/flatPreset") return { CLASSIC_FLAT_SPEC: {}, flatPreset: () => null };
    if (id === "@/lib/worldQuota") return { formatBytes: (bytes: number) => `${bytes} bytes` };
    if (id === "@/lib/useFileDrop") return { useFileDrop: () => ({ dragging: false, dropProps: {} }) };
    if (id === "@/lib/uploadChunk") return { UPLOAD_CHUNK_SIZE: 8 * 1024 * 1024, clientUploadBytesPerSec: () => 0 };
    if (id === "@/lib/transferEta") return { etaRangeText: () => "1초", UPLOAD_ETA_BPS: 1 };
    if (id === "@/lib/worldImportErrors") {
      const errorsModule = { exports: {} };
      const code = ts.transpileModule(readFileSync("src/lib/worldImportErrors.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
      new Function("module", "exports", code)(errorsModule, errorsModule.exports);
      return errorsModule.exports;
    }
    if (id === "./WorldActionDialog") return { default: ({ children }: { children: React.ReactNode }) => React.createElement("section", { role: "dialog" }, children) };
    throw new Error(`Unexpected dependency: ${id}`);
  }
  new Function("require", "module", "exports", code)(mockedRequire, loadedModule, loadedModule.exports);
  return loadedModule.exports.default;
}

test("world ZIP inspection requires a single explicit choice and preserves uncertain confirmation", async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost" });
  const globals = {
    window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node, navigator: dom.window.navigator, sessionStorage: dom.window.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true, fetch: globalThis.fetch,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  const Modal = loadModal();
  const source = { id: "overworld-a", label: "선택할 월드", path: "World A", dimension: "minecraft:overworld", selectable: true, version: "26.1", height: { min_y: -64, max_y_exclusive: 2032 }, sizeBytes: 16384 };
  const other = { ...source, id: "overworld-b", label: "다른 월드", path: "World B" };
  const blocked = { ...source, id: "nether", label: "네더", dimension: "minecraft:the_nether", selectable: false, error: "import_dimension_unsupported" };
  const sha = "a".repeat(64);
  const zip = new File([new Uint8Array([0x50, 0x4b, 3, 4])], "worlds.zip", { lastModified: 123 });
  let requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  let done: string[] = [];
  let confirmMode: "success" | "lost" | "rejected" | "retryable" | "unauthorized" = "success";
  let candidates = [source];
  let lockedSelection: Record<string, unknown> | undefined;
  let inspectExpired = false;
  globalThis.fetch = (async (input: string | URL | Request, options?: RequestInit) => {
    const url = String(input);
    const body = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
    requests.push({ url, body });
    if (url.startsWith("/api/world/import/inspect?") && inspectExpired) {
      return Response.json({ success: false, error: "검사 결과가 만료되었습니다." }, { status: 410 });
    }
    if (url === "/api/world/import/confirm") {
      if (confirmMode === "lost") throw new TypeError("Response lost after server accepted registration");
      if (confirmMode === "rejected") return Response.json({ success: false, pending: false, retryable: false, error: "선택한 월드 검증에 실패했습니다." }, { status: 400 });
      if (confirmMode === "retryable") return Response.json({ success: false, pending: false, retryable: true, error: "잠시 후 다시 확인하세요." }, { status: 503 });
      if (confirmMode === "unauthorized") return Response.json({ success: false, error: "로그인해 주세요." }, { status: 401 });
      return Response.json({ success: true, worldId: "registered-world" });
    }
    const params = new URL(url, "http://localhost").searchParams;
    return Response.json({ success: true, uploadId: params.get("uploadId"), inspection: { archiveSha256: sha, candidates, warnings: ["only_selected_world_will_be_imported", "nether_and_end_not_supported"] }, ...(lockedSelection ? { lockedSelection } : {}) });
  }) as typeof fetch;
  const click = async (element: Element | null | undefined) => {
    assert.ok(element);
    await act(async () => { (element as HTMLElement).click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  const primary = () => document.querySelector<HTMLButtonElement>('[data-world-action="primary"]')!;
  const mount = async (key: string) => {
    await act(async () => root.render(React.createElement(Modal, { key, open: true, onDone: (id: string) => done.push(id), onClose: () => {}, quota: null })));
    await click([...document.querySelectorAll("button")].find((button) => button.textContent?.includes("월드 삽입")));
  };
  const chooseFile = async (file = zip) => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  };
  const rename = async (name: string) => {
    const input = document.querySelector<HTMLInputElement>("#create-world-name")!;
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, name);
    await act(async () => input.dispatchEvent(new dom.window.Event("input", { bubbles: true })));
  };
  const start = async (key: string) => { await mount(key); await rename("등록 이름"); await chooseFile(); await click(primary()); };

  try {
    await t.test("inspection alone never registers, even with one selectable candidate", async () => {
      await start("single");
      assert.equal(requests.length, 1);
      assert.equal(done.length, 0);
      assert.equal(document.querySelector<HTMLInputElement>('input[type="radio"]')!.checked, false);
      assert.equal(primary().textContent, "선택한 월드 등록");
      assert.equal(primary().disabled, true);
      assert.match(document.body.textContent!, /Y -64~2031/);
      assert.match(document.body.textContent!, /26\.1/);
      assert.match(document.body.textContent!, /네더·엔드 차원과 해당 차원으로의 연결은 가져오지 않습니다/);
      assert.doesNotMatch(document.body.textContent!, /only_selected_world_will_be_imported|nether_and_end_not_supported/);
      await click(primary());
      assert.equal(requests.length, 1);
      await click(document.querySelector('input[type="radio"]'));
      await click(primary());
      assert.equal(requests.length, 2);
      assert.equal(requests[1].url, "/api/world/import/confirm");
      assert.deepEqual(requests[1].body, { uploadId: new URL(requests[0].url, "http://localhost").searchParams.get("uploadId"), sourceId: source.id, archiveSha256: sha, name: "등록 이름" });
      assert.deepEqual(done, ["registered-world"]);
      assert.equal(sessionStorage.length, 0);
    });

    await t.test("unavailable entries stay disabled, another file clears inspection and selection", async () => {
      requests = []; done = []; candidates = [source, other, blocked];
      await start("multiple");
      assert.equal(document.querySelector<HTMLInputElement>('input[value="nether"]')!.disabled, true);
      assert.match(document.body.textContent!, /이 차원은 현재 개인월드로 가져올 수 없습니다/);
      assert.doesNotMatch(document.body.textContent!, /import_dimension_unsupported/);
      await click(document.querySelector('input[value="overworld-b"]'));
      assert.equal(document.querySelector<HTMLInputElement>('input[value="overworld-a"]')!.checked, false);
      await chooseFile(new File(["PKother"], "another.zip", { lastModified: 124 }));
      assert.equal(document.querySelectorAll('input[type="radio"]').length, 0);
      assert.equal(primary().textContent, "업로드 후 검사");
      assert.equal(requests.filter((request) => request.url.endsWith("/confirm")).length, 0);
    });

    await t.test("lost confirmation locks selection, survives remount, and retries identical request", async () => {
      sessionStorage.clear(); requests = []; done = []; confirmMode = "lost";
      await start("uncertain");
      await click(document.querySelector('input[value="overworld-b"]'));
      await click(primary());
      const frozen = requests.at(-1)!.body;
      assert.equal(primary().textContent, "등록 결과 다시 확인");
      assert.equal(document.querySelector('input[type="file"]')!.matches(":disabled"), true);
      await click(document.querySelector('input[value="overworld-a"]'));
      assert.equal(document.querySelector<HTMLInputElement>('input[value="overworld-b"]')!.checked, true);
      await mount("reload");
      await chooseFile();
      assert.equal(primary().textContent, "등록 결과 다시 확인");
      assert.equal(document.querySelector<HTMLInputElement>("#create-world-name")!.value, "등록 이름");
      assert.equal(document.querySelector('input[type="file"]')!.matches(":disabled"), true);
      assert.equal(requests.length, 2, "Remount and file selection must not confirm or reupload automatically");
      confirmMode = "success";
      await click(primary());
      assert.deepEqual(requests.at(-1)!.body, frozen);
      assert.deepEqual(done, ["registered-world"]);
      assert.equal(sessionStorage.length, 0);
    });

    await t.test("only an explicit final failure unlocks selection", async () => {
      for (const mode of ["retryable", "unauthorized", "rejected"] as const) {
        sessionStorage.clear(); requests = []; confirmMode = mode;
        await start(`failure-${mode}`);
        await click(document.querySelector('input[value="overworld-a"]'));
        await click(primary());
        assert.equal(document.querySelector('input[type="file"]')!.matches(":disabled"), mode !== "rejected");
        if (mode === "rejected") {
          assert.equal(primary().textContent, "선택한 월드 등록");
          await click(document.querySelector('input[value="overworld-b"]'));
          confirmMode = "success";
          await click(primary());
          assert.equal(requests.at(-1)!.body!.sourceId, "overworld-b");
        } else {
          assert.equal(primary().textContent, "등록 결과 다시 확인");
        }
      }
    });

    await t.test("an expired inspection starts a fresh upload and still requires explicit selection", async () => {
      sessionStorage.clear(); requests = []; done = []; inspectExpired = true; confirmMode = "success";
      const expiredId = "22222222-2222-4222-8222-222222222222";
      sessionStorage.setItem(`world-upload-id:${zip.name}|${zip.size}|${zip.lastModified}`, expiredId);
      await start("expired");
      assert.equal(requests.length, 2);
      assert.match(requests[0].url, /\/api\/world\/import\/inspect\?/);
      const newId = new URL(requests[1].url, "http://localhost").searchParams.get("uploadId");
      assert.ok(newId);
      assert.notEqual(newId, expiredId);
      assert.equal(primary().textContent, "선택한 월드 등록");
      assert.equal(primary().disabled, true);
      assert.equal(document.querySelector<HTMLInputElement>('input[value="overworld-a"]')!.checked, false);
      assert.equal(done.length, 0);
      await click(document.querySelector('input[value="overworld-a"]'));
      await click(primary());
      assert.equal(requests.at(-1)!.body!.uploadId, newId);
      inspectExpired = false;
    });

    await t.test("resume honors the server's durable choice without choosing or registering automatically", async () => {
      sessionStorage.clear(); requests = []; done = [];
      const uploadId = "11111111-1111-4111-8111-111111111111";
      sessionStorage.setItem(`world-upload-id:${zip.name}|${zip.size}|${zip.lastModified}`, uploadId);
      lockedSelection = { sourceId: other.id, archiveSha256: sha, name: "이전 이름", icon: "grass" };
      await start("server-resume");
      assert.equal(requests.length, 1);
      assert.match(requests[0].url, /\/api\/world\/import\/inspect\?/);
      assert.equal(primary().textContent, "등록 결과 다시 확인");
      assert.equal(document.querySelector<HTMLInputElement>('input[value="overworld-b"]')!.checked, true);
      assert.equal(document.querySelector<HTMLInputElement>("#create-world-name")!.value, "이전 이름");
      assert.equal(document.querySelector('input[type="file"]')!.matches(":disabled"), true);
      await click(primary());
      assert.deepEqual(requests.at(-1)!.body, { ...lockedSelection, uploadId });
      assert.deepEqual(done, ["registered-world"]);
    });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
