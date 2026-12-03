import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../../src/lib/worldManage.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function harness(options: { ownerId?: string; usage?: number[]; quota?: number; resume?: boolean; count?: number; deleteFailure?: boolean; importFailure?: {status:number;pending?:boolean;retryable?:boolean} } = {}) {
  const calls: string[] = []
  const created: Array<Record<string, unknown>> = []
  const updated: Array<Record<string, unknown>> = []
  const imports: Array<{ folder: string; settings: Record<string, unknown> }> = []
  let quotaRead = 0
  const world = {
    id: 'source', owner_id: options.ownerId ?? 'owner', name: '원본', mv_world: 'w_source',
    status: 'active', size_bytes: 100n, border: 3000, generator: 'flat', icon: null,
    flags: JSON.stringify({ gamemode: 'survival', allowRedstone: true, borderCenterX: 10, borderCenterZ: 20 }),
    backup_path: null, backups: null,
  }
  const prisma = {
    minecraftWorld: {
      async findUnique({ where }: { where: { id: string } }) { return where.id === 'source' ? world : null },
      async findFirst() { return options.resume ? { ...world, id: 'duplicate', mv_world: 'w_duplicate', backup_path: 'snapshot.zip', status: 'provisioning' } : null },
      async count() { return options.count ?? (created.length ? 2 : 1) },
      async create({ data }: { data: Record<string, unknown> }) { created.push(data); return { id: 'duplicate' } },
      async update({ data }: { data: Record<string, unknown> }) { updated.push(data) },
      async delete() { calls.push('db-delete') },
    },
    creatorLog: { async create() {} },
  }
  const dependencies: Record<string, unknown> = {
    fs: { promises: { async unlink(path: string) { calls.push(`unlink:${path}`) } } },
    '@/lib/prisma': { prisma },
    '@/lib/roles': { canUseBuildDashboard: () => true },
    '@/lib/worldQuota': { getMaxWorlds: () => 7 },
    '@/lib/worldPerms': { parseTrusted: () => [] },
    '@/lib/worldLifecycle': { parseBackupList: () => [] },
    '@/lib/worldQuotaEnforcement': {
      async getQuotaUsage() { return { usedBytes: (options.usage ?? [100, 200])[quotaRead++] ?? 200, totalBytes: options.quota ?? 250 } },
      async evaluateQuota() {},
    },
    '@/lib/worldNaming': { computeWorldKey: () => 'abc', worldFolderFromKey: () => 'w_duplicate' },
    '@/lib/worldBorder': {
      validateWorldBorderCenter(x: unknown, z: unknown) {
        return typeof x === 'number' && typeof z === 'number' ? { ok: true, x, z } : { ok: false }
      },
    },
    '@/lib/minecraft': {
      async backupMinecraftWorld() { calls.push('backup'); return { success: true, backupPath: 'snapshot.zip' } },
      async importMinecraftWorld(folder: string, _zip: string, _border: number, _limit: string, settings: Record<string, unknown>) {
        calls.push('import'); imports.push({ folder, settings });
        if(options.importFailure)return {success:false,error:'서버 확인 중',...options.importFailure};
        return { success: true, status: 200, sizeBytes: 100, version: '26.2' }
      },
      async deleteMinecraftWorld() { calls.push('server-delete'); return { success: !options.deleteFailure } },
      async setMinecraftWorldSetting(_folder: string, key: string) { calls.push(`setting:${key}`); return { success: true } },
      async setMinecraftWorldBorderCenter() { calls.push('border-center'); return { success: true } },
      async setMinecraftWorldAccess() { calls.push('access'); return { success: true } },
    },
  }
  const exports: { duplicateWorldCore?: (profile: unknown, id: string, name: string) => Promise<{ success: boolean; worldId?: string; error?: string; retryable?: boolean; pending?: boolean }> } = {}
  runInNewContext(outputText, {
    exports,
    require(specifier: string) { return dependencies[specifier] ?? {} },
    console,
  })
  assert.equal(typeof exports.duplicateWorldCore, 'function')
  const profile = {
    id: 'owner', role: 'user', creator_name: 'owner', minecraft_username: 'owner', minecraft_uuid: 'uuid',
    world_quota_state: 'ok', discord_id: 'discord', discord_in_guild: true, email: 'a@b.c', password: 'hash',
  }
  return { duplicate: (name = '원본 복제') => exports.duplicateWorldCore!(profile, 'source', name), calls, created, updated, imports }
}

describe('월드 복제의 권한·용량·독립성', () => {
  test('다른 사람 월드는 스냅샷도 만들지 않는다', async () => {
    const h = harness({ ownerId: 'someone-else' })
    assert.equal((await h.duplicate()).success, false)
    assert.deepEqual(h.calls, [])
    assert.equal(h.created.length, 0)
  })

  test('복제 전 용량이 부족하면 서버 작업을 시작하지 않는다', async () => {
    const h = harness({ usage: [200], quota: 250 })
    assert.equal((await h.duplicate()).success, false)
    assert.deepEqual(h.calls, [])
    assert.equal(h.created.length, 0)
  })

  test('복제본은 별도 월드가 되고 공유 권한은 승계하지 않는다', async () => {
    const h = harness()
    const result = await h.duplicate()
    assert.equal(result.success, true)
    assert.equal(result.worldId, 'duplicate')
    assert.equal(h.created[0].source, 'duplicate')
    assert.equal(h.created[0].trusted_players, undefined)
    assert.equal(h.created[0].explore_shared, undefined)
    assert.equal(h.updated[0].status, 'active')
    assert.equal(h.imports[0].folder, 'w_duplicate')
    assert.equal(h.imports[0].settings.gamemode, 'survival')
    assert.equal(h.imports[0].settings.centerX, 10)
    assert.equal(h.imports[0].settings.centerZ, 20)
    assert.equal(h.calls.includes('setting:gamemode'), false)
    assert.equal(h.calls.includes('border-center'), false)
    assert.deepEqual(h.calls.filter((item) => ['backup', 'import', 'access', 'unlink:snapshot.zip'].includes(item)),
      ['backup', 'import', 'access', 'unlink:snapshot.zip'])
  })

  test('압축 해제 후 용량이 초과하면 새 월드를 롤백한다', async () => {
    const h = harness({ usage: [100, 300], quota: 250 })
    assert.equal((await h.duplicate()).success, false)
    assert.deepEqual(h.calls.filter((item) => item === 'server-delete' || item === 'db-delete'), ['server-delete', 'db-delete'])
    assert.ok(h.calls.includes('unlink:snapshot.zip'))
  })

  test('복제 import 응답 유실은 예약·스냅샷을 보존하고 진행 중 폴더를 삭제하지 않는다',async()=>{
    const h=harness({importFailure:{status:503,pending:true,retryable:true}})
    assert.equal((await h.duplicate()).success,false)
    assert.equal(h.created[0].backup_path,'snapshot.zip')
    assert.equal(h.calls.includes('server-delete'),false)
    assert.equal(h.calls.includes('db-delete'),false)
    assert.equal(h.calls.includes('unlink:snapshot.zip'),false)
  })

  test('복제의 확정 입력 실패는 예약만 취소하고 서버 폴더를 삭제하지 않는다',async()=>{
    const h=harness({importFailure:{status:422}})
    assert.equal((await h.duplicate()).success,false)
    assert.equal(h.calls.includes('server-delete'),false)
    assert.equal(h.calls.includes('db-delete'),true)
    assert.equal(h.calls.includes('unlink:snapshot.zip'),true)
  })

  test('진행 중 복제는 슬롯 제한이 바뀌어도 기존 예약으로 재개하고 입력을 보호한다',async()=>{
    const h=harness({resume:true,count:8,importFailure:{status:409,pending:true,retryable:true}})
    const result=await h.duplicate()
    assert.equal(result.pending,true)
    assert.deepEqual(h.calls,['import'])
    assert.equal(h.created.length,0)
  })

  test('쿼터 초과 복제의 서버 정리가 미확정이면 예약과 ZIP을 보존한다',async()=>{
    const h=harness({usage:[100,300],quota:250,deleteFailure:true})
    const result=await h.duplicate()
    assert.equal(result.retryable,true)
    assert.equal(result.pending,true)
    assert.equal(h.calls.includes('server-delete'),true)
    assert.equal(h.calls.includes('db-delete'),false)
    assert.equal(h.calls.includes('unlink:snapshot.zip'),false)
  })
})
