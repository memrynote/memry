import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '../../components/V2Primitives'
import { AUGUST_CELLS } from './calendar-data'

const WEEKDAY_HEADERS = [
  ['Mon', 'M'],
  ['Tue', 'T'],
  ['Wed', 'W'],
  ['Thu', 'T'],
  ['Fri', 'F'],
  ['Sat', 'S'],
  ['Sun', 'S']
] as const

export function CalendarDetailsChapter() {
  const [aiDecision, setAiDecision] = useState<'pending' | 'allowed' | 'denied'>('pending')
  const [activeView, setActiveView] = useState<'Day' | 'Week' | 'Month' | 'Year'>('Month')

  return (
    <RailChapter id="details">
      <ChapterHeading line1="Day to year," line2="on your terms." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Views tile */}
        <BentoTile
          title="Day, week, month, year."
          description="Plus the timeline. Switch the view, keep the same dates and sources."
        >
          <div className="v2-obj overflow-hidden rounded-[16px] pt-3 text-start">
            <div className="flex items-center justify-between px-3 pb-2.5">
              <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                {activeView === 'Year' ? '2026' : 'August'}
              </span>
              <div className="inline-flex rounded-[7px] bg-[var(--v2-surface-muted)] p-0.5">
                {(['Day', 'Week', 'Month', 'Year'] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    onClick={() => setActiveView(view)}
                    className={`v2-font-ui cursor-pointer rounded-[5px] px-1.5 py-0.5 text-[10px] transition-colors ${
                      activeView === view
                        ? 'bg-[var(--v2-sheet)] font-semibold text-[var(--v2-ink)] shadow-xs'
                        : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                    }`}
                  >
                    {view}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-7 pb-1 text-center">
              {WEEKDAY_HEADERS.map(([dayName, letter]) => (
                <span key={dayName} className="v2-font-ui text-[9.5px] text-[var(--v2-ink-faint)]">
                  {letter}
                </span>
              ))}
            </div>

            <div className="grid grid-cols-7">
              {AUGUST_CELLS.map((cell) => (
                <div
                  key={`${cell.outside ? 'prev' : 'cur'}-${cell.day}`}
                  className={`flex h-9 flex-col items-center justify-start gap-1 border-t border-[var(--v2-rule)] pt-1 ${
                    activeView === 'Day' && cell.today
                      ? 'bg-[color-mix(in_oklab,var(--v2-accent)_12%,transparent)]'
                      : activeView === 'Week' && cell.day >= 3 && cell.day <= 9 && !cell.outside
                        ? 'bg-[color-mix(in_oklab,var(--v2-accent)_6%,transparent)]'
                        : ''
                  }`}
                >
                  <span
                    className={`v2-font-ui flex size-4.5 items-center justify-center rounded-full text-[10px] ${
                      cell.today
                        ? 'bg-[var(--v2-accent)] font-semibold text-white'
                        : cell.outside
                          ? 'text-[var(--v2-ink-faint)] opacity-50'
                          : 'text-[var(--v2-ink)]'
                    }`}
                  >
                    {cell.day}
                  </span>
                  {cell.dots && (
                    <span className="flex gap-0.5">
                      {cell.dots.map((color, dotIdx) => (
                        <span
                          // oxlint-disable-next-line react/no-array-index-key -- static colored dots per calendar cell
                          key={`${color}-${dotIdx}`}
                          style={{ backgroundColor: color }}
                          className="size-1 rounded-full"
                        />
                      ))}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </BentoTile>

        {/* AI asks first tile */}
        <BentoTile
          title="AI asks first."
          description="The agent reads a calendar only after you allow it, one service at a time."
        >
          <div className="v2-obj flex flex-col gap-3 rounded-[16px] p-5 text-start">
            <span className="flex size-8.5 items-center justify-center rounded-[10px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-accent)]">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
            </span>

            <p className="v2-font-ui text-[14px] font-semibold leading-5 text-[var(--v2-ink)]">
              Let AI read your Google Calendar events?
            </p>
            <p className="v2-font-ui text-[12px] leading-[1.5] text-[var(--v2-ink-soft)]">
              You’ll keep seeing your Google events in memrynote either way. This only decides
              whether the AI agent can read them.
            </p>

            {aiDecision === 'pending' ? (
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setAiDecision('denied')}
                  className="v2-font-ui flex h-8 flex-1 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--v2-rule-strong)] text-[12px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-surface-muted)]"
                >
                  Don’t allow
                </button>
                <button
                  type="button"
                  onClick={() => setAiDecision('allowed')}
                  className="v2-font-ui flex h-8 flex-1 cursor-pointer items-center justify-center rounded-[8px] bg-[var(--v2-ink)] text-[12px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90"
                >
                  Allow
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-[8px] bg-[var(--v2-surface-subtle)] px-3 py-2 ring-1 ring-[var(--v2-rule)]">
                <span className="v2-font-ui text-[11.5px] font-medium text-[var(--v2-ink)]">
                  {aiDecision === 'allowed'
                    ? 'Allowed for Google Calendar'
                    : 'Blocked · AI cannot read events'}
                </span>
                <button
                  type="button"
                  onClick={() => setAiDecision('pending')}
                  className="v2-font-ui cursor-pointer text-[11px] font-medium text-[var(--v2-accent)] underline underline-offset-2"
                >
                  Reset
                </button>
              </div>
            )}
          </div>
        </BentoTile>

        {/* Events join projects tile */}
        <BentoTile
          title="Events join projects."
          description="Put an event in a project and it sits in the hub next to its tasks and notes."
        >
          <div className="v2-obj flex flex-col rounded-[16px] p-4 text-start">
            <span className="v2-font-ui pb-1.5 text-[10.5px] font-semibold tracking-[0.06em] text-[var(--v2-ink-faint)]">
              EDIT CALENDAR EVENT
            </span>
            <p className="v2-font-ui pb-2.5 text-[15px] font-semibold text-[var(--v2-ink)]">
              Dinner with Mina
            </p>

            {[
              { label: 'Start', value: 'Fri, Aug 7 · 8:00 PM' },
              { label: 'End', value: 'Fri, Aug 7 · 9:00 PM' }
            ].map((row) => (
              <div
                key={row.label}
                className="flex h-8.5 items-center gap-2.5 border-t border-[var(--v2-rule)]"
              >
                <span className="v2-font-ui w-16 shrink-0 text-[11.5px] text-[var(--v2-ink-faint)]">
                  {row.label}
                </span>
                <span className="v2-font-ui text-[12px] text-[var(--v2-ink)]">{row.value}</span>
              </div>
            ))}

            <div className="flex h-8.5 items-center gap-2.5 border-t border-[var(--v2-rule)]">
              <span className="v2-font-ui w-16 shrink-0 text-[11.5px] text-[var(--v2-ink-faint)]">
                Calendar
              </span>
              <span className="v2-font-ui inline-flex items-center gap-1.5 text-[12px] text-[var(--v2-ink)]">
                <span className="size-[7px] rounded-[2px] bg-[#8E6CC8]" />
                Personal · Google
              </span>
            </div>

            <div className="flex h-8.5 items-center gap-2.5 border-t border-[var(--v2-rule)]">
              <span className="v2-font-ui w-16 shrink-0 text-[11.5px] text-[var(--v2-ink-faint)]">
                Project
              </span>
              <span
                className="v2-feature-badge inline-flex items-center gap-1.5"
                data-badge-tone="sky"
              >
                <span className="size-[7px] rounded-[2px] bg-[#0EA5E9]" />
                Lisbon Weekend
              </span>
            </div>

            <div className="flex h-8.5 items-center gap-2.5 border-t border-[var(--v2-rule)]">
              <span className="v2-font-ui w-16 shrink-0 text-[11.5px] text-[var(--v2-ink-faint)]">
                Notes
              </span>
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                Table by the window
              </span>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}
