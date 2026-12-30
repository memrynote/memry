import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CHANGELOG_RELEASES } from '../../../lib/changelog'
import { LAUNCHED_GROUPS, resolveRoadmapChangelogHref } from './roadmap-data'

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

  it('falls back to the newest changelog release in the same month when available', () => {
    assert.equal(resolveRoadmapChangelogHref('2026-12'), '/changelog#v2026-12-17')
    assert.equal(resolveRoadmapChangelogHref('2026-11'), '/changelog#v2026-11-29')
  })

  it('falls back to /changelog for months without individual changelog entries', () => {
    assert.equal(resolveRoadmapChangelogHref('2026-09'), '/changelog')
    assert.equal(resolveRoadmapChangelogHref('2025-12'), '/changelog')
  })
})
