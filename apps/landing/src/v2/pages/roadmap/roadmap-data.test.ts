import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CHANGELOG_RELEASES } from '../../../lib/changelog'
import { LAUNCHED_GROUPS, resolveRoadmapChangelogHref, roadmapFor } from './roadmap-data'

describe('roadmap changelog links', () => {
  it('resolves every explicit changelogTag to an existing release anchor', () => {
    const validTags = new Set(CHANGELOG_RELEASES.map((release) => release.tag))

    for (const group of LAUNCHED_GROUPS) {
      for (const item of group.items) {
        if (!item.changelogTag) continue
        assert.ok(
          validTags.has(item.changelogTag),
          `Unknown changelogTag "${item.changelogTag}" on "${item.title}"`
        )
        assert.equal(resolveRoadmapChangelogHref(group.id, item), `/changelog#${item.changelogTag}`)
      }
    }
  })

  it('moves only completed features into their release month and links the exact release', () => {
    const row = {
      ...CHANGELOG_RELEASES[0],
      date: '2027-01-01',
      tag: 'v2027-01-01',
      shipped: [{ title: 'Raycast extension', caption: 'Capture notes from Raycast.' }]
    }
    const result = roadmapFor([row])
    assert.equal(
      result.planned.some((item) => item.title === 'Raycast extension'),
      false
    )
    assert.ok(result.active.some((item) => item.title === 'iPad and Android apps'))
    assert.equal(result.launched[0].id, '2027-01')
    assert.equal(result.launched[0].items[0].changelogTag, row.tag)
    assert.throws(() => roadmapFor([row, row]), /repeated roadmap item/)
  })

  it('falls back to the newest changelog release in the same month when available', () => {
    const december = CHANGELOG_RELEASES.find((row) => row.date.startsWith('2026-12'))
    assert.ok(december)
    assert.equal(resolveRoadmapChangelogHref('2026-12'), '/changelog#' + december.tag)
    assert.equal(resolveRoadmapChangelogHref('2026-11'), '/changelog#v2026-11-29')
  })

  it('falls back to /changelog for months without individual changelog entries', () => {
    assert.equal(resolveRoadmapChangelogHref('2026-09'), '/changelog')
    assert.equal(resolveRoadmapChangelogHref('2025-12'), '/changelog')
  })
})
