import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as roles from '../../src/lib/roles.ts'

// 관리자·매니저는 2단계 인증을 켠 경우만 Discord 로 로그인한다. 이메일 로그인이 없는(Discord 로만 가입한) 계정을
// 2단계 인증 없이 운영진으로 올리면 다음 로그인부터 들어올 수 없다 — 최종 관리자의 역할 변경이 그걸 막는지 본다.
const source = await readFile(new URL('../../src/app/actions/admin.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

type Target = {
  id: string; creator_name: string; role: string; minecraft_uuid: string | null
  email: string | null; password: string | null; discord_id: string | null
  two_factor_enabled: boolean; two_factor_secret: string | null
}
const discordOnly: Target = {
  id: 'profile-steve', creator_name: 'steve', role: 'user', minecraft_uuid: null,
  email: null, password: null, discord_id: '123456789012345678',
  two_factor_enabled: false, two_factor_secret: null,
}

function load(target: Target) {
  const writes: Record<string, unknown>[] = []
  // select 를 지키는 조회 — 코드가 판정에 쓰는 칸을 select 에 빠뜨리면 테스트에서도 그 칸이 비게 한다.
  const project = (row: Target, select?: Record<string, boolean>) =>
    select ? Object.fromEntries(Object.entries(row).filter(([key]) => select[key])) : row
  const prisma = {
    profile: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) =>
        where.id === target.id ? project(target, select) : null,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        writes.push(structuredClone(data))
        return { ...target, ...data }
      },
    },
    auditLog: { create: async () => ({}) },
  }
  const exports: Record<string, (...args: unknown[]) => Promise<{ success?: boolean; error?: string }>> = {}
  runInNewContext(code, {
    exports, URL, Headers, Date,
    process: { env: { NODE_ENV: 'test' } },
    console: { error() {}, warn() {}, log() {} },
    require(specifier: string) {
      const found = ({
        '@/lib/prisma': { prisma },
        '@/lib/roles': roles,
        '@/lib/admin-auth': {
          requireSuperAdmin: async () => 'admin', requireStaff: async () => 'admin',
          currentAdminIdentity: async () => ({ name: 'admin' }), assertCanActOn: () => {},
        },
        '@/lib/minecraft': { setMinecraftLuckPermsGroup: async () => {} },
        'next/cache': { revalidatePath() {} },
        // 역할 변경이 쓰지 않는 의존성.
        'next/headers': {}, '@/lib/hash': {}, '@/lib/file-delete': {}, '@/lib/session': {}, '@/lib/economyConfig': {},
      } as Record<string, unknown>)[specifier]
      if (found === undefined) throw new Error(`Unexpected dependency: ${specifier}`)
      return found
    },
    fetch() { throw new Error('Network access is forbidden in this test') },
  })
  return { updateUserRoleAction: exports.updateUserRoleAction, writes }
}

describe('promoting to manager or admin', () => {
  test('is refused for a Discord-only account without 2FA (it could not sign in afterwards)', async () => {
    for (const role of ['manager', 'admin']) {
      const { updateUserRoleAction, writes } = load(discordOnly)
      const result = await updateUserRoleAction(discordOnly.id, role)
      assert.match(String(result.error), /2단계 인증/, role)
      assert.deepEqual(writes, [], role)
    }
  })

  test('works once that account has 2FA on, or for an account with an email login', async () => {
    const withTwoFactor = load({ ...discordOnly, two_factor_enabled: true, two_factor_secret: 'SECRET' })
    assert.equal((await withTwoFactor.updateUserRoleAction(discordOnly.id, 'manager')).success, true)

    const withEmail = load({ ...discordOnly, email: 'steve@example.invalid', password: 'hash' })
    assert.equal((await withEmail.updateUserRoleAction(discordOnly.id, 'manager')).success, true)
  })

  test('other roles are unaffected', async () => {
    const { updateUserRoleAction, writes } = load(discordOnly)
    assert.equal((await updateUserRoleAction(discordOnly.id, 'creator')).success, true)
    assert.deepEqual(writes.map((w) => w.role), ['creator'])
  })
})
