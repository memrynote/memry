import { GITHUB_URL } from './constants'
import { BASE_URL, PAGE_META } from './seo'

export type ChangelogPlatform = 'desktop' | 'ios'

export type ChangelogCategory = 'new' | 'improved' | 'fixed'

export interface ChangelogMediaItem {
  readonly src: string
  readonly darkSrc?: string
  readonly alt: string
  readonly badge?: 'GIF'
}

export interface ChangelogChangeItem {
  readonly lead?: string
  readonly text: string
}

export interface ChangelogCategoryGroup {
  readonly category: ChangelogCategory
  readonly items: readonly [ChangelogChangeItem, ...ChangelogChangeItem[]]
}

export interface ChangelogPlatformNotes {
  readonly platform: ChangelogPlatform
  readonly media?: readonly ChangelogMediaItem[]
  readonly groups: readonly [ChangelogCategoryGroup, ...ChangelogCategoryGroup[]]
}

export interface ChangelogRelease {
  readonly tag: string
  readonly version: string
  readonly date: string
  readonly displayDate: string
  readonly title: string
  readonly githubUrl: string
  readonly compareLabel?: string
  readonly compareUrl?: string
  readonly heroMedia?: ChangelogMediaItem
  readonly platforms: readonly [ChangelogPlatformNotes, ...ChangelogPlatformNotes[]]
}

export const CHANGELOG_RSS_PATH = '/changelog/rss.xml'

const releaseTagUrl = (tag: string): string => `${GITHUB_URL}/releases/tag/${tag}`
const releaseCompareUrl = (compareLabel: string): string => `${GITHUB_URL}/compare/${compareLabel}`

export const CHANGELOG_RELEASES: readonly [ChangelogRelease, ...ChangelogRelease[]] = [
  {
    tag: 'v2026-12-17',
    version: 'v2026-12-17',
    date: '2026-12-17',
    displayDate: 'Dec 17, 2026',
    title: 'Recurring events, reminders & 31 languages on iOS',
    githubUrl: releaseTagUrl('v2026-12-17'),
    compareLabel: 'v2026-12-11.2...v2026-12-17',
    compareUrl: releaseCompareUrl('v2026-12-11.2...v2026-12-17'),
    heroMedia: {
      src: '/hero-v2/light/calendar.webp',
      darkSrc: '/hero-v2/dark/calendar.webp',
      alt: 'MemryNote calendar week view showing scheduled events, tasks, and the day overview panel'
    },
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Recurring events.',
                text: 'Set calendar events to repeat daily, on weekdays, weekly, monthly, yearly, or on a custom schedule.'
              },
              {
                lead: 'Reminders.',
                text: 'Customize reminder notifications, repeat missed reminders, and add reminders to calendar events.'
              },
              {
                lead: 'Quick rename.',
                text: 'Press F2 to rename the selected vault item.'
              }
            ]
          },
          {
            category: 'improved',
            items: [
              {
                lead: 'Repeating task times.',
                text: 'Set a time in the calendar task card or drag an upcoming occurrence to a new time.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Read-only Google calendars block edits and deletions and show a message when Google rejects a change.'
              },
              {
                text: 'Declined Google Calendar invites appear faded and struck through, unanswered invites are outlined, and tentative invites are striped.'
              },
              {
                text: 'The day panel shows calendar item dots on every tab.'
              },
              {
                text: 'The code block toolbar no longer covers the first line of code.'
              }
            ]
          }
        ]
      },
      {
        platform: 'ios',
        media: [
          {
            src: '/hero-v2/iphone/light/notes.webp',
            darkSrc: '/hero-v2/iphone/dark/notes.webp',
            alt: 'MemryNote on iPhone showing the notes list with dates, tags, and previews'
          },
          {
            src: '/hero-v2/ipad/light/notes.webp',
            darkSrc: '/hero-v2/ipad/dark/notes.webp',
            alt: 'MemryNote on iPad with sidebar, note list, and rich note editor'
          }
        ],
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Reminders & notifications.',
                text: 'Customize reminder notifications, repeat missed reminders, and add reminders to calendar events.'
              },
              {
                lead: '31 languages.',
                text: 'Full iOS localization matching desktop across all 31 supported languages.'
              },
              {
                lead: 'Custom tab order.',
                text: 'Reorder bottom tabs from Settings > Features.'
              }
            ]
          },
          {
            category: 'improved',
            items: [
              {
                lead: 'Detailed notes list.',
                text: 'Note rows show dates, tags, and rendered previews at a glance.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'The suggestion menu no longer resizes the keyboard in a loop.'
              },
              {
                text: 'Settings no longer flashes behind the Menu sheet, and the sheet sizes cleanly to its rows.'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    tag: 'v2026-12-11.2',
    version: 'v2026-12-11.2',
    date: '2026-12-11',
    displayDate: 'Dec 11, 2026',
    title: 'Note and attachment recovery after sync resets',
    githubUrl: releaseTagUrl('v2026-12-11.2'),
    compareLabel: 'v2026-12-11...v2026-12-11.2',
    compareUrl: releaseCompareUrl('v2026-12-11...v2026-12-11.2'),
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'fixed',
            items: [
              {
                lead: 'Sync reset recovery.',
                text: 'After an account key change, note bodies and any attachments the server lost re-upload automatically so other devices get everything back.'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    tag: 'v2026-12-11',
    version: 'v2026-12-11',
    date: '2026-12-11',
    displayDate: 'Dec 11, 2026',
    title: 'Safer device linking & wiki-link note creation on iOS',
    githubUrl: releaseTagUrl('v2026-12-11'),
    compareLabel: 'v2026-12-07...v2026-12-11',
    compareUrl: releaseCompareUrl('v2026-12-07...v2026-12-11'),
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'fixed',
            items: [
              {
                text: 'Scanning a linking code names which account a setup-pending desktop belongs to.'
              },
              {
                text: 'Device linking refuses codes from a different account and explains why.'
              },
              {
                text: 'QR linking approvals appear even when the live sync connection is unavailable.'
              },
              {
                text: 'Linux windows group and display the MemryNote icon cleanly in docks and taskbars.'
              },
              {
                text: 'Exporting a note always opens the save dialog so you choose where the file goes.'
              }
            ]
          }
        ]
      },
      {
        platform: 'ios',
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Create from wiki links.',
                text: 'Tap an unresolved wiki link to create that note in place.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Bottom bars stay anchored while the iPad keyboard floats.'
              },
              {
                text: 'Expired linking scans can be replaced with a fresh code without restarting.'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    tag: 'v2026-12-07',
    version: 'v2026-12-07',
    date: '2026-12-07',
    displayDate: 'Dec 7, 2026',
    title: 'Repeating task previews, richer reminders & attachment fixes',
    githubUrl: releaseTagUrl('v2026-12-07'),
    compareLabel: 'v2026-12-02...v2026-12-07',
    compareUrl: releaseCompareUrl('v2026-12-02...v2026-12-07'),
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Repeating tasks on calendar.',
                text: 'Upcoming occurrences of repeating tasks appear on the calendar as faded previews.'
              },
              {
                lead: 'Richer task reminders.',
                text: 'Task reminder notifications include the due date and project.'
              }
            ]
          },
          {
            category: 'improved',
            items: [
              {
                text: 'Reminder notifications and toasts name the item you are being reminded about.'
              },
              {
                text: 'Cover credits attribute Unsplash only when the image comes from Unsplash.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Copying image, file, PDF, audio, or video blocks into another vault or folder keeps their attachments intact.'
              },
              {
                text: 'Right-click Paste saves images copied from Finder, File Explorer, or browsers directly into the note.'
              },
              {
                text: 'Creating a note from an unresolved wiki link places it beside the source note.'
              },
              {
                text: 'Deleting a note removes its canvases and cleans up orphaned canvas storage after sync.'
              },
              {
                text: 'Journal streaks follow your local date and update at local midnight.'
              },
              {
                text: 'View filters with == "" and != "" match empty and non-empty fields.'
              }
            ]
          }
        ]
      },
      {
        platform: 'ios',
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Richer task reminders.',
                text: 'Task reminder notifications show the due date and project.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Attachments display their readable name instead of the stored filename.'
              },
              {
                text: 'Notes restore their scroll position after a cold launch.'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    tag: 'v2026-12-02',
    version: 'v2026-12-02',
    date: '2026-12-02',
    displayDate: 'Dec 2, 2026',
    title: 'Widgets, Live Activities, reusable properties & 24-hour clock',
    githubUrl: releaseTagUrl('v2026-12-02'),
    compareLabel: 'v2026-11-29...v2026-12-02',
    compareUrl: releaseCompareUrl('v2026-11-29...v2026-12-02'),
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Reuse vault properties.',
                text: 'Pick an existing vault property when adding metadata to a note.'
              },
              {
                lead: 'Checklist & journal moves.',
                text: 'Mark checklist items as cancelled and move blocks from any note to a journal day.'
              }
            ]
          },
          {
            category: 'improved',
            items: [
              {
                text: 'Journal previews render faster on notes with unclosed links, images, or emphasis.'
              },
              {
                text: 'Switch timestamps to a 24-hour clock and browse tags alphabetically in the Tags A–Z view.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Templates prevent duplicate names and tag labels render with higher contrast.'
              },
              {
                text: 'Autolinks export properly and code blocks keep their exact content across nested formatting.'
              }
            ]
          }
        ]
      },
      {
        platform: 'ios',
        media: [
          {
            src: '/email/2026-12/lock-screen.png',
            alt: 'MemryNote Live Activity on Lock Screen and Dynamic Island alongside Control Center quick controls'
          },
          {
            src: '/email/2026-12/widgets.gif',
            alt: 'Checking off a task from the MemryNote Home Screen widget on iPhone',
            badge: 'GIF'
          }
        ],
        groups: [
          {
            category: 'new',
            items: [
              {
                lead: 'Home & Lock Screen widgets.',
                text: 'Today, Tasks, Notes, Journal, and Month widgets with interactive task checkboxes.'
              },
              {
                lead: 'Live Activities.',
                text: 'Track your next upcoming event on the Lock Screen and in the Dynamic Island.'
              },
              {
                lead: 'Lens document scanning.',
                text: 'Scan paper notes and receipts into searchable PDFs, images, or plain text.'
              }
            ]
          },
          {
            category: 'improved',
            items: [
              {
                text: 'Filter pinned notes by name inside the Note widget picker.'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    tag: 'v2026-11-29',
    version: 'v2026-11-29',
    date: '2026-11-29',
    displayDate: 'Nov 29, 2026',
    title: 'Faster Markdown paste & steadier sync sessions',
    githubUrl: releaseTagUrl('v2026-11-29'),
    compareLabel: 'v2026-11-26...v2026-11-29',
    compareUrl: releaseCompareUrl('v2026-11-26...v2026-11-29'),
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'improved',
            items: [
              {
                lead: 'Faster Markdown pasting.',
                text: 'Large pasted documents with headings, toggles, lists, and links turn into note blocks much faster.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Pasted Markdown converts into native blocks without losing formatting or rewriting unchanged notes.'
              },
              {
                text: 'Unsupported HTML stays as readable text instead of being dropped.'
              },
              {
                text: 'Sessions only sign out when the server confirms expiry, not on temporary launch errors.'
              },
              {
                text: 'Edits made while sync storage is still loading merge cleanly when sync finishes.'
              },
              {
                text: 'Restored notes open with their latest content and macOS late renames preserve note identity.'
              }
            ]
          }
        ]
      },
      {
        platform: 'ios',
        groups: [
          {
            category: 'fixed',
            items: [
              {
                text: 'The active line stays above the keyboard toolbar on iPad mini.'
              },
              {
                text: 'Creating a note with Cmd+P no longer crashes and the iPad sidebar stays closed under the keyboard.'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    tag: 'v2026-11-19',
    version: 'v2026-11-19',
    date: '2026-11-19',
    displayDate: 'Nov 19, 2026',
    title: 'Sharper semantic search & safer folder renames',
    githubUrl: releaseTagUrl('v2026-11-19'),
    compareLabel: 'v2026-11-11...v2026-11-19',
    compareUrl: releaseCompareUrl('v2026-11-11...v2026-11-19'),
    platforms: [
      {
        platform: 'desktop',
        groups: [
          {
            category: 'improved',
            items: [
              {
                lead: 'Semantic search quality.',
                text: 'Weak matches are filtered out and very long notes index reliably without failing.'
              },
              {
                text: 'Free accounts see a clear explanation when linking a second device requires a sync plan.'
              }
            ]
          },
          {
            category: 'fixed',
            items: [
              {
                text: 'Case-only folder renames no longer create duplicate folders or notes on macOS and Windows.'
              },
              {
                text: 'Sync stays signed in during busy sessions and no longer creates empty extra vaults.'
              },
              {
                text: 'Deleting an account also cancels its active Paddle subscription.'
              },
              {
                text: 'Note frontmatter rejects embedded JavaScript and link mentions stay intact across external edits.'
              }
            ]
          }
        ]
      }
    ]
  }
]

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
        `      <guid isPermaLink="true">${escapeXml(release.githubUrl)}</guid>`,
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
