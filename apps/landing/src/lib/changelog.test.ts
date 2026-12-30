import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildChangelogRssXml,
  CHANGELOG_RELEASES,
  CHANGELOG_RSS_PATH,
  type ChangelogRelease
} from './changelog.ts'

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public')

function publicAssetPath(src: string): string {
  return path.join(PUBLIC_DIR, src.replace(/^\/+/, ''))
}

describe('changelog data', () => {
  it('orders releases newest-first with unique tags and canonical GitHub URLs', () => {
    const tags = new Set<string>()

    for (let i = 0; i < CHANGELOG_RELEASES.length; i++) {
      const release = CHANGELOG_RELEASES[i]
      assert.ok(!tags.has(release.tag), `duplicate tag: ${release.tag}`)
      tags.add(release.tag)

      if (release.tag.startsWith('ios-')) {
        assert.match(
          release.githubUrl,
          /^https:\/\/github\.com\/memrynote\/memry\/commit\/[a-f0-9]{40}$/
        )
      } else
        assert.equal(
          release.githubUrl,
          `https://github.com/memrynote/memry/releases/tag/${release.tag}`
        )

      if (release.compareLabel) {
        assert.equal(
          release.compareUrl,
          `https://github.com/memrynote/memry/compare/${release.compareLabel}`
        )
      }

      if (i > 0) {
        const previous = CHANGELOG_RELEASES[i - 1]
        assert.ok(
          previous.date >= release.date,
          `expected ${previous.tag} (${previous.date}) to not be older than ${release.tag} (${release.date})`
        )
      }
    }
  })

  it('references only existing media files in public/', () => {
    for (const release of CHANGELOG_RELEASES) {
      const mediaItems = [
        ...(release.heroMedia ? [release.heroMedia] : []),
        ...release.platforms.flatMap((platformNotes) => platformNotes.media ?? [])
      ]

      for (const media of mediaItems) {
        assert.ok(
          existsSync(publicAssetPath(media.src)),
          `missing light asset for ${release.tag}: ${media.src}`
        )
        if (media.darkSrc) {
          assert.ok(
            existsSync(publicAssetPath(media.darkSrc)),
            `missing dark asset for ${release.tag}: ${media.darkSrc}`
          )
        }
      }
    }
  })

  it('orders Desktop before iOS and omits empty platforms or categories', () => {
    for (const release of CHANGELOG_RELEASES) {
      assert.ok(release.platforms.length > 0, `${release.tag} has no platforms`)

      const seenPlatforms = new Set<string>()
      let sawIos = false

      for (const platformNotes of release.platforms) {
        assert.ok(
          !seenPlatforms.has(platformNotes.platform),
          `${release.tag} lists ${platformNotes.platform} twice`
        )
        seenPlatforms.add(platformNotes.platform)

        if (platformNotes.platform === 'ios') {
          sawIos = true
        } else if (platformNotes.platform === 'desktop') {
          assert.ok(!sawIos, `${release.tag} lists Desktop after iOS`)
        }

        assert.ok(
          platformNotes.groups.length > 0,
          `${release.tag} ${platformNotes.platform} has no category groups`
        )

        for (const group of platformNotes.groups) {
          assert.ok(
            group.items.length > 0,
            `${release.tag} ${platformNotes.platform} ${group.category} has no items`
          )
        }
      }
    }
  })
})

describe('changelog RSS feed', () => {
  it('distinguishes TestFlight builds of the same commit', () => {
    const xml = buildChangelogRssXml(
      ['101', '102'].map((build) => ({
        ...CHANGELOG_RELEASES[0],
        tag: 'ios-2026.1217.1-' + build,
        githubUrl: 'https://github.com/memrynote/memry/commit/' + 'a'.repeat(40)
      }))
    )
    const ids = Array.from(xml.matchAll(/<guid [^>]+>([^<]+)<\/guid>/g), (match) => match[1])
    assert.equal(new Set(ids).size, 2)
  })

  it('emits valid RSS 2.0 XML with self atom link, RFC-2822 dates, and one item per release', () => {
    const xml = buildChangelogRssXml()

    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/)
    assert.match(xml, /<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom">/)
    assert.match(
      xml,
      new RegExp(
        `<atom:link href="https://memrynote\\.com${CHANGELOG_RSS_PATH.replace('.', '\\.')}" rel="self" type="application/rss\\+xml" />`
      )
    )
    assert.match(
      xml,
      /<lastBuildDate>[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} 12:00:00 GMT<\/lastBuildDate>/
    )

    const itemMatches = xml.match(/<item>/g) ?? []
    assert.equal(itemMatches.length, CHANGELOG_RELEASES.length)

    for (const release of CHANGELOG_RELEASES) {
      assert.ok(
        xml.includes(`<link>https://memrynote.com/changelog#${release.tag}</link>`),
        `missing RSS link for ${release.tag}`
      )
      assert.ok(
        xml.includes(
          `<guid isPermaLink="true">${release.tag.startsWith('ios-') ? 'https://memrynote.com/changelog#' + release.tag : release.githubUrl}</guid>`
        ),
        `missing RSS guid for ${release.tag}`
      )
    }

    const pubDates = [...xml.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)].map((m) => m[1])
    assert.equal(pubDates.length, CHANGELOG_RELEASES.length)
    for (const pubDate of pubDates) {
      assert.match(pubDate, /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} 12:00:00 GMT$/)
    }
  })

  it('escapes XML special characters in titles and descriptions', () => {
    const fixture: readonly ChangelogRelease[] = [
      {
        tag: 'v2026-12-20',
        version: 'v2026-12-20',
        date: '2026-12-20',
        displayDate: 'Dec 20, 2026',
        title: 'Search & filters <fast> "quoted"',
        githubUrl: 'https://github.com/memrynote/memry/releases/tag/v2026-12-20',
        platforms: [
          {
            platform: 'desktop',
            groups: [
              {
                category: 'fixed',
                items: [
                  {
                    lead: 'Filters <A & B>.',
                    text: 'Handles == "" and != \'\' queries without dropping <tag>.'
                  }
                ]
              }
            ]
          }
        ]
      }
    ]

    const xml = buildChangelogRssXml(fixture)

    assert.ok(xml.includes('Search &amp; filters &lt;fast&gt; &quot;quoted&quot;'))
    assert.ok(xml.includes('Filters &lt;A &amp; B&gt;.'))
    assert.ok(
      xml.includes('== &quot;&quot; and != &apos;&apos; queries without dropping &lt;tag&gt;.')
    )
    assert.ok(!xml.includes('<fast>'))
    assert.ok(!xml.includes('<tag>'))
  })
})
