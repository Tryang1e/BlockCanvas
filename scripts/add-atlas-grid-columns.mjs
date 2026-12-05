/**
 * Atlas 열 수 필드만 추가한다. 기존 DB의 다른 스키마·값은 변경하지 않는다.
 * 적용 전에 SQLite 온라인 백업을 만들 것. prisma db push/migrate deploy는 필요하지 않다.
 * 실행: node scripts/add-atlas-grid-columns.mjs [--database path/to/database.db]
 * 기본 대상: 루트 dev.db (src/lib/prisma.ts와 동일). 재실행 시 기존 설정을 보존한다.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'

/** @param {import('@libsql/client').Client} client */
export async function addAtlasGridColumns(client) {
  const transaction = await client.transaction('write')
  try {
    const { rows } = await transaction.execute('PRAGMA table_info("Portfolio")')
    if (!rows.length) throw new Error('Portfolio table not found; no changes made.')

    const existing = rows.find(row => row.name === 'atlas_grid_columns')
    if (existing) {
      if (String(existing.type).toUpperCase() !== 'INTEGER') {
        throw new Error('atlas_grid_columns has an unexpected type; no changes made.')
      }
      await transaction.commit()
      return { added: false }
    }

    await transaction.execute('ALTER TABLE "Portfolio" ADD COLUMN "atlas_grid_columns" INTEGER NOT NULL DEFAULT 3')
    await transaction.commit()
    return { added: true }
  } finally {
    transaction.close()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--database' || !args[1])) {
    throw new Error('Usage: node scripts/add-atlas-grid-columns.mjs [--database path/to/database.db]')
  }
  const databasePath = path.resolve(args[1] || 'dev.db')
  if (!existsSync(databasePath)) throw new Error(`Database does not exist: ${databasePath}`)

  const client = createClient({ url: `file:${databasePath}`, timeout: 5000 })
  try {
    const result = await addAtlasGridColumns(client)
    console.log(result.added
      ? `Added Portfolio.atlas_grid_columns (default 3): ${databasePath}`
      : `Portfolio.atlas_grid_columns already exists; settings preserved: ${databasePath}`)
  } finally {
    client.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Atlas schema upgrade failed.')
    process.exitCode = 1
  })
}
