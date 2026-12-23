import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'

import { ALTERNATIVES, COMPARE_CARDS } from '../../../lib/alternatives.ts'
import { ALTERNATIVE_ENHANCEMENTS, getAlternativeEnhancement, getHubBlurb } from './enhancements.ts'

const PUBLIC_DIR = resolve(import.meta.dirname, '../../../../public')

describe('V2 alternative enhancements', () => {
  it('provides a complete custom V2 enhancement and hub blurb for all 19 alternatives', () => {
    assert.equal(Object.keys(ALTERNATIVE_ENHANCEMENTS).length, ALTERNATIVES.length)

    for (const alt of ALTERNATIVES) {
      const enh = getAlternativeEnhancement(alt.pageKey)
      const blurb = getHubBlurb(alt.pageKey)
      assert.ok(blurb.length > 60, `${alt.competitor}: hub blurb too short`)
      assert.equal(enh.bentoCards.length, 4, `${alt.competitor}: expected 4 bento cards`)
      assert.equal(enh.migrationSteps.length, 3, `${alt.competitor}: expected 3 migration steps`)
      assert.ok(enh.honestTradeoff.switchIf.length >= 2, `${alt.competitor}: switchIf needed`)
      assert.ok(enh.honestTradeoff.stayIf.length >= 2, `${alt.competitor}: stayIf needed`)
      assert.ok(enh.extraFaqs.length >= 1, `${alt.competitor}: extraFaqs needed`)

      // Sibling comparisons must be 3 distinct valid alternatives, never self
      const siblings = new Set(enh.siblingKeys)
      assert.equal(siblings.size, 3, `${alt.competitor}: 3 unique siblings required`)
      for (const sibling of enh.siblingKeys) {
        assert.notEqual(sibling, alt.pageKey, `${alt.competitor}: sibling must not be self`)
        assert.ok(
          sibling in ALTERNATIVE_ENHANCEMENTS,
          `${alt.competitor}: unknown sibling ${sibling}`
        )
      }

      // Verify logo and light/dark hero preview images exist on disk
      const card = COMPARE_CARDS[alt.pageKey]
      assert.ok(
        existsSync(resolve(PUBLIC_DIR, 'compare-logos', card.logo)),
        `${alt.competitor}: missing logo ${card.logo}`
      )
      for (const theme of ['light', 'dark']) {
        const scenePath = resolve(PUBLIC_DIR, 'hero-v2', theme, `${enh.preview.scene}.webp`)
        assert.ok(existsSync(scenePath), `${alt.competitor}: missing preview ${scenePath}`)
      }
    }
  })
})
