import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

const { DEFAULT_PORTFOLIO_TEMPLATE, normalizePortfolioTemplate } = await import('../../src/lib/portfolioTemplates.ts')

describe('portfolio template selection', () => {
  test('keeps a saved or previewed showcase selection', () => {
    assert.equal(normalizePortfolioTemplate('showcase'), 'showcase')
  })

  test('preserves existing template selections', () => {
    for (const id of ['classic', 'monograph', 'magazine', 'atlas']) {
      assert.equal(normalizePortfolioTemplate(id), id)
    }
  })

  test('uses the classic layout for absent, retired, or unrecognized selections', () => {
    assert.equal(DEFAULT_PORTFOLIO_TEMPLATE, 'classic')
    for (const value of [undefined, null, '', 'stack', 'archive', 'Showcase', 'unknown']) {
      assert.equal(normalizePortfolioTemplate(value), 'classic')
    }
  })
})
