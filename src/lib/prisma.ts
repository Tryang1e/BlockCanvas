import { PrismaClient } from '@prisma/client'
import { PrismaLibSql } from '@prisma/adapter-libsql'
import path from 'path'
import { installProcessGuards } from './processGuards'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

function createPrismaClient(): PrismaClient {
  // timeout = SQLite busy_timeout(ms). 쓰기 경합 시 즉시 SQLITE_BUSY 로 실패하지 않고 최대 5s 대기 → 일시적 경합 흡수.
  // PRAGMA 가 아니라 이 옵션이어야 한다: libsql 은 대화형 트랜잭션($transaction(async tx => …))마다 쓰던 연결을
  // 트랜잭션에 넘기고 다음 쿼리용 연결을 새로 여는데, PRAGMA 는 그때 열려 있던 연결 하나에만 걸려 첫 트랜잭션 뒤엔
  // 0(대기 없음)으로 돌아간다. 이 옵션은 libsql 이 여는 모든 연결(트랜잭션 연결 포함)에 걸린다.
  // libsql 호출은 동기라, 기다리는 동안은 이 프로세스의 이벤트 루프도 멈춘다(최대 5s).
  const adapter = new PrismaLibSql({
    url: 'file:' + path.join(process.cwd(), 'dev.db'),
    timeout: 5000,
  })
  const client = new PrismaClient({
    adapter,
    // 운영 환경에서는 쿼리(매개변수 값 포함)를 로그에 남기지 않는다. 개발에서만 상세 로깅.
    log: process.env.NODE_ENV === 'production' ? ['error'] : ['query', 'error', 'warn'],
  })
  // WAL: 동시 읽기 향상 + 쓰기 원자성(크래시 시 절반쓰기 방지). DB 파일에 영속되는 설정이라 클라이언트를 만들 때 한 번이면 된다.
  // libsql 어댑터가 raw PRAGMA 를 지원하지 않으면 조용히 무시된다(무해).
  void (async () => {
    try { await client.$queryRawUnsafe('PRAGMA journal_mode = WAL') } catch { /* 미지원/무시 */ }
  })()
  return client
}

// 프로세스당 PrismaClient 하나 — 운영에서도 globalThis 에 두고 다시 쓴다. 운영 빌드에도 이 모듈이 webpack 레이어별로
// 여러 벌(2026-12-05 빌드 기준 4벌) 들어가 벌마다 평가되고, 개발 중엔 핫리로드로 다시 평가되기 때문.
// 클라이언트가 여럿이면 어댑터 잠금도 여럿이라, 한쪽 대화형 트랜잭션이 쥔 SQLite 쓰기 잠금을 다른 쪽 쓰기가
// busy_timeout 동안 동기로(이벤트 루프째) 기다리다 실패한다. 하나면 그 쓰기는 어댑터 잠금에서 비동기로 기다린다.
export const prisma = (globalForPrisma.prisma ??= createPrismaClient())

// 프로세스 크래시 관측 핸들러 등록(Node 런타임·1회). 크래시 의미는 유지하고 로그/경보만 추가.
installProcessGuards()
