/**
 * 닉네임/UUID 신원 동기화에 필요한 열만 안전하게 추가한다.
 * 이름으로 UUID를 추정하지 않는다. 월드 양도는 기존 Profile.id 관계로만 대상 UUID를 백필한다.
 * 실행 전 운영 SQLite 온라인 백업 권장.
 *
 * 실행: node scripts/add-minecraft-identity-columns.mjs [--database path/to/database.db]
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'

/** @param {import('@libsql/client').Client} client */
export async function addMinecraftIdentityColumns(client) {
  const transaction = await client.transaction('write')
  try {
    const profileInfo = await transaction.execute('PRAGMA table_info("Profile")')
    const transferInfo = await transaction.execute('PRAGMA table_info("PendingTransfer")')
    const worldInfo = await transaction.execute('PRAGMA table_info("MinecraftWorld")')
    if (!profileInfo.rows.length || !transferInfo.rows.length || !worldInfo.rows.length) {
      throw new Error('Profile, PendingTransfer, or MinecraftWorld table not found; no changes made.')
    }

    const nickColumn = profileInfo.rows.find(row => row.name === 'minecraft_nick')
    const targetUuidColumn = transferInfo.rows.find(row => row.name === 'target_uuid')
    const worldTransferUuidColumn = worldInfo.rows.find(row => row.name === 'pending_transfer_uuid')
    if (nickColumn && String(nickColumn.type).toUpperCase() !== 'TEXT') {
      throw new Error('Profile.minecraft_nick has an unexpected type; no changes made.')
    }
    if (targetUuidColumn && String(targetUuidColumn.type).toUpperCase() !== 'TEXT') {
      throw new Error('PendingTransfer.target_uuid has an unexpected type; no changes made.')
    }
    if (worldTransferUuidColumn && String(worldTransferUuidColumn.type).toUpperCase() !== 'TEXT') {
      throw new Error('MinecraftWorld.pending_transfer_uuid has an unexpected type; no changes made.')
    }

    const added = []
    if (!nickColumn) {
      await transaction.execute('ALTER TABLE "Profile" ADD COLUMN "minecraft_nick" TEXT')
      added.push('Profile.minecraft_nick')
    }
    if (!targetUuidColumn) {
      await transaction.execute('ALTER TABLE "PendingTransfer" ADD COLUMN "target_uuid" TEXT')
      added.push('PendingTransfer.target_uuid')
    }
    if (!worldTransferUuidColumn) {
      await transaction.execute('ALTER TABLE "MinecraftWorld" ADD COLUMN "pending_transfer_uuid" TEXT')
      added.push('MinecraftWorld.pending_transfer_uuid')
    }
    // 이름 매칭이 아니라 기존 FK 성격의 Profile.id 관계를 사용하므로 닉 중복/재사용과 무관하다.
    await transaction.execute(`
      UPDATE "MinecraftWorld"
      SET "pending_transfer_uuid" = (
        SELECT "minecraft_uuid" FROM "Profile" WHERE "Profile"."id" = "MinecraftWorld"."pending_transfer_to"
      )
      WHERE "pending_transfer_to" IS NOT NULL AND "pending_transfer_uuid" IS NULL
    `)
    await transaction.execute(
      'CREATE INDEX IF NOT EXISTS "PendingTransfer_target_uuid_status_idx" ON "PendingTransfer"("target_uuid", "status")'
    )
    await transaction.execute(
      'CREATE INDEX IF NOT EXISTS "MinecraftWorld_pending_transfer_uuid_idx" ON "MinecraftWorld"("pending_transfer_uuid")'
    )
    await transaction.commit()
    return { added }
  } finally {
    transaction.close()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--database' || !args[1])) {
    throw new Error('Usage: node scripts/add-minecraft-identity-columns.mjs [--database path/to/database.db]')
  }
  const databasePath = path.resolve(args[1] || 'dev.db')
  if (!existsSync(databasePath)) throw new Error(`Database does not exist: ${databasePath}`)

  const client = createClient({ url: `file:${databasePath}`, timeout: 5000 })
  try {
    const result = await addMinecraftIdentityColumns(client)
    console.log(result.added.length
      ? `Added ${result.added.join(', ')}: ${databasePath}`
      : `Minecraft identity columns already exist; data preserved: ${databasePath}`)
  } finally {
    client.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Minecraft identity schema upgrade failed.')
    process.exitCode = 1
  })
}
