import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '@libsql/client'

const { isAtlasGridColumns, normalizeAtlasGridColumns } = await import('../../src/lib/atlasSettings.ts')
const { addAtlasGridColumns } = await import('../../scripts/add-atlas-grid-columns.mjs')

async function openTestDatabase() {
  // libsql uses a new connection after a transaction, so share this ephemeral database.
  const client = createClient({ url: 'file::memory:?cache=shared' })
  return {
    client,
    async close() {
      await client.execute('DROP TABLE IF EXISTS Portfolio')
      client.close()
    },
  }
}

describe('Atlas owner column settings', { concurrency: 1 }, () => {
  test('accepts only supported numeric column counts and falls back safely when reading', () => {
    for (const columns of [2, 3, 4]) {
      assert.equal(isAtlasGridColumns(columns), true)
      assert.equal(normalizeAtlasGridColumns(columns), columns)
    }
    for (const columns of [undefined, null, 0, 1, 5, -3, 2.5, '3', true, {}, NaN, Infinity]) {
      assert.equal(isAtlasGridColumns(columns), false)
      assert.equal(normalizeAtlasGridColumns(columns), 3)
    }
  })

  test('adds only the new defaulted column and preserves existing portfolio data', async () => {
    const database = await openTestDatabase()
    const { client } = database
    try {
      await client.execute('CREATE TABLE "Portfolio" ("creator_id" TEXT PRIMARY KEY, "template" TEXT, "headline" TEXT)')
      await client.execute("INSERT INTO Portfolio VALUES ('owner', 'classic', 'My existing profile')")
      assert.deepEqual(await addAtlasGridColumns(client), { added: true })
      const result = await client.execute('SELECT * FROM Portfolio')
      assert.deepEqual({ ...result.rows[0] }, {
        creator_id: 'owner', template: 'classic', headline: 'My existing profile', atlas_grid_columns: 3,
      })
      await client.execute("INSERT INTO Portfolio (creator_id) VALUES ('new-owner')")
      const created = await client.execute("SELECT atlas_grid_columns FROM Portfolio WHERE creator_id = 'new-owner'")
      assert.equal(created.rows[0].atlas_grid_columns, 3)
    } finally {
      await database.close()
    }
  })

  test('repeated upgrade preserves a saved choice that a fresh visitor can read', async () => {
    const database = await openTestDatabase()
    const { client } = database
    try {
      await client.execute('CREATE TABLE "Portfolio" ("creator_id" TEXT PRIMARY KEY)')
      await addAtlasGridColumns(client)
      await client.execute("INSERT INTO Portfolio VALUES ('owner', 4)")
      assert.deepEqual(await addAtlasGridColumns(client), { added: false })
      const visitor = createClient({ url: 'file::memory:?cache=shared' })
      try {
        const result = await visitor.execute("SELECT atlas_grid_columns FROM Portfolio WHERE creator_id = 'owner'")
        assert.equal(result.rows[0].atlas_grid_columns, 4)
      } finally {
        visitor.close()
      }
    } finally {
      await database.close()
    }
  })

  test('refuses unrelated databases and unexpected existing column types', async () => {
    const database = await openTestDatabase()
    const { client } = database
    try {
      await assert.rejects(addAtlasGridColumns(client), /Portfolio table not found/)
      await client.execute('CREATE TABLE "Portfolio" ("atlas_grid_columns" TEXT)')
      await client.execute("INSERT INTO Portfolio VALUES ('keep')")
      await assert.rejects(addAtlasGridColumns(client), /unexpected type/)
      const result = await client.execute('SELECT * FROM Portfolio')
      assert.equal(result.rows[0].atlas_grid_columns, 'keep')
    } finally {
      await database.close()
    }
  })
})
