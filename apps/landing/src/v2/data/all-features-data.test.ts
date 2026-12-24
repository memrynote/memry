import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { isStandaloneRoute } from '../../lib/standalone-route.ts'
import {
  ALL_FEATURES,
  ALPHABET_LETTERS,
  countFeaturesByPillar,
  FEATURE_PILLAR_BY_ID,
  FEATURE_PILLARS,
  FEATURE_SUMMARY_STATS,
  filterFeatures,
  getFeatureLetter,
  groupFeaturesByLetter
} from './all-features-data.ts'

describe('all-features A-Z catalog invariants', () => {
  it('stores every shipped feature in strict alphabetical order with unique IDs and titles', () => {
    assert.equal(ALL_FEATURES.length, 61)
    assert.equal(FEATURE_SUMMARY_STATS[0].value, String(ALL_FEATURES.length))

    const ids = new Set<string>()
    const titles = new Set<string>()
    let previousKey = ''

    for (const feature of ALL_FEATURES) {
      assert.ok(feature.id.length > 0)
      assert.ok(feature.title.trim().length > 0)
      assert.ok(feature.description.trim().length > 20)
      assert.ok(FEATURE_PILLAR_BY_ID[feature.pillar], `Unknown pillar: ${feature.pillar}`)
      assert.ok(!ids.has(feature.id), `Duplicate feature id: ${feature.id}`)
      assert.ok(!titles.has(feature.title), `Duplicate feature title: ${feature.title}`)

      ids.add(feature.id)
      titles.add(feature.title)

      const sortKey = feature.title.toLowerCase()
      if (previousKey) {
        assert.ok(
          previousKey.localeCompare(sortKey, 'en') <= 0,
          `Out-of-order features: "${previousKey}" came before "${sortKey}"`
        )
      }
      previousKey = sortKey
    }
  })

  it('groups features by leading letter and counts every pillar accurately', () => {
    const groups = groupFeaturesByLetter(ALL_FEATURES)
    const groupedCount = groups.reduce((total, group) => total + group.items.length, 0)
    assert.equal(groupedCount, ALL_FEATURES.length)

    for (const group of groups) {
      assert.ok(ALPHABET_LETTERS.includes(group.letter))
      for (const item of group.items) {
        assert.equal(getFeatureLetter(item.title), group.letter)
      }
    }

    const pillarCounts = countFeaturesByPillar(ALL_FEATURES)
    const summed = FEATURE_PILLARS.reduce((total, pillar) => total + pillarCounts[pillar.id], 0)
    assert.equal(summed, ALL_FEATURES.length)
    assert.ok(
      FEATURE_PILLARS.every((pillar) => pillarCounts[pillar.id] > 0),
      'Every displayed pillar tab must represent at least one feature'
    )
  })

  it('filters by pillar, text query, and monospace shortcut or technical trait tags', () => {
    const notesOnly = filterFeatures(ALL_FEATURES, { pillar: 'notes', query: '' })
    assert.ok(notesOnly.length > 0)
    assert.ok(notesOnly.every((item) => item.pillar === 'notes'))

    const byShortcut = filterFeatures(ALL_FEATURES, { pillar: 'all', query: '⌘K' })
    assert.deepEqual(
      byShortcut.map((item) => item.id),
      ['full-text-search']
    )

    const byPortalSyntax = filterFeatures(ALL_FEATURES, { pillar: 'all', query: '((' })
    assert.deepEqual(
      byPortalSyntax.map((item) => item.id),
      ['portals']
    )

    const byCombined = filterFeatures(ALL_FEATURES, { pillar: 'privacy', query: 'xchacha' })
    assert.deepEqual(
      byCombined.map((item) => item.id),
      ['end-to-end-encryption']
    )

    const empty = filterFeatures(ALL_FEATURES, { pillar: 'calendar', query: 'whisper' })
    assert.equal(empty.length, 0)
  })

  it('keeps /features standalone in App.tsx and entry-server.tsx and linked from v2 Discover product CTAs', () => {
    const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')
    const serverSource = readFileSync(new URL('../../entry-server.tsx', import.meta.url), 'utf8')
    const heroSource = readFileSync(new URL('../components/V2Hero.tsx', import.meta.url), 'utf8')
    const closingSource = readFileSync(
      new URL('../components/V2ClosingSections.tsx', import.meta.url),
      'utf8'
    )

    assert.equal(isStandaloneRoute('/features'), true)
    assert.match(appSource, /isStandaloneRoute\(/)
    assert.match(serverSource, /isStandaloneRoute\(/)
    assert.match(heroSource, /to="\/features"[\s\S]*?Discover product/)
    assert.match(
      closingSource,
      /discover:\s*\{\s*to:\s*['"]\/features['"],\s*label:\s*['"]Discover product['"]\s*\}/
    )
    assert.match(
      closingSource,
      /<V2FinalCta\s+location="v2-closing"\s+secondaryAction="discover"\s*\/>/
    )

    const directorySource = readFileSync(
      new URL('../components/V2AllFeaturesDirectory.tsx', import.meta.url),
      'utf8'
    )
    assert.match(directorySource, /to="\/roadmap"/)
    assert.match(directorySource, /\$\{GITHUB_URL\}\/issues/)
    assert.match(directorySource, /href=\{DISCORD_URL\}/)
  })
})
