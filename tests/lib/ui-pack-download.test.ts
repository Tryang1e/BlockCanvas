import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, type Stats } from "node:fs";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { isLiteOrAbove } from "../../src/lib/roles.ts";
import { uiPackFileName } from "../../src/lib/uiPack.ts";

const compile = (file: string) => ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const routeSource = compile("src/app/api/ui-pack/[file]/route.ts");
const throttleSource = compile("src/lib/uploadThrottle.ts");
const policy = {} as { qosWeight: (role?: string | null) => number };
runInNewContext(compile("src/lib/qosPolicy.ts"), { exports: policy, require(id: string) {
  if (id === "@/lib/roles") return { isLiteOrAbove };
  throw new Error(`Unexpected QoS dependency ${id}`);
} });

const sha1 = (bytes: Buffer) => createHash("sha1").update(bytes).digest("hex");
const nameOf = (bytes: Buffer) => `${sha1(bytes)}.zip`;
const context = (file: string) => ({ params: Promise.resolve({ file }) });

async function fixture(files: Record<string, Buffer>, options: {
  blocked?: boolean;
  failOpen?: boolean;
  reportedSize?: number;
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "blockcanvas-ui-pack-"));
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(directory, name), bytes);
  const state = { sessions: [] as { weight: number; key: string }[], grants: [] as number[], ended: false,
    source: null as Readable | null, opens: 0, stats: 0, hashed: 0, warnings: [] as string[], wakes: [] as (() => void)[] };
  const throttleExports = {} as { throttledReadable: (source: Readable, session: unknown, signal?: AbortSignal) => Readable };
  runInNewContext(throttleSource, { exports: throttleExports, console, process: { env: {} }, setTimeout, clearTimeout,
    require(id: string) {
      if (id === "stream") return { Readable };
      if (id === "@/lib/qosPolicy") return { QOS_TOTAL_DEFAULT_MBPS: 4 };
      throw new Error(`Unexpected throttle dependency ${id}`);
    },
  });
  const routeExports = {} as { GET(request: Request, context: { params: Promise<{ file: string }> }): Promise<Response> };
  runInNewContext(routeSource, { exports: routeExports, process: { env: { UI_PACK_DIR: directory } }, Map,
    console: { ...console, warn: (...args: unknown[]) => { state.warnings.push(args.join(" ")); } },
    require(id: string) {
      if (id === "next/server") return { NextResponse: Response };
      if (id === "path") return path;
      if (id === "stream") return { Readable };
      if (id === "crypto") return { createHash };
      if (id === "@/lib/mcServerDir") return { MC_SERVER_DIR: path.join(directory, "unused-default") };
      if (id === "@/lib/transferIdentity") return { guestTransferKey: () => "guest:shared" };
      if (id === "@/lib/qosPolicy") return policy;
      if (id === "@/lib/uiPack") return { uiPackFileName };
      if (id === "fs") return {
        promises: {
          async stat(target: string) {
            state.stats++;
            const info = await stat(target);
            if (options.reportedSize === undefined) return info;
            return Object.assign(Object.create(Object.getPrototypeOf(info)), info, { size: options.reportedSize }) as Stats;
          },
          async readFile(target: string) { state.hashed++; return readFile(target); },
        },
        createReadStream(target: string, settings: { highWaterMark: number }) {
          state.opens++;
          if (options.failOpen) throw new Error("private path cannot be opened");
          state.source = createReadStream(target, settings);
          return state.source;
        },
      };
      if (id === "@/lib/uploadThrottle") return {
        throttledReadable: throttleExports.throttledReadable,
        openDownloadSession(weight: number, key: string) {
          state.sessions.push({ weight, key });
          return { gate: async (length: number) => {
            state.grants.push(length);
            if (options.blocked) await new Promise<void>(resolve => state.wakes.push(resolve));
          }, end: () => { state.ended = true; state.wakes.splice(0).forEach(wake => wake()); } };
        },
      };
      throw new Error(`Unexpected UI pack dependency ${id}`);
    },
  });
  return { directory, state,
    get: (file: string, init?: RequestInit) => routeExports.GET(new Request(`https://example.invalid/api/ui-pack/${encodeURIComponent(file)}`, init), context(file)),
    async close() {
      state.source?.destroy(); state.wakes.splice(0).forEach(wake => wake());
      await new Promise(resolve => setImmediate(resolve));
      await rm(directory, { recursive: true, force: true });
    } };
}

test("UI pack file names are exactly a lowercase SHA-1 plus .zip", () => {
  const good = `${"0123456789abcdef".repeat(2)}01234567.zip`;
  assert.equal(uiPackFileName(good), good);
  for (const bad of [good.toUpperCase(), good.slice(1), `a${good}`, good.replace(".zip", ""), good.replace(".zip", ".ZIP"),
    `${good}/`, `../${good}`, `..\\${good}`, good.replace("0", "g"), `${good}\n`, "", "generated.zip", undefined, null, 5, [good]]) {
    assert.equal(uiPackFileName(bad), null, String(bad));
  }
});

test("a published UI pack is served byte-for-byte, cacheable forever, from the shared guest budget", async () => {
  const bytes = Buffer.alloc(1024 * 1024 + 123, 37), name = nameOf(bytes), f = await fixture({ [name]: bytes });
  try {
    for (let round = 0; round < 2; round++) {
      const response = await f.get(name, { headers: { Cookie: "role=admin", "x-role": "admin" } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Content-Type"), "application/zip");
      assert.equal(response.headers.get("Content-Length"), String(bytes.length));
      assert.equal(response.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
      assert.equal(response.headers.get("X-Accel-Buffering"), "no");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    }
    assert.deepEqual(f.state.sessions, [{ weight: 1, key: "guest:shared" }, { weight: 1, key: "guest:shared" }]);
    assert.ok(f.state.grants.every(length => length <= 65536));
    assert.equal(f.state.grants.reduce((sum, length) => sum + length, 0), bytes.length * 2);
    assert.equal(f.state.ended, true);
    assert.equal(f.state.hashed, 1, "an unchanged file is verified once, not on every download");
  } finally { await f.close(); }
});

test("anything that is not a pack name is refused before the file system is touched", async () => {
  const bytes = Buffer.from("pack"), name = nameOf(bytes), f = await fixture({ [name]: bytes, "generated.zip": bytes });
  try {
    for (const file of ["generated.zip", name.toUpperCase(), `../${name}`, `..\\${name}`, name.slice(0, -4), `${name}.bak`, "."]) {
      const response = await f.get(file);
      assert.equal(response.status, 404, file);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
    assert.equal(f.state.stats, 0); assert.equal(f.state.opens, 0); assert.equal(f.state.sessions.length, 0);
  } finally { await f.close(); }
});

test("a pack that has not been published yet is an uncached 404 without a transfer", async () => {
  const bytes = Buffer.from("pack"), f = await fixture({});
  try {
    const response = await f.get(nameOf(bytes));
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("CDN-Cache-Control"), "no-store");
    const body = await response.text();
    assert.equal(body.includes("blockcanvas-ui-pack-"), false, "the storage path stays private");
    assert.equal(f.state.sessions.length, 0); assert.equal(f.state.opens, 0);
  } finally { await f.close(); }
});

test("a file whose content is not what its name promises is never served", async () => {
  const real = Buffer.from("the real pack"), name = nameOf(real);
  const f = await fixture({ [name]: Buffer.from("something else entirely") });
  try {
    const response = await f.get(name);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(f.state.sessions.length, 0); assert.equal(f.state.opens, 0);
    assert.equal(f.state.warnings.length, 1);
    assert.ok(f.state.warnings[0].includes(name));
  } finally { await f.close(); }
});

test("a verified pack is checked again when the file on disk changes", async () => {
  const bytes = Buffer.from("pack contents"), name = nameOf(bytes), f = await fixture({ [name]: bytes });
  try {
    assert.equal((await f.get(name)).status, 200);
    const target = path.join(f.directory, name);
    await writeFile(target, Buffer.from("PACK CONTENTS"));
    await utimes(target, new Date(), new Date(Date.now() + 60_000));
    const response = await f.get(name);
    assert.equal(response.status, 404);
    assert.equal(f.state.hashed, 2);
  } finally { await f.close(); }
});

test("empty and implausibly large files are refused without being read", async () => {
  const bytes = Buffer.from("pack");
  for (const reportedSize of [0, 32 * 1024 * 1024 + 1]) {
    const f = await fixture({ [nameOf(bytes)]: bytes }, { reportedSize });
    try {
      const response = await f.get(nameOf(bytes));
      assert.equal(response.status, 404, String(reportedSize));
      assert.equal(f.state.hashed, 0); assert.equal(f.state.opens, 0); assert.equal(f.state.sessions.length, 0);
    } finally { await f.close(); }
  }
});

test("a request cancelled before the transfer starts opens neither a stream nor a budget registration", async () => {
  const bytes = Buffer.from("pack"), f = await fixture({ [nameOf(bytes)]: bytes }), abort = new AbortController(); abort.abort();
  try {
    const response = await f.get(nameOf(bytes), { signal: abort.signal });
    assert.equal(response.status, 499);
    assert.equal(f.state.sessions.length, 0); assert.equal(f.state.opens, 0);
  } finally { await f.close(); }
});

test("a stream that cannot be opened returns its budget registration and leaks no path", async () => {
  const bytes = Buffer.from("pack"), f = await fixture({ [nameOf(bytes)]: bytes }, { failOpen: true });
  try {
    const response = await f.get(nameOf(bytes));
    assert.equal(response.status, 404); assert.equal(f.state.ended, true);
    assert.equal((await response.text()).includes("private path"), false);
  } finally { await f.close(); }
});

test("cancelling or disconnecting mid-download closes the file and the shared session", async () => {
  for (const mode of ["cancel-unread", "abort", "cancel-reading"]) {
    const bytes = Buffer.alloc(1024 * 1024, 5), abort = new AbortController();
    const f = await fixture({ [nameOf(bytes)]: bytes }, { blocked: true });
    try {
      const response = await f.get(nameOf(bytes), { signal: abort.signal });
      if (mode === "cancel-unread") await response.body!.cancel();
      else {
        const reader = response.body!.getReader();
        const pending = reader.read().then(() => true, () => true);
        for (let i = 0; i < 100 && f.state.grants.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 2));
        assert.equal(f.state.grants.length, 1, mode);
        if (mode === "abort") abort.abort(); else await reader.cancel();
        assert.equal(await pending, true);
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.state.ended, true, mode); assert.equal(f.state.source?.destroyed, true, mode);
    } finally { await f.close(); }
  }
});
