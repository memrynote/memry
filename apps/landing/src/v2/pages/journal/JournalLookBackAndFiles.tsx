import { useState, type PointerEvent } from 'react'
import { SLEEP_CHART_VALUES } from '@/v2/data/landing-v2-data'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { DATE_FORMAT_PRESETS, JOURNAL_CONNECTIONS, ON_THIS_DAY_ENTRIES } from './journal-data'

function OnThisDayTile() {
  return (
    <BentoTile title="On this day." description="The same date, one, two and three years back.">
      <div className="v2-otd-stack flex flex-col gap-2.5">
        {ON_THIS_DAY_ENTRIES.map((card) => (
          <div
            key={card.id}
            className={`v2-otd-card v2-obj ${card.cardClass} ${card.opacityClass} flex flex-col gap-1.5 !rounded-[14px] px-4 py-3.5`}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="v2-font-ui text-[12px] font-semibold leading-4 text-[var(--v2-ink)]">
                {card.date}
              </span>
              <span className="v2-font-ui text-[11px] leading-3.5 text-[var(--v2-word-orange)]">
                {card.age}
              </span>
            </div>
            <p className="v2-font-ui text-[12.5px] leading-[19px] text-[var(--v2-ink-soft)]">
              {card.excerpt}
            </p>
          </div>
        ))}
      </div>
    </BentoTile>
  )
}

function ConnectionsTile() {
  return (
    <BentoTile
      title="Connections."
      description="With local AI on, past entries that read like today, ranked by match."
    >
      <div className="v2-obj v2-font-ui flex flex-col px-1 py-1.5">
        {JOURNAL_CONNECTIONS.map((entry, idx) => (
          <div
            key={entry.id}
            className={`flex h-12 items-center gap-2.5 px-3 ${
              idx > 0 ? 'border-t border-[var(--v2-rule)]' : ''
            }`}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-medium leading-4 text-[var(--v2-ink)]">
                {entry.title}
              </p>
              <p className="text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">{entry.date}</p>
            </div>
            <span
              className={`inline-flex h-[22px] shrink-0 items-center rounded-full px-2 text-[11px] font-semibold ${
                entry.featured
                  ? 'bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]'
                  : 'bg-[var(--v2-surface-muted)] text-[var(--v2-ink-soft)]'
              }`}
            >
              {entry.score}
            </span>
          </div>
        ))}

        <div className="flex h-[30px] items-center gap-1.5 px-3 text-[var(--v2-ink-faint)]">
          <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
            <rect
              x="4"
              y="11"
              width="16"
              height="10"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
          <span className="text-[11px] leading-3.5">Local embeddings, nothing uploaded</span>
        </div>
      </div>
    </BentoTile>
  )
}

const COMPACT_BAR_WIDTH = 5.6
const COMPACT_BAR_STEP = (256 - COMPACT_BAR_WIDTH) / (SLEEP_CHART_VALUES.length - 1)

function TrackAnythingTile() {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)

  const handlePointer = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const idx = Math.floor(((event.clientX - rect.left) / rect.width) * SLEEP_CHART_VALUES.length)
    if (idx >= 0 && idx < SLEEP_CHART_VALUES.length) setHoveredIndex(idx)
  }

  const hovered = hoveredIndex === null ? null : (SLEEP_CHART_VALUES[hoveredIndex] ?? null)

  return (
    <BentoTile
      title="Track anything."
      description="A Chart block plots a property you log each day: sleep, mood, pages read."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-3.5 px-5 py-4.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-[14px] font-semibold leading-[18px] text-[var(--v2-ink)]">
              Sleep
            </span>
            <span className="text-[11.5px] leading-4 text-[var(--v2-ink-faint)]">
              last 30 days · property “sleep”
            </span>
          </div>
          <div className="flex items-baseline gap-1">
            <span className="text-[22px] font-bold leading-7 text-[var(--v2-ink)] tabular-nums">
              {hovered ? hovered.hours.toFixed(1) : '7.3'}
            </span>
            <span className="text-[11.5px] leading-4 text-[var(--v2-ink-faint)]">
              {hovered ? hovered.day : 'h avg'}
            </span>
          </div>
        </div>

        <svg
          viewBox="0 0 256 154"
          aria-label="Sleep hours logged over the last 30 days, averaging 7.3 hours"
          onPointerDown={handlePointer}
          onPointerMove={handlePointer}
          onPointerLeave={() => setHoveredIndex(null)}
          className="block h-auto w-full cursor-crosshair touch-pan-y"
        >
          <title>Sleep hours logged over the last 30 days, averaging 7.3 hours</title>
          {SLEEP_CHART_VALUES.map((entry, idx) => {
            const height = Math.round((entry.hours - 3.7) * 30)
            const y = 154 - height
            const x = Number((idx * COMPACT_BAR_STEP).toFixed(2))
            const isLast = idx === SLEEP_CHART_VALUES.length - 1
            const isLit = hoveredIndex === idx || (hoveredIndex === null && isLast)
            return (
              <rect
                key={entry.day}
                x={x}
                y={y}
                width={COMPACT_BAR_WIDTH}
                height={height}
                rx="1.5"
                fill={
                  isLit
                    ? 'var(--v2-accent)'
                    : 'color-mix(in oklab, var(--v2-accent) 42%, transparent)'
                }
              />
            )
          })}
          <line
            x1="0"
            y1="54"
            x2="256"
            y2="54"
            stroke="var(--v2-ink)"
            strokeDasharray="3 3"
            opacity="0.3"
          />
        </svg>

        <div className="flex justify-between text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
          <span>Jul 9</span>
          <span>Jul 24</span>
          <span>Aug 7</span>
        </div>
      </div>
    </BentoTile>
  )
}

export function JournalLookBackChapter() {
  return (
    <RailChapter id="journal-look-back">
      <ChapterHeading line1="Look back" line2="without digging." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        <OnThisDayTile />
        <ConnectionsTile />
        <TrackAnythingTile />
      </div>
    </RailChapter>
  )
}

function MarkdownFileTile() {
  const [presetIdx, setPresetIdx] = useState(0)
  const preset = DATE_FORMAT_PRESETS[presetIdx] ?? DATE_FORMAT_PRESETS[0]

  return (
    <BentoTile
      title="A Markdown file per day."
      description="Open it in any editor. Change the date format and memrynote renames the files to match."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
              <path
                d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
                fill="#5B9BD5"
              />
            </svg>
            <span className="truncate text-[var(--v2-ink-faint)]">{preset.folderPath}</span>
            <span className="shrink-0 font-semibold text-[var(--v2-ink)]">{preset.fileName}</span>
          </div>
          <span className="shrink-0 text-[11px] text-[var(--v2-ink-faint)]">2 KB</span>
        </div>

        <pre className="v2-font-mono overflow-x-auto px-4.5 py-3.5 text-[12px] leading-[19px] text-[var(--v2-ink-soft)]">
          <code>
            <span className="text-[var(--v2-ink-faint)]">---</span>
            {'\n'}
            <span className="text-[var(--v2-word-violet)]">tags:</span> [daily, travel]
            {'\n'}
            <span className="text-[var(--v2-word-violet)]">sleep:</span> 6.5
            {'\n'}
            <span className="text-[var(--v2-ink-faint)]">---</span>
            {'\n\n'}
            <span className="text-[var(--v2-word-orange)]"># </span>
            <span className="font-semibold text-[var(--v2-ink)]">Friday, August 7</span>
            {'\n\n'}
            {'First morning in Lisbon. Slept badly,\nwalked it off along the river.\n\n'}
            <span className="text-[var(--v2-word-orange)]">## </span>
            <span className="font-semibold text-[var(--v2-ink)]">Schedule</span>
            {'\n- 09:00 Coffee at the kiosk from '}
            <span className="text-[var(--v2-word-orange)]">[[Lisbon Notes]]</span>
          </code>
        </pre>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--v2-rule)] px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="text-[11.5px] text-[var(--v2-ink-faint)]">Date format</span>
            <button
              type="button"
              onClick={() => setPresetIdx((prev) => (prev + 1) % DATE_FORMAT_PRESETS.length)}
              className="v2-font-mono cursor-pointer rounded-[6px] bg-[var(--v2-surface-muted)] px-2 py-1 text-[11px] text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-rule)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              {preset.format}
            </button>
          </div>
          <span className="text-[11px] text-[var(--v2-ink-faint)]">Click to preview</span>
        </div>
      </div>
    </BentoTile>
  )
}

function EncryptedSyncTile() {
  return (
    <BentoTile
      title="Encrypted before it syncs."
      description="Each entry is sealed on your device. The server stores ciphertext and never holds your keys."
    >
      <div className="v2-obj v2-font-ui flex flex-col justify-center p-4.5">
        <div className="flex flex-col gap-2.5 rounded-[12px] border border-[var(--v2-rule)] px-4 py-3.5">
          <div className="flex items-center gap-1.5">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="shrink-0 text-[var(--v2-word-orange)]"
            >
              <rect
                x="3"
                y="4"
                width="18"
                height="12"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M2 20h20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              ON YOUR DEVICE
            </span>
          </div>
          <p className="text-[13px] leading-5 text-[var(--v2-ink)]">
            Aug 7, 2024. Mina’s birthday. We got lost in Alfama and found the sardine place.
          </p>
        </div>

        <div className="flex h-[62px] items-center gap-2.5 ps-5.5">
          <span
            aria-hidden="true"
            className="h-full w-px shrink-0 border-s border-dashed border-[var(--v2-rule-strong)]"
          />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--v2-badge-warm-fg)]">
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
              <rect
                x="4"
                y="11"
                width="16"
                height="10"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M8 11V7a4 4 0 0 1 8 0v4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>XChaCha20-Poly1305 · key from your recovery phrase</span>
          </span>
        </div>

        <div className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--v2-surface-subtle)] px-4 py-3.5">
          <div className="flex items-center gap-1.5">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="shrink-0 text-[var(--v2-ink-faint)]"
            >
              <rect
                x="3"
                y="4"
                width="18"
                height="7"
                rx="1.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect
                x="3"
                y="13"
                width="18"
                height="7"
                rx="1.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              WHAT THE SERVER STORES
            </span>
          </div>
          <p className="v2-font-mono break-all text-[11.5px] leading-[18px] text-[var(--v2-ink-soft)]">
            x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa·c3Jd·Rv8L·pX2e·0fQs
          </p>
        </div>
      </div>
    </BentoTile>
  )
}

export function JournalFilesChapter() {
  return (
    <RailChapter id="journal-files">
      <ChapterHeading line1="Plain files," line2="sealed when they sync." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-2">
        <MarkdownFileTile />
        <EncryptedSyncTile />
      </div>
    </RailChapter>
  )
}
