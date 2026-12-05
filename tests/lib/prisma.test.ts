import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import v8 from "node:v8";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { Worker } from "node:worker_threads";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import ts from "typescript";

// 진짜 src/lib/prisma.ts 를 진짜 PrismaClient·libsql 어댑터로 띄우되, DB 경로(process.cwd())만 임시 폴더로 바꾼다.
// 어댑터를 감싸 임시 DB 가 아닌 곳(라이브 dev.db 등)을 열려 하면 연결 전에 멈춘다.
// 공유 인메모리 DB 는 잠금 방식이 달라(SQLITE_LOCKED, 대기 없음) 임시 파일 DB 를 쓴다.

const PRISMA_MODULE = ts.transpileModule(readFileSync(new URL("../../src/lib/prisma.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const LIBSQL_CLIENT = createRequire(import.meta.url).resolve("@libsql/client");
// 다른 연결이 쓰기 잠금을 쥐는 시간 — 앱의 대기 한도(5초)보다 충분히 짧게.
const HOLD_MS = 500;

// libsql 은 트랜잭션에 넘긴 연결을 닫지 않아(GC 가 거둘 때 닫힘), Windows 에선 그 전엔 임시 폴더를 지울 수 없다.
v8.setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

type PrismaExports = { prisma?: PrismaClient };

// 앱 프로세스 하나(globalThis 하나). load() 할 때마다 prisma.ts 를 새로 평가한다 — 운영 빌드에 webpack 레이어별로
// 들어간 여러 벌, 개발 중 핫리로드 재평가와 같은 상황.
function appProcess(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "bc-prisma-"));
  const dbFile = path.join(dir, "dev.db");
  class TempOnlyPrismaLibSql extends PrismaLibSql {
    constructor(...args: ConstructorParameters<typeof PrismaLibSql>) {
      if (args[0].url !== "file:" + dbFile) throw new Error(`테스트는 임시 DB 만 연다 — 받은 주소: ${args[0].url}`);
      super(...args);
    }
  }
  const moduleRequire = (id: string) => {
    if (id === "@prisma/client") return { PrismaClient };
    if (id === "@prisma/adapter-libsql") return { PrismaLibSql: TempOnlyPrismaLibSql };
    if (id === "path") return path;
    if (id === "./processGuards") return { installProcessGuards() {} };
    throw new Error(`예상하지 못한 의존성: ${id}`);
  };
  const context = createContext({ process: { cwd: () => dir, env: { NODE_ENV: "production" } } });
  // CommonJS 처럼 모듈마다 함수 스코프 하나 — 같은 컨텍스트에서 여러 번 평가해도 최상위 선언이 부딪치지 않는다.
  const evaluate = runInContext(`(function (exports, require) {\n${PRISMA_MODULE}\n})`, context) as
    (exports: PrismaExports, require: (id: string) => unknown) => void;

  const clients = new Set<PrismaClient>();
  t.after(async () => {
    for (const client of clients) await client.$disconnect();
    clients.clear();
    // 정리는 최선만: 통과한 테스트는 GC 한 번이면 지워지고, 실패한 테스트는 남은 오류가 연결을 붙잡아 못 지울 수 있다.
    for (let attempt = 0; attempt <= 5; attempt++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch {
        gc();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    t.diagnostic(`임시 DB 폴더를 지우지 못함(연결이 아직 열림): ${dir}`);
  });

  return {
    dbFile,
    async load(): Promise<PrismaClient> {
      const exports: PrismaExports = {};
      evaluate(exports, moduleRequire);
      const prisma = exports.prisma!;
      clients.add(prisma);
      // prisma.ts 는 시작 PRAGMA 를 기다리지 않고 보낸다 — 그게 끝난 뒤(WAL·대기 시간 적용)부터 재야 옛 코드에도 공정하다.
      const deadline = Date.now() + 5000;
      for (;;) {
        const [{ journal_mode }] = await prisma.$queryRawUnsafe<{ journal_mode: string }[]>("PRAGMA journal_mode");
        const [{ timeout }] = await prisma.$queryRawUnsafe<{ timeout: number }[]>("PRAGMA busy_timeout");
        if (journal_mode === "wal" && Number(timeout) > 0) return prisma;
        if (Date.now() > deadline) assert.fail(`시작 설정이 끝나지 않음: journal_mode=${journal_mode}, busy_timeout=${timeout}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

const createTable = (prisma: PrismaClient) => prisma.$executeRawUnsafe("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)");
const rows = async (prisma: PrismaClient) =>
  (await prisma.$queryRawUnsafe<{ v: string }[]>("SELECT v FROM t ORDER BY id")).map((row) => row.v);

async function openAppPrisma(t: TestContext) {
  const app = appProcess(t);
  const prisma = await app.load();
  await createTable(prisma);
  return { prisma, dbFile: app.dbFile };
}

// 다른 스레드의 연결이 BEGIN IMMEDIATE 로 쓰기 잠금을 잡고 HOLD_MS 뒤 커밋한다.
// libsql 호출은 동기라, 잠금을 쥔 쪽이 같은 스레드면 앱이 기다리는 동안 풀 수 없다 — 그래서 워커.
const HOLDER = `
const { parentPort, workerData } = require("node:worker_threads");
const { createClient } = require(workerData.client);
(async () => {
  const db = createClient({ url: "file:" + workerData.file, timeout: 2000 });
  await db.execute("BEGIN IMMEDIATE");
  await db.execute("INSERT INTO t (v) VALUES ('holder')");
  parentPort.postMessage("locked");
  await new Promise((resolve) => setTimeout(resolve, workerData.holdMs));
  await db.execute("COMMIT");
  db.close();
})();
`;

async function holdWriteLock(dbFile: string) {
  const worker = new Worker(HOLDER, { eval: true, workerData: { client: LIBSQL_CLIENT, file: dbFile, holdMs: HOLD_MS } });
  const released = new Promise<void>((resolve, reject) => {
    worker.once("error", reject);
    worker.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`잠금 워커가 코드 ${code} 로 끝남`))));
  });
  await Promise.race([new Promise<void>((resolve) => worker.once("message", () => resolve())), released]);
  return { released };
}

test("대화형 트랜잭션 뒤에도, 다른 연결이 쓰기 잠금을 잠깐 쥐면 앱의 쓰기는 기다렸다가 그 뒤에 들어간다 — 바로 SQLITE_BUSY 로 실패하지 않는다", async (t) => {
  const { prisma, dbFile } = await openAppPrisma(t);
  await prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe("INSERT INTO t (v) VALUES ('tx')"); });

  const { released } = await holdWriteLock(dbFile);
  try {
    await prisma.$executeRawUnsafe("INSERT INTO t (v) VALUES ('app')");
  } finally {
    await released;
  }
  assert.deepEqual(await rows(prisma), ["tx", "holder", "app"]);
});

test("트랜잭션 뒤 다음 대화형 트랜잭션 안의 쓰기도 다른 연결의 잠금이 풀릴 때까지 기다린다", async (t) => {
  const { prisma, dbFile } = await openAppPrisma(t);
  await prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe("INSERT INTO t (v) VALUES ('tx')"); });

  const { released } = await holdWriteLock(dbFile);
  try {
    await prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe("INSERT INTO t (v) VALUES ('app')"); });
  } finally {
    await released;
  }
  assert.deepEqual(await rows(prisma), ["tx", "holder", "app"]);
});

test("운영 빌드처럼 한 프로세스에 prisma.ts 가 두 벌 떠도, 한쪽 대화형 트랜잭션이 I/O 를 기다리는 사이 다른 쪽 쓰기는 그 커밋 뒤에 들어간다 — 이벤트 루프째 멈췄다가 SQLITE_BUSY 로 실패하지 않는다", async (t) => {
  const app = appProcess(t);
  const first = await app.load();
  const second = await app.load();
  await createTable(first);

  let otherWrite: Promise<unknown> | undefined;
  await first.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("INSERT INTO t (v) VALUES ('tx1')");
    // 같은 때 들어온 다른 요청 — 다른 벌의 prisma 로 쓴다(이 트랜잭션은 이걸 기다리지 않는다).
    otherWrite = (async () => second.$executeRawUnsafe("INSERT INTO t (v) VALUES ('other')"))().then(() => null, (error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 50)); // 트랜잭션 안에서 DB 밖 I/O 를 기다림
    await tx.$executeRawUnsafe("INSERT INTO t (v) VALUES ('tx2')");
  });
  const otherError = await otherWrite;
  if (otherError) throw otherError;
  assert.deepEqual(await rows(first), ["tx1", "tx2", "other"]);
});
