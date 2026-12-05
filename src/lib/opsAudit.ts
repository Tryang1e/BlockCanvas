import { prisma } from "@/lib/prisma";

// 운영 감사 기록 헬퍼(best-effort — 절대 throw 하지 않는다). 로그인 시도·스윕 실행 대장.

/** 로그인 시도 1건 기록(성공/실패). 비밀번호 등 민감값은 저장하지 않는다. 90일 후 파기(dataRetention 스윕 대상). */
export async function recordLoginAttempt(
  email: string | null | undefined,
  ip: string | null | undefined,
  success: boolean,
  reason?: string,
): Promise<void> {
  try {
    await prisma.loginAttempt.create({
      data: {
        email: (email || "").slice(0, 200) || null,
        ip: (ip || "").slice(0, 64) || null,
        success,
        reason: reason ? reason.slice(0, 60) : null,
      },
    });
  } catch { /* 기록 실패 무시 */ }
}

/** 보존·파기/스윕 잡 실행 결과 1행 기록(개인정보보호법 제21조 파기 사실의 관리). */
export async function recordSweepRun(input: {
  job: string;
  ok: boolean;
  summary?: string | null;
  startedAt: Date;
}): Promise<void> {
  try {
    await prisma.sweepRun.create({
      data: {
        job: input.job.slice(0, 60),
        ok: input.ok,
        summary: input.summary ? input.summary.slice(0, 1000) : null,
        started_at: input.startedAt,
      },
    });
  } catch { /* 기록 실패 무시 */ }
}
