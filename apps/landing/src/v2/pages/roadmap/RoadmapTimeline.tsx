import {
  ACTIVE_ITEMS,
  MAX_TIMELINE_COUNT,
  PLANNED_ITEMS,
  TIMELINE_BARS,
  TOTAL_LAUNCHED
} from './roadmap-data'

const BUILDING_SHORT_LABELS = ['Tauri desktop', 'iPad and Android', 'iPad handwriting'] as const

const PLANNED_SHORT_LABELS = ['Publish', 'Collaboration', 'Self-hosted sync'] as const

export function RoadmapTimeline({ onJumpToMonth }: { onJumpToMonth: (groupId: string) => void }) {
  const remainingPlanned = Math.max(PLANNED_ITEMS.length - PLANNED_SHORT_LABELS.length, 0)

  return (
    <section
      aria-label="Shipping timeline"
      className="mx-auto w-full max-w-[1080px] px-5 pb-14 pt-6 sm:px-8 sm:pb-16 lg:px-6"
    >
      <div className="flex flex-col gap-6 rounded-[28px] bg-[var(--v2-tile)] p-5 sm:p-7 lg:flex-row lg:items-end lg:gap-0">
        {/* Shipped bar chart */}
        <div className="flex flex-col gap-3.5 lg:flex-[1.95]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="size-2 shrink-0 rounded-full bg-[var(--v2-green)]" />
              <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-badge-sage-fg)]">
                Shipped · {TOTAL_LAUNCHED}
              </span>
            </div>
            <span className="text-[12px] text-[var(--v2-ink-faint)] lg:hidden">
              Dec ’25 – Dec ’26
            </span>
          </div>

          <div className="flex items-end justify-between gap-1 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {TIMELINE_BARS.map((bar) => {
              const barHeightPx =
                bar.count === 0
                  ? 2
                  : Math.max(12, Math.round((bar.count / MAX_TIMELINE_COUNT) * 144))
              const hasMilestone = Boolean(bar.milestone)
              const barColor =
                bar.count === 0
                  ? 'bg-[var(--v2-rule-strong)]'
                  : hasMilestone
                    ? 'bg-[var(--v2-green)]'
                    : 'bg-[color-mix(in_oklab,var(--v2-green)_42%,var(--v2-tile))]'

              const content = (
                <div className="flex min-w-[36px] flex-1 flex-col items-center gap-2 sm:min-w-[44px]">
                  <div className="flex h-[188px] flex-col items-center justify-end gap-1.5 sm:h-[208px]">
                    {bar.milestone && (
                      <div className="hidden flex-col items-center lg:flex">
                        <span className="whitespace-nowrap text-[11.5px] font-semibold leading-4 text-[var(--v2-ink)]">
                          {bar.milestone}
                        </span>
                        <span
                          aria-hidden="true"
                          className="mt-0.5 w-px bg-[var(--v2-rule-strong)]"
                          style={{ height: `${Math.max(12, 162 - barHeightPx)}px` }}
                        />
                      </div>
                    )}
                    <span className="text-[11.5px] leading-4 tabular-nums text-[var(--v2-ink-soft)]">
                      {bar.count > 0 ? bar.count : '–'}
                    </span>
                    <div
                      className={`w-5.5 rounded-t-[5px] rounded-b-[2px] transition-opacity sm:w-7 ${barColor} ${
                        bar.id ? 'group-hover:opacity-85' : ''
                      }`}
                      style={{ height: `${barHeightPx}px` }}
                    />
                  </div>
                  <div className="flex items-baseline gap-0.5 text-[12px] leading-4 sm:text-[12.5px]">
                    <span className="font-medium text-[var(--v2-ink)]">{bar.month}</span>
                    {bar.year && (
                      <span className="hidden text-[10.5px] text-[var(--v2-ink-faint)] sm:inline">
                        {bar.year}
                      </span>
                    )}
                  </div>
                </div>
              )

              if (!bar.id) {
                return <div key={`${bar.month}-${bar.year ?? ''}`}>{content}</div>
              }

              return (
                <button
                  key={bar.id}
                  type="button"
                  onClick={() => onJumpToMonth(bar.id!)}
                  aria-label={`${bar.month} ${bar.year ?? '2026'}: ${bar.count} shipped items`}
                  className="group flex flex-1 cursor-pointer justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  {content}
                </button>
              )
            })}
          </div>
        </div>

        {/* Desktop NOW vertical divider */}
        <div
          aria-hidden="true"
          className="hidden w-12 shrink-0 flex-col items-center gap-1.5 self-stretch lg:flex"
        >
          <span className="inline-flex h-5.5 items-center rounded-[6px] bg-[var(--v2-accent)] px-2 text-[11px] font-bold tracking-[0.06em] text-[#141210]">
            NOW
          </span>
          <span className="w-0.5 flex-1 rounded-full bg-[var(--v2-accent)]" />
        </div>

        {/* Building + Planned blocks */}
        <div className="flex flex-1 flex-col gap-3 self-stretch lg:ps-3">
          <div className="grid flex-1 grid-cols-2 gap-2.5">
            {/* Building */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-full bg-[var(--v2-accent)]" />
                <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-accent-warm)]">
                  Building · {ACTIVE_ITEMS.length}
                </span>
              </div>
              <div
                className="flex flex-1 flex-col justify-end gap-1.5 rounded-[12px] border border-[var(--v2-badge-warm-border)] p-3 text-start"
                style={{
                  backgroundImage:
                    'repeating-linear-gradient(135deg, color-mix(in oklab, var(--v2-accent) 14%, var(--v2-sheet)) 0px, color-mix(in oklab, var(--v2-accent) 14%, var(--v2-sheet)) 8px, color-mix(in oklab, var(--v2-accent) 6%, var(--v2-sheet)) 8px, color-mix(in oklab, var(--v2-accent) 6%, var(--v2-sheet)) 16px)'
                }}
              >
                {BUILDING_SHORT_LABELS.map((label) => (
                  <span
                    key={label}
                    className="text-[12.5px] font-medium leading-4 text-[var(--v2-badge-warm-fg)]"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>

            {/* Planned */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-full border-[1.5px] border-[var(--v2-ink-faint)]" />
                <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-soft)]">
                  Planned · {PLANNED_ITEMS.length}
                </span>
              </div>
              <div className="flex flex-1 flex-col justify-end gap-1.5 rounded-[12px] border-[1.5px] border-dashed border-[var(--v2-rule-strong)] p-3 text-start">
                {PLANNED_SHORT_LABELS.map((label) => (
                  <span
                    key={label}
                    className="text-[12.5px] font-medium leading-4 text-[var(--v2-ink-soft)]"
                  >
                    {label}
                  </span>
                ))}
                {remainingPlanned > 0 && (
                  <span className="text-[12.5px] font-medium leading-4 text-[var(--v2-ink-faint)]">
                    +{remainingPlanned} more
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-start text-[12.5px] font-medium text-[var(--v2-ink-soft)]">
            <span>In progress</span>
            <span>After that</span>
          </div>
        </div>
      </div>
    </section>
  )
}
