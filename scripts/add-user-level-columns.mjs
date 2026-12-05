/**
 * 클라우드 레벨(구매형 Lv.1~4)에 필요한 Profile 열 2개를 안전하게 추가하고 접속 합계를 백필한다.
 *   - user_level            INTEGER NOT NULL DEFAULT 1 (Prisma Int @default(1))
 *   - playtime_minutes_total INTEGER NOT NULL DEFAULT 0 (Prisma Int @default(0))
 * 백필: playtime_minutes_total 이 보상 워터마크(playtime_minutes_paid)보다 작으면 그 값으로 올린다(더 큰 값은 덮어쓰지 않음 → 재실행 안전).
 *
 * 실행 전 운영 SQLite 온라인 백업 권장 (scripts/backup-db.mjs).
 * 주의: playtime_minutes_paid 는 실제 접속분보다 최대 한 보상 간격(60분) 적다 — 보상 단위로만 올라가는 워터마크이기 때문(스펙 §4.2).
 *
 * 실행: node scripts/add-user-level-columns.mjs [--database path/to/database.db]
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'

/** @param {import('@libsql/client').Client} client */
export async function addUserLevelColumns(client) {
  const transaction = await client.transaction('write')
  try {
    const profileInfo = await transaction.execute('PRAGMA table_info("Profile")')
    if (!profileInfo.rows.length) {
      throw new Error('Profile table not found; no changes made.')
    }

    const levelColumn = profileInfo.rows.find(row => row.name === 'user_level')
    const totalColumn = profileInfo.rows.find(row => row.name === 'playtime_minutes_total')
    if (levelColumn && String(levelColumn.type).toUpperCase() !== 'INTEGER') {
      throw new Error('Profile.user_level has an unexpected type; no changes made.')
    }
    if (totalColumn && String(totalColumn.type).toUpperCase() !== 'INTEGER') {
      throw new Error('Profile.playtime_minutes_total has an unexpected type; no changes made.')
    }

    const added = []
    if (!levelColumn) {
      await transaction.execute('ALTER TABLE "Profile" ADD COLUMN "user_level" INTEGER NOT NULL DEFAULT 1')
      added.push('Profile.user_level')
    }
    if (!totalColumn) {
      await transaction.execute('ALTER TABLE "Profile" ADD COLUMN "playtime_minutes_total" INTEGER NOT NULL DEFAULT 0')
      added.push('Profile.playtime_minutes_total')
    }
    const backfill = await transaction.execute(
      'UPDATE "Profile" SET "playtime_minutes_total" = "playtime_minutes_paid" WHERE "playtime_minutes_total" < "playtime_minutes_paid"'
    )
    await transaction.commit()
    return { added, backfilled: backfill.rowsAffected }
  } finally {
    transaction.close()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--database' || !args[1])) {
    throw new Error('Usage: node scripts/add-user-level-columns.mjs [--database path/to/database.db]')
  }
  const databasePath = path.resolve(args[1] || 'dev.db')
  if (!existsSync(databasePath)) throw new Error(`Database does not exist: ${databasePath}`)

  const client = createClient({ url: `file:${databasePath}`, timeout: 5000 })
  try {
    const result = await addUserLevelColumns(client)
    console.log(result.added.length
      ? `Added ${result.added.join(', ')}; backfilled ${result.backfilled}: ${databasePath}`
      : `User level columns already exist; backfilled ${result.backfilled}: ${databasePath}`)
  } finally {
    client.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'User level schema upgrade failed.')
    process.exitCode = 1
  })
}
