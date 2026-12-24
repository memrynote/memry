import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import {
  CAPTURE_HEATMAP_COLUMNS,
  FILING_SUGGESTIONS,
  INBOX_QUEUE_ITEMS,
  SNOOZE_PRESETS,
  type InboxQueueItem
} from './inbox-data'

function QueueIcon({ kind }: { kind: InboxQueueItem['kind'] }) {
  switch (kind) {
    case 'voice':
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'link':
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'image':
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M3 4h18v16H3zM21 16l-5-5-9 9M9 10a1.5 1.5 0 1 0 0-.01"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'pdf':
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'note':
    default:
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M4 6h16M4 12h16M4 18h10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
  }
}

const BADGE_ICON_BG: Record<InboxQueueItem['badgeTone'], string> = {
  peach: 'bg-[var(--v2-badge-peach-bg)] text-[var(--v2-badge-peach-fg)]',
  lilac: 'bg-[var(--v2-badge-lilac-bg)] text-[var(--v2-badge-lilac-fg)]',
  sage: 'bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]',
  rose: 'bg-[var(--v2-badge-rose-bg)] text-[var(--v2-badge-rose-fg)]',
  stone: 'bg-[var(--v2-badge-stone-bg)] text-[var(--v2-badge-stone-fg)]'
}

function QuickFileTile() {
  const [selectedId, setSelectedId] = useState<string>('tasca-menu')
  const [filedFolder, setFiledFolder] = useState<string | null>(null)

  return (
    <BentoTile
      title="Filing takes one keystroke."
      description="Press F on any item, then 1 to 5 to pick a folder. With AI on, a model on your device ranks the folders."
      titleMaxWidthClass="lg:max-w-[490px]"
    >
      <div className="v2-obj v2-font-ui relative flex min-h-[300px] flex-col p-2.5">
        {INBOX_QUEUE_ITEMS.map((item) => {
          const isSelected = item.id === selectedId
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSelectedId(item.id)
                setFiledFolder(null)
              }}
              className={`flex h-[46px] w-full cursor-pointer items-center gap-2.5 rounded-[9px] border px-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                isSelected
                  ? 'border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)]'
                  : 'border-transparent hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)]'
              }`}
            >
              <span
                className={`flex size-7 shrink-0 items-center justify-center rounded-[8px] ${BADGE_ICON_BG[item.badgeTone]}`}
              >
                <QueueIcon kind={item.kind} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium leading-4 text-[var(--v2-ink)]">
                  {item.title}
                </span>
                <span className="block truncate text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
                  {item.subtitle}
                </span>
              </span>
            </button>
          )
        })}

        <div className="mt-2.5 flex w-full flex-col rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-1.5 shadow-[var(--v2-obj-shadow-lift)] sm:absolute sm:end-4 sm:top-[76px] sm:mt-0 sm:w-[320px]">
          <div className="flex h-7 items-center justify-between px-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
              FOLDER SUGGESTIONS
            </span>
            <span className="text-[10px] font-semibold text-[var(--v2-word-orange)]">AI</span>
          </div>

          {filedFolder ? (
            <div className="flex items-center justify-between gap-2 px-2.5 py-4 text-[12px]">
              <span className="text-[var(--v2-green)]">Filed to {filedFolder}</span>
              <button
                type="button"
                onClick={() => setFiledFolder(null)}
                className="cursor-pointer font-medium text-[var(--v2-ink-soft)] underline underline-offset-2 hover:text-[var(--v2-ink)]"
              >
                Undo
              </button>
            </div>
          ) : (
            FILING_SUGGESTIONS.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setFiledFolder(s.folder)}
                className={`flex h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  s.primary
                    ? 'bg-[color-mix(in_oklab,var(--v2-word-orange)_14%,transparent)]'
                    : 'hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)]'
                }`}
              >
                <span className="v2-font-mono text-[10.5px] text-[var(--v2-ink-faint)]">
                  {s.key}
                </span>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className={`shrink-0 ${
                    s.primary ? 'text-[var(--v2-word-orange)]' : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  <path
                    d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  />
                </svg>
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--v2-ink)]">
                  {s.folder}
                </span>
                <span
                  className={`shrink-0 text-[10.5px] ${
                    s.primary ? 'text-[var(--v2-word-orange)]' : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  {s.match}
                </span>
              </button>
            ))
          )}

          <div className="mt-1.5 flex h-[30px] items-center justify-center border-t border-[var(--v2-rule)] text-[11px] text-[var(--v2-ink-faint)]">
            ⌘⏎ file · 1-5 folder · Esc close
          </div>
        </div>
      </div>
    </BentoTile>
  )
}

type ConvertKind = 'Note' | 'Task' | 'Event' | 'Reminder'

const CONVERT_CONFIG: Record<
  ConvertKind,
  {
    readonly title: string
    readonly rows: readonly {
      readonly label: string
      readonly value: string
      readonly tone?: 'sky' | 'rose' | 'sage'
    }[]
    readonly cta: string
  }
> = {
  Note: {
    title: 'Tasca do Alfama — notes',
    rows: [
      { label: 'Folder', value: 'travel / Lisbon', tone: 'sage' },
      { label: 'Source', value: 'alfama-tasca.pt' },
      { label: 'Tags', value: '#food · #lisbon' }
    ],
    cta: 'Create note'
  },
  Task: {
    title: 'Book the sardine place',
    rows: [
      { label: 'Project', value: 'Lisbon Weekend', tone: 'sky' },
      { label: 'Due date', value: 'Fri, Aug 7' },
      { label: 'Priority', value: 'High', tone: 'rose' }
    ],
    cta: 'Add task'
  },
  Event: {
    title: 'Dinner at Tasca do Alfama',
    rows: [
      { label: 'Calendar', value: 'Personal', tone: 'sage' },
      { label: 'When', value: 'Fri, Aug 7 · 8:00 PM' },
      { label: 'Duration', value: '2 hours' }
    ],
    cta: 'Add to calendar'
  },
  Reminder: {
    title: 'Call Tasca do Alfama before 6 PM',
    rows: [
      { label: 'Remind', value: 'Fri, Aug 7 · 5:00 PM' },
      { label: 'Linked', value: 'Lisbon Notes', tone: 'sky' },
      { label: 'Notify', value: 'Desktop + iPhone' }
    ],
    cta: 'Set reminder'
  }
}

function ConvertTile() {
  const [kind, setKind] = useState<ConvertKind>('Task')
  const [done, setDone] = useState(false)
  const config = CONVERT_CONFIG[kind]

  return (
    <BentoTile
      title="Turn it into anything."
      description="A capture becomes a note, a task, an event or a reminder."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-2.5 p-3.5">
        <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
          CONVERT TO
        </span>

        <div
          role="tablist"
          aria-label="Convert capture to"
          className="flex gap-0.5 rounded-[9px] bg-[var(--v2-surface-muted)] p-[3px]"
        >
          {(['Note', 'Task', 'Event', 'Reminder'] as const).map((tab) => {
            const active = kind === tab
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setKind(tab)
                  setDone(false)
                }}
                className={`flex h-[30px] flex-1 cursor-pointer items-center justify-center rounded-[7px] text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  active
                    ? 'bg-[var(--v2-sheet)] font-semibold text-[var(--v2-ink)] shadow-xs'
                    : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                }`}
              >
                {tab}
              </button>
            )
          })}
        </div>

        <p className="px-0.5 py-1 text-[14px] font-semibold leading-[18px] text-[var(--v2-ink)]">
          {config.title}
        </p>

        {config.rows.map((row) => (
          <div
            key={row.label}
            className="flex h-9 items-center justify-between rounded-[9px] border border-[var(--v2-rule)] px-3"
          >
            <span className="text-[12px] text-[var(--v2-ink-soft)]">{row.label}</span>
            {row.tone ? (
              <span className="v2-feature-badge" data-badge-tone={row.tone}>
                {row.value}
              </span>
            ) : (
              <span className="text-[12px] font-medium text-[var(--v2-ink)]">{row.value}</span>
            )}
          </div>
        ))}

        <button
          type="button"
          onClick={() => setDone((prev) => !prev)}
          className="flex h-9 cursor-pointer items-center justify-center rounded-[9px] bg-[var(--v2-ink)] text-[12.5px] font-medium text-[var(--v2-ground)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          {done ? `${config.cta} — done` : config.cta}
        </button>
      </div>
    </BentoTile>
  )
}

export function InboxFilingChapter() {
  return (
    <RailChapter id="inbox-filing">
      <ChapterHeading line1="One key files it." line2="Or turns it into a task." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-[660fr_408fr]">
        <QuickFileTile />
        <ConvertTile />
      </div>
    </RailChapter>
  )
}

function SnoozeTile() {
  const [selectedId, setSelectedId] = useState<string>('tomorrow')

  return (
    <BentoTile
      title="Not now."
      description="Snooze an item and it leaves the list until the time you pick."
    >
      <div className="v2-obj v2-font-ui flex flex-col p-1.5">
        <span className="flex h-[30px] items-center px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
          SNOOZE
        </span>

        {SNOOZE_PRESETS.map((preset) => {
          const active = preset.id === selectedId
          return (
            <button
              key={preset.id}
              type="button"
              aria-label={`${preset.label} (${preset.detail})`}
              aria-pressed={active}
              onClick={() => setSelectedId(preset.id)}
              className={`flex h-11 w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                active
                  ? 'bg-[var(--v2-badge-warm-bg)]'
                  : 'hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)]'
              }`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className={`shrink-0 ${
                  active ? 'text-[var(--v2-word-orange)]' : 'text-[var(--v2-ink-faint)]'
                }`}
              >
                <path
                  d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium leading-4 text-[var(--v2-ink)]">
                  {preset.label}
                </span>
                <span className="block text-[10.5px] leading-3.5 text-[var(--v2-ink-faint)]">
                  {preset.detail}
                </span>
              </span>
            </button>
          )
        })}

        <div className="mx-2 my-1 h-px bg-[var(--v2-rule)]" />

        <div className="flex h-[38px] items-center gap-2.5 px-3 text-[12.5px] text-[var(--v2-ink)]">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="shrink-0 text-[var(--v2-ink-faint)]"
          >
            <path
              d="M4 5h16v15H4zM4 10h16M9 3v4M15 3v4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            />
          </svg>
          <span>Pick Date &amp; Time</span>
        </div>
      </div>
    </BentoTile>
  )
}

const BULK_ITEMS: readonly InboxQueueItem[] = INBOX_QUEUE_ITEMS.slice(1)

function BulkTile() {
  const [checkedIds, setCheckedIds] = useState<readonly string[]>([
    'tasca-menu',
    'ferry-pdf',
    'tram-route'
  ])

  const toggle = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  return (
    <BentoTile
      title="Work in batches."
      description="Select a few items, then file, tag, snooze or archive them at once."
    >
      <div className="v2-font-ui flex flex-col gap-2.5">
        <div className="v2-obj flex flex-col gap-0.5 p-1.5">
          {BULK_ITEMS.map((item) => {
            const checked = checkedIds.includes(item.id)
            return (
              <button
                key={item.id}
                type="button"
                aria-label={`Select ${item.title}`}
                aria-pressed={checked}
                onClick={() => toggle(item.id)}
                className={`flex h-[38px] w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  checked
                    ? 'bg-[var(--v2-surface-subtle)]'
                    : 'hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)]'
                }`}
              >
                <span
                  className={`flex size-4 shrink-0 items-center justify-center rounded-[5px] border ${
                    checked
                      ? 'border-[var(--v2-ink)] bg-[var(--v2-ink)] text-[var(--v2-ground)]'
                      : 'border-[var(--v2-rule-strong)]'
                  }`}
                >
                  {checked && (
                    <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        d="m5 12 5 5 9-10"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </span>
                <span
                  className={`flex size-6 shrink-0 items-center justify-center rounded-[7px] ${BADGE_ICON_BG[item.badgeTone]}`}
                >
                  <QueueIcon kind={item.kind} />
                </span>
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--v2-ink)]">
                  {item.title}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-[12px] bg-[var(--v2-ink)] py-1.5 pe-1.5 ps-3 text-[var(--v2-ground)] shadow-[var(--v2-obj-shadow)]">
          <span className="flex-1 text-[11.5px] opacity-75 tabular-nums">
            {checkedIds.length} selected
          </span>
          {['File', 'Tag', 'Snooze', 'Archive'].map((action) => (
            <span
              key={action}
              className="flex h-7 items-center rounded-[7px] bg-[color-mix(in_oklab,var(--v2-ground)_12%,transparent)] px-2 text-[11.5px] font-medium"
            >
              {action}
            </span>
          ))}
        </div>
      </div>
    </BentoTile>
  )
}

const HEATMAP_LEVEL_CLASSES: readonly string[] = [
  'bg-[var(--v2-surface-muted)]',
  'bg-[color-mix(in_oklab,var(--v2-accent)_22%,var(--v2-surface-muted))]',
  'bg-[color-mix(in_oklab,var(--v2-accent)_44%,var(--v2-surface-muted))]',
  'bg-[color-mix(in_oklab,var(--v2-accent)_70%,var(--v2-surface-muted))]',
  'bg-[var(--v2-accent)]'
]

function InsightsTile() {
  return (
    <BentoTile
      title="See your habits."
      description="When you capture, what you capture, and how much of it you file."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[var(--v2-ink)]">Capture Activity</span>
          <span className="text-[10.5px] text-[var(--v2-ink-faint)]">Peak: Sat 9–11</span>
        </div>

        <div className="grid grid-cols-10 gap-1" aria-label="10-week capture activity heatmap">
          {CAPTURE_HEATMAP_COLUMNS.map((col) => (
            <div key={col.id} className="flex flex-col gap-1">
              {col.cells.map((cell) => (
                <span
                  key={cell.id}
                  className={`aspect-square w-full rounded-[4px] ${HEATMAP_LEVEL_CLASSES[cell.level] ?? HEATMAP_LEVEL_CLASSES[0]}`}
                />
              ))}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-0.5 rounded-[10px] bg-[var(--v2-surface-subtle)] px-3 py-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              CAPTURED
            </span>
            <span className="text-[18px] font-semibold leading-[22px] text-[var(--v2-ink)] tabular-nums">
              42
            </span>
            <span className="text-[10.5px] text-[var(--v2-ink-soft)]">+9 this week</span>
          </div>
          <div className="flex flex-col gap-0.5 rounded-[10px] bg-[var(--v2-surface-subtle)] px-3 py-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              PROCESSED
            </span>
            <span className="text-[18px] font-semibold leading-[22px] text-[var(--v2-ink)] tabular-nums">
              35
            </span>
            <span className="text-[10.5px] text-[var(--v2-ink-soft)]">83% rate</span>
          </div>
        </div>
      </div>
    </BentoTile>
  )
}

export function InboxEmptyChapter() {
  return (
    <RailChapter id="inbox-empty">
      <ChapterHeading line1="Empty it on your terms." line2="Snooze, batch, look back." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        <SnoozeTile />
        <BulkTile />
        <InsightsTile />
      </div>
    </RailChapter>
  )
}
