import { BASE_URL, PAGE_META } from './seo'
import {
  parseCatalog,
  type ChangelogCategory,
  type ChangelogPlatform,
  type ChangelogRelease
} from '../../../../release-content/catalog.mts'
import published from '../../../../release-content/published.json' with { type: 'json' }

export type {
  ChangelogCategory,
  ChangelogPlatform,
  ChangelogMediaItem,
  ChangelogRelease,
  ChangelogPlatformNotes,
  ChangelogCategoryGroup,
  ChangelogChangeItem
} from '../../../../release-content/catalog.mts'

export const CHANGELOG_RSS_PATH = '/changelog/rss.xml'
export const CHANGELOG_RELEASES = parseCatalog(published)

const PLATFORM_RSS_LABELS: Record<ChangelogPlatform, string> = {
  desktop: 'Desktop',
  ios: 'iOS'
}

const CATEGORY_RSS_LABELS: Record<ChangelogCategory, string> = {
  new: 'New',
  improved: 'Improved',
  fixed: 'Fixed'
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function toRfc2822UtcDate(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00Z`).toUTCString()
}

function summarizeReleaseForRss(release: ChangelogRelease): string {
  return release.platforms
    .map((platformNotes) => {
      const platformLabel = PLATFORM_RSS_LABELS[platformNotes.platform]
      const sections = platformNotes.groups.map((group) => {
        const categoryLabel = CATEGORY_RSS_LABELS[group.category]
        const lines = group.items.map((item) =>
          item.lead ? `- ${item.lead} ${item.text}` : `- ${item.text}`
        )
        return `${categoryLabel}:\n${lines.join('\n')}`
      })
      return `${platformLabel}\n${sections.join('\n')}`
    })
    .join('\n\n')
}

export function buildChangelogRssXml(
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES
): string {
  const newestDate = releases[0]?.date
  const items = releases
    .map((release) => {
      const title = `${release.version} — ${release.title}`
      const link = `${BASE_URL}/changelog#${release.tag}`
      const description = summarizeReleaseForRss(release)

      return [
        '    <item>',
        `      <title>${escapeXml(title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(release.tag.startsWith('ios-') ? link : release.githubUrl)}</guid>`,
        `      <pubDate>${toRfc2822UtcDate(release.date)}</pubDate>`,
        `      <description>${escapeXml(description)}</description>`,
        '    </item>'
      ].join('\n')
    })
    .join('\n')

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>memrynote Changelog</title>',
    `    <link>${BASE_URL}/changelog</link>`,
    `    <description>${escapeXml(PAGE_META.changelog.description)}</description>`,
    '    <language>en</language>',
    `    <atom:link href="${BASE_URL}${CHANGELOG_RSS_PATH}" rel="self" type="application/rss+xml" />`
  ]

  if (newestDate) {
    lines.push(`    <lastBuildDate>${toRfc2822UtcDate(newestDate)}</lastBuildDate>`)
  }

  if (items) {
    lines.push(items)
  }

  lines.push('  </channel>', '</rss>', '')

  return lines.join('\n')
}
