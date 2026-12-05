'use server'

import { cookies, headers } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { signSession, verifySession } from '@/lib/session'
import { sessionProfile } from '@/lib/server-auth'
import { rateLimit } from '@/lib/rate-limit'
import { isIdentityBlockedStrict } from '@/lib/blocklist'
import { generateUniqueHandle } from '@/lib/handle'
import { PRIVACY_POLICY_VERSION } from '@/lib/privacy-policy'
import { evaluateBuildAccess } from '@/lib/roleSync'
import { getActionOrigin, authHubUrlFor } from '@/lib/actionOrigin'
import { DISCORD_SIGNUP_COOKIE, decodePendingDiscordSignup } from '@/lib/discordSignup'

const ALREADY_SIGNED_UP = '이미 가입된 Discord 계정이에요. Discord로 로그인해 주세요.'

/**
 * Discord 가입 마무리 — 콜백이 남긴 가입 대기 쿠키(15분, 서명)의 Discord 신원으로 계정을 만든다.
 *  - 이메일 가입과 같은 조건: 가입 중단 스위치, IP 레이트리밋(유효한 가입 대기 신원이 있을 때만 셈), 닉네임 2~20자,
 *    만 14세 확인, 처리방침 동의(서버에서 강제). 신원이 만료·위조면 restart 로 Discord 재시작을 안내한다.
 *  - 이메일·비밀번호 없는 계정(role user). 이메일 인증은 생략한다 — 서버 참여 + 마인크래프트 연동이면 3종이 끝난다
 *    (roles.hasFullVerification, 사장님 결정 2026-12-05). 이메일 로그인은 나중에 선택으로 추가할 수 있다.
 *  - 같은 Discord 로 두 계정이 생기지 않게 확인과 생성을 한 트랜잭션에서 한다(libsql 어댑터가 트랜잭션을 직렬화).
 */
export async function completeDiscordSignup(
  formData: FormData
): Promise<{ error: string; restart?: true } | { success: true; redirectUrl: string }> {
  if (process.env.ENABLE_SIGNUP === 'false') {
    return { error: '현재 회원가입을 받고 있지 않습니다.' }
  }

  // 가입 대기 신원(서명 쿠키)부터 — 만료·위조면 아무것도 못 하니 아래 IP 한도도 깎지 않고, 폼이 Discord 재시작 링크를 띄운다.
  const cookieStore = await cookies()
  const pending = decodePendingDiscordSignup(verifySession(cookieStore.get(DISCORD_SIGNUP_COOKIE)?.value))
  if (!pending) {
    return { error: '가입 정보가 만료됐어요. Discord로 다시 시작해 주세요.', restart: true }
  }

  // 무차별 가입 방어: IP당 15분 내 5회 제한(이메일 가입과 같은 한도)
  const h = await headers()
  const ip = (h.get('cf-connecting-ip') || (h.get('x-forwarded-for') || '').split(',')[0] || '').trim()
  if (!rateLimit('dcsignup:' + ip, 5, 15 * 60 * 1000)) {
    return { error: '가입 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' }
  }
  // 허브는 로그인 상태에서 이 폼을 보여주지 않는다 — 다른 계정에 로그인한 채로 새 계정을 만드는 경우를 막는다.
  if (await sessionProfile()) {
    return { error: '이미 로그인되어 있어요. 로그아웃한 뒤 다시 시도해 주세요.' }
  }

  const nickname = ((formData.get('nickname') as string) || '').trim()
  if (!nickname || nickname.length < 2 || nickname.length > 20) {
    return { error: '닉네임을 2자 이상 20자 이하로 입력해 주세요.' }
  }
  if (!formData.get('age_consent')) {
    return { error: '만 14세 이상만 가입할 수 있습니다. 연령 확인에 동의해 주세요.' }
  }
  if (!formData.get('privacy_consent')) {
    return { error: '개인정보 처리방침에 동의해 주세요.' }
  }

  // 접근 차단 목록(제재 회피 부계정 방지) — 조회 장애는 가입을 완료하지 않는다(fail-closed).
  try {
    if (await isIdentityBlockedStrict('discord_id', pending.id)) {
      return { error: '이 Discord 계정은 이용이 제한되어 사용할 수 없습니다.' }
    }
  } catch {
    return { error: '일시적인 오류로 가입을 마치지 못했어요. 잠시 후 다시 시도해 주세요.' }
  }

  // 핸들은 트랜잭션 밖에서 고른다 — 어댑터 잠금 때문에 트랜잭션 안에서 전역 prisma 를 부르면 멈춘다.
  // 그 사이 같은 핸들이 생기면 creator_name @unique 가 막고 아래 catch 로 빠진다.
  const handle = await generateUniqueHandle(nickname, pending.username)
  const now = new Date()

  let created: { id: string; creator_name: string; token_version: number } | null
  try {
    created = await prisma.$transaction(async (tx) => {
      const owner = await tx.profile.findFirst({ where: { discord_id: pending.id }, select: { id: true } })
      if (owner) return null
      return tx.profile.create({
        data: {
          role: 'user',
          creator_name: handle,
          display_name: nickname,
          discord_id: pending.id,
          discord_username: pending.username,
          discord_in_guild: pending.inGuild,
          privacy_consented: true,
          privacy_consented_at: now,
          privacy_consent_version: PRIVACY_POLICY_VERSION,
          // 만 14세 이상 확인 — 연령 게이트 증빙(이메일 가입과 같은 필드)
          age_confirmed: true,
          age_confirmed_at: now,
        },
        select: { id: true, creator_name: true, token_version: true },
      })
    })
  } catch (error: unknown) {
    console.error('Discord signup failed:', error instanceof Error ? error.message : String(error))
    return { error: '가입을 마치지 못했어요. 잠시 후 다시 시도해 주세요.' }
  }
  if (!created) {
    cookieStore.delete({ name: DISCORD_SIGNUP_COOKIE, path: '/' })
    return { error: ALREADY_SIGNED_UP }
  }

  const origin = await getActionOrigin()
  const isDev = process.env.NODE_ENV !== 'production'
  cookieStore.delete({ name: DISCORD_SIGNUP_COOKIE, path: '/' })
  cookieStore.set('session', signSession(created.creator_name, created.token_version), {
    httpOnly: true,
    secure: isDev ? false : origin.protocol === 'https',
    sameSite: 'lax',
    path: '/',
    domain: origin.cookieDomain,
    maxAge: 60 * 60 * 24 * 30, // 30일
  })

  try {
    await prisma.creatorLog.create({
      data: { creator_name: created.creator_name, action: 'SIGNUP', details: 'Discord 회원가입 (user)' },
    })
  } catch {
    /* 로그 실패는 가입을 막지 않음 */
  }
  // 3종 인증 재평가 — 새 계정은 아직 마인크래프트가 없어 그대로지만, 판정은 한 곳(evaluateBuildAccess)에서 하게 둔다.
  await evaluateBuildAccess(created.id).catch(() => {})

  return { success: true, redirectUrl: authHubUrlFor(origin, 'connected=signup') }
}

/** 가입 마무리 취소 — 가입 대기 쿠키만 지운다(계정은 아직 없다). */
export async function cancelDiscordSignup(): Promise<{ success: true }> {
  const cookieStore = await cookies()
  cookieStore.delete({ name: DISCORD_SIGNUP_COOKIE, path: '/' })
  return { success: true }
}
