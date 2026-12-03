import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const settings = await import('../../src/lib/atlasSettings.ts')
const source = await readFile(new URL('../../src/app/actions/atlas.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

type Result = { success: boolean; columns?: number; error?: string }

function loadAction(options: { denied?: boolean; storageFailure?: boolean } = {}) {
  const authorization: string[] = []
  const writes: unknown[] = []
  const revalidated: string[] = []
  const exports: { updateAtlasColumnsAction?: (handle: string, columns: unknown) => Promise<Result> } = {}

  // Execute the actual server action with only its external effects replaced.
  // The validator is real; tests never import Next's request context or open the application DB.
  runInNewContext(outputText, {
    exports,
    require(specifier: string) {
      if (specifier === '@/lib/atlasSettings') return settings
      if (specifier === 'next/cache') return {
        revalidatePath(path: string) { revalidated.push(path) },
      }
      if (specifier === '@/lib/server-auth') return {
        async requireAuth(handle: string) {
          authorization.push(handle)
          if (options.denied) throw new Error('Unauthorized Access')
          return 'server-authorized-creator-id'
        },
      }
      if (specifier === '@/lib/prisma') return {
        prisma: { portfolio: {
          async update(query: unknown) {
            writes.push(structuredClone(query))
            if (options.storageFailure) throw new Error('Sensitive database detail')
            return { creator_id: 'server-authorized-creator-id' }
          },
        } },
      }
      throw new Error(`Unexpected action dependency: ${specifier}`)
    },
  })

  assert.equal(typeof exports.updateAtlasColumnsAction, 'function')
  return {
    action: exports.updateAtlasColumnsAction!,
    authorization,
    writes,
    revalidated,
  }
}

describe('Atlas column action authorization and persistence boundary', () => {
  test('denied requests never write or invalidate any portfolio', async () => {
    const harness = loadAction({ denied: true })
    const result = await harness.action('someone-else', 4)
    assert.equal(result.success, false)
    assert.equal(typeof result.error, 'string')
    assert.deepEqual(harness.authorization, ['someone-else'])
    assert.deepEqual(harness.writes, [])
    assert.deepEqual(harness.revalidated, [])
  })

  test('rejects unsupported or coerced counts after authorization without writing', async () => {
    for (const columns of [1, 5, 2.5, NaN, Infinity, '2', '3', '4', null, undefined, true, { atlas_grid_columns: 4 }]) {
      const harness = loadAction()
      const result = await harness.action('owner', columns)
      assert.equal(result.success, false)
      assert.equal(typeof result.error, 'string')
      assert.deepEqual(harness.authorization, ['owner'])
      assert.deepEqual(harness.writes, [])
      assert.deepEqual(harness.revalidated, [])
    }
  })

  test('saves only the requested field to the server-authorized creator and revalidates the canonical page', async () => {
    for (const columns of [2, 3, 4]) {
      const harness = loadAction()
      const result = await harness.action('  Tryangle  ', columns)
      assert.deepEqual(structuredClone(result), { success: true, columns })
      assert.deepEqual(harness.authorization, ['tryangle'])
      assert.deepEqual(harness.writes, [{
        where: { creator_id: 'server-authorized-creator-id' },
        data: { atlas_grid_columns: columns },
        select: { creator_id: true },
      }])
      assert.deepEqual(harness.revalidated, ['/sites/tryangle'])
    }
  })

  test('storage failures return a safe failure and do not signal a successful refresh', async () => {
    const harness = loadAction({ storageFailure: true })
    const result = await harness.action('owner', 3)
    assert.equal(result.success, false)
    assert.equal(typeof result.error, 'string')
    assert.doesNotMatch(result.error || '', /Sensitive database detail/)
    assert.equal(harness.writes.length, 1)
    assert.deepEqual(harness.revalidated, [])
  })

  test('missing creator input does not reach authorization or storage', async () => {
    const harness = loadAction()
    const result = await harness.action('   ', 3)
    assert.equal(result.success, false)
    assert.deepEqual(harness.authorization, [])
    assert.deepEqual(harness.writes, [])
    assert.deepEqual(harness.revalidated, [])
  })
})
