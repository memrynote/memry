import { Link } from 'react-router'
import {
  ArrowUpRight,
  Brain,
  CalendarDays,
  FileText,
  GitBranch,
  Globe,
  Lock,
  Rocket,
  Search,
  type LucideIcon
} from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { GITHUB_URL } from '@/lib/constants'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { RailChapter } from '@/v2/components/V2Primitives'

interface ChangelogEntry {
  readonly period: string
  readonly tag: string
  readonly latest?: boolean
  readonly title: string
  readonly summary: string
  readonly icon: LucideIcon
  readonly badgeTone: 'sage' | 'sky' | 'peach' | 'lilac' | 'mint' | 'stone'
  readonly badgeLabel: string
  readonly highlights: readonly string[]
}

const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    period: 'July 2026',
    tag: '2026-07 · Launch',
    latest: true,
    title: 'Public launch',
    summary: 'memrynote opened its doors.',
    icon: Rocket,
    badgeTone: 'sage',
    badgeLabel: 'New',
    highlights: [
      'Public downloads for macOS, Windows, and Linux',
      'Signed builds with automatic updates',
      'memrynote Sync plans and checkout',
      'Homebrew cask install',
      'Web clipper published to browser stores',
      'Alternatives hub and comparison guides'
    ]
  },
  {
    period: 'June 2026',
    tag: '2026-06 · Clipper & Importers',
    title: 'Web clipper, importers, and a home that fits you',
    summary: 'Getting your content in — and shaping the vault around you.',
    icon: Globe,
    badgeTone: 'sky',
    badgeLabel: 'Improved',
    highlights: [
      'Web clipper for Chrome, Firefox, and Edge',
      'One-click article extraction',
      'Selection and full-page screenshot capture',
      'Offline capture queue and keyboard shortcuts',
      'Importers for Apple Notes, Bear, Evernote, and Notion',
      'Google Keep, Todoist, TickTick, and Raindrop imports',
      'Unified, pluggable import framework',
      'Resizable home dashboard with widgets',
      'Folder List, Board, and Gallery views',
      'Calendar drag-to-reschedule and resize',
      'Calendar toolbar search',
      'Custom tag colors and per-tag icons',
      'First-run interactive tour',
      'Broad native menu bar'
    ]
  },
  {
    period: 'May 2026',
    tag: '2026-05 · Agent & CLI',
    title: 'Agent Chat, memrynote CLI, and voice workflows',
    summary: 'Agent work moved into the real vault.',
    icon: Brain,
    badgeTone: 'peach',
    badgeLabel: 'New',
    highlights: [
      'Agent Chat right sidebar',
      'Provider and model selection',
      'Codex CLI backend',
      'Per-turn permissions',
      'Vault-only, computer, and web access modes',
      'Approval-gated write tools',
      'Inline mentions across notes, tasks, journals, inbox, and calendar',
      'Agent inbox snooze tool',
      'Local Vault MCP server',
      'memrynote CLI setup',
      'Voice memos with transcription',
      'Audio previews and related items'
    ]
  },
  {
    period: 'April 2026',
    tag: '2026-04 · Calendar & RTL',
    title: 'Calendar depth and full multilingual UI',
    summary: 'Calendar and language support became first-class.',
    icon: CalendarDays,
    badgeTone: 'sky',
    badgeLabel: 'Improved',
    highlights: [
      'English, Turkish, and Arabic UI',
      'Right-to-left Arabic layout',
      'Localized native menu',
      'Infinite horizontal week view',
      'Calendar day and week quick-create',
      'Calendar task popover',
      'Inbox-snooze calendar popover',
      'Google Calendar sync triggers',
      'OAuth diagnostics',
      'Imported calendar controls',
      'Inline subtasks in notes',
      'Inbox triage, snooze, and filing flows'
    ]
  },
  {
    period: 'March 2026',
    tag: '2026-03 · Search & Graph',
    title: 'Collections, graph, global search, and richer notes',
    summary: 'The vault became searchable, linked, and structured.',
    icon: Search,
    badgeTone: 'lilac',
    badgeLabel: 'New',
    highlights: [
      'Collections over vault notes',
      'Interactive knowledge graph',
      'Cmd+K global search',
      'FTS5 search with fuzzy fallback',
      'Redesigned note page',
      'Editor blocks and full-width notes',
      'Backlinks and wiki-link previews',
      'Select, status, and multiselect properties',
      'Hash-tag autocomplete',
      'Inbox triage mode',
      'Duplicate capture detection',
      'AI note suggestions'
    ]
  },
  {
    period: 'February 2026',
    tag: '2026-02 · E2EE Sync',
    title: 'End-to-end encrypted sync foundation',
    summary: 'Private multi-device sync landed.',
    icon: Lock,
    badgeTone: 'mint',
    badgeLabel: 'Security',
    highlights: [
      'Cloudflare Workers sync server',
      'D1 metadata and R2 encrypted payloads',
      'XChaCha20-Poly1305 encryption',
      'Ed25519 device signing',
      'Argon2id key derivation',
      'Recovery phrases',
      'CRDT sync for notes and journals',
      'Field-level vector clocks for tasks and projects',
      'Device linking and device list',
      'Device revocation',
      'Key rotation wizard',
      'Local-only notes'
    ]
  },
  {
    period: 'January 2026',
    tag: '2026-01 · Views & Search',
    title: 'Folder views, advanced search, reminders, and local intelligence',
    summary: 'The early vault gained structure.',
    icon: FileText,
    badgeTone: 'stone',
    badgeLabel: 'Improved',
    highlights: [
      'Folder table views',
      'Column management',
      'Named views',
      'Advanced filters',
      'Formula columns',
      'Row grouping',
      'Advanced search operators',
      'Reminders for notes, journals, and highlights',
      'Templates with folder defaults',
      'Version history',
      'Unified properties API',
      'Local embedding search with sqlite-vec'
    ]
  },
  {
    period: 'December 2025',
    tag: '2025-12 · Foundation',
    title: 'Desktop shell, notes, tasks, journal, and inbox',
    summary: 'The first local workspace came together.',
    icon: GitBranch,
    badgeTone: 'stone',
    badgeLabel: 'Foundation',
    highlights: [
      'Desktop sidebar and navigation',
      'Vault management',
      'Drizzle and SQLite data layer',
      'Full-text search',
      'Split-view tabs',
      'Rich-text note editor',
      'Slash commands and callouts',
      'Wiki-links, tags, and backlinks',
      'Task lists and detail panel',
      'Kanban board',
      'Recurring tasks and subtasks',
      'Daily journal',
      'Inbox capture for text, URLs, images, and voice',
      'Quick capture global shortcut'
    ]
  }
]

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M12 2C6.48 2 2 6.58 2 12.25c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49v-1.7c-2.78.62-3.37-1.36-3.37-1.36-.46-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.4 9.4 0 0 1 12 6.84c.85 0 1.71.12 2.51.34 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9v2.81c0 .27.18.59.69.49A10.1 10.1 0 0 0 22 12.25C22 6.58 17.52 2 12 2Z"
        fill="currentColor"
      />
    </svg>
  )
}

export function ChangelogPage() {
  return (
    <>
      <PageHead page="changelog" />
      <V2PageShell>
        <V2PageHero
          compact
          line1="Every release,"
          line2="in plain words."
          subtitle="What changed in each memrynote milestone, newest first. The full developer notes for every build live on GitHub."
          actions={
            <>
              <a
                href={`${GITHUB_URL}/releases`}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-primary h-11 rounded-[11px] px-4.5 text-[15px]"
              >
                <GitHubIcon />
                <span>GitHub releases</span>
              </a>
              <Link
                to="/roadmap"
                className="v2-btn v2-btn-ghost h-11 rounded-[11px] px-4.5 text-[15px]"
              >
                See the roadmap
              </Link>
            </>
          }
        />

        {/* Releases chapter */}
        <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-14 sm:py-20">
          <div className="flex w-full max-w-[1030px] flex-col gap-7">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <h2 className="text-[clamp(1.75rem,3.4vw,2.5rem)] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)]">
                Releases, <span className="v2-two">newest first.</span>
              </h2>
              <p className="text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)] sm:text-end">
                Major milestones from December 2025 to the current launch push.
              </p>
            </div>

            <div className="flex flex-col border-b border-[var(--v2-rule)]">
              {CHANGELOG_ENTRIES.map((entry) => {
                const Icon = entry.icon
                return (
                  <article
                    key={`${entry.period}-${entry.title}`}
                    className="grid grid-cols-1 gap-5 border-t border-[var(--v2-rule)] py-7 sm:py-8 md:grid-cols-[220px_1fr] md:gap-8"
                  >
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[16px] font-semibold leading-5 text-[var(--v2-ink)]">
                          {entry.period}
                        </span>
                        {entry.latest && (
                          <span className="v2-feature-badge" data-badge-tone="sage">
                            Latest
                          </span>
                        )}
                      </div>
                      <span className="v2-font-mono text-[12.5px] leading-4.5 text-[var(--v2-ink-faint)]">
                        {entry.tag}
                      </span>
                      <a
                        href={`${GITHUB_URL}/releases`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex w-fit items-center gap-1 text-[13px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                      >
                        <span>Notes on GitHub</span>
                        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                      </a>
                    </div>

                    <div className="flex flex-col gap-5">
                      <div className="flex items-start gap-3.5">
                        <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--v2-tile)] text-[var(--v2-badge-warm-accent)]">
                          <Icon className="size-4.5" strokeWidth={1.75} aria-hidden="true" />
                        </div>
                        <div className="flex flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-[20px] font-semibold leading-[1.25] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[22px]">
                              {entry.title}
                            </h3>
                            <span className="v2-feature-badge" data-badge-tone={entry.badgeTone}>
                              {entry.badgeLabel}
                            </span>
                          </div>
                          <p className="text-[15px] leading-[1.6] text-[var(--v2-ink-soft)]">
                            {entry.summary}
                          </p>
                        </div>
                      </div>

                      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-x-6 sm:gap-y-2.5">
                        {entry.highlights.map((highlight) => (
                          <li
                            key={`${entry.period}-${highlight}`}
                            className="flex items-start gap-2.5 text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]"
                          >
                            <span
                              aria-hidden="true"
                              className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--v2-accent)]"
                            />
                            <span>{highlight}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </article>
                )
              })}
            </div>

            {/* Older releases footer */}
            <div className="flex flex-col items-start justify-between gap-3 pt-2 sm:flex-row sm:items-center">
              <a
                href={`${GITHUB_URL}/releases`}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-ghost h-10 rounded-[10px] px-4 text-[14px]"
              >
                <span>Browse all GitHub releases</span>
                <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
              </a>
              <p className="text-[13.5px] leading-5 text-[var(--v2-ink-faint)]">
                Every build since December 2025 is also on GitHub.
              </p>
            </div>
          </div>
        </RailChapter>

        {/* Ask / Roadmap strip */}
        <div className="flex w-full justify-center px-5 pb-16 sm:px-8 sm:pb-24 lg:px-12">
          <div className="flex w-full max-w-[1080px] flex-col items-start justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-6 py-7 sm:flex-row sm:items-center sm:px-8">
            <div className="flex flex-col gap-1">
              <h2 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[22px]">
                Want the bigger picture?
              </h2>
              <p className="text-[15px] leading-5.5 text-[var(--v2-ink-soft)]">
                The roadmap groups what shipped by month and shows what we are building next.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={`${GITHUB_URL}/releases`}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-ghost h-11 rounded-[11px] px-4.5 text-[15px]"
              >
                GitHub releases
              </a>
              <Link
                to="/roadmap"
                className="v2-btn v2-btn-primary h-11 rounded-[11px] px-4.5 text-[15px]"
              >
                See the roadmap
              </Link>
            </div>
          </div>
        </div>
      </V2PageShell>
    </>
  )
}
