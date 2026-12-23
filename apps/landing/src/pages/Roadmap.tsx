import { useState } from 'react'
import { Link } from 'react-router'
import { ChevronDown } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { GITHUB_URL } from '@/lib/constants'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { RailChapter } from '@/v2/components/V2Primitives'
import {
  ACTIVE_ITEMS,
  LAUNCHED_GROUPS,
  PLANNED_ITEMS,
  TOTAL_LAUNCHED,
  type LaunchedGroup
} from '@/v2/pages/roadmap/roadmap-data'
import { RoadmapTimeline } from '@/v2/pages/roadmap/RoadmapTimeline'

export function RoadmapPage() {
  const [expandedMonths, setExpandedMonths] = useState<ReadonlySet<string>>(
    () => new Set([LAUNCHED_GROUPS[0].id])
  )

  const toggleMonth = (id: string) => {
    setExpandedMonths((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  const handleJumpToMonth = (id: string) => {
    setExpandedMonths((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    if (typeof document === 'undefined') return
    const el = document.getElementById(`shipped-${id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const midpoint = Math.ceil(PLANNED_ITEMS.length / 2)
  const plannedLeft = PLANNED_ITEMS.slice(0, midpoint)
  const plannedRight = PLANNED_ITEMS.slice(midpoint)

  return (
    <>
      <PageHead page="roadmap" />
      <V2PageShell>
        <V2PageHero
          compact
          line1="What shipped."
          line2="What’s next."
          subtitle={`${TOTAL_LAUNCHED} things shipped in a year. Here’s what we’re building now, and what comes after it.`}
        />

        <RoadmapTimeline onJumpToMonth={handleJumpToMonth} />

        {/* Ch · Next: Building now + Planned */}
        <section className="mx-auto w-full max-w-[1080px] px-5 pb-20 sm:px-8 sm:pb-24 lg:px-6">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1.04fr]">
            {/* Building now */}
            <article className="flex flex-col gap-6 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
              <h2 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
                Building now.{' '}
                <span className="text-[var(--v2-ink-soft)]">
                  Three things in progress. We give dates once they’re close.
                </span>
              </h2>

              <ul className="flex flex-col gap-2.5">
                {ACTIVE_ITEMS.map((item) => (
                  <li
                    key={item.title}
                    className="flex items-start gap-3 rounded-[14px] bg-[var(--v2-sheet)] px-4 py-3.5 shadow-[0_1px_2px_rgb(20_18_16/0.05)]"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 size-2.5 shrink-0 rounded-full bg-[var(--v2-accent)] shadow-[0_0_0_4px_color-mix(in_oklab,var(--v2-accent)_22%,transparent)]"
                    />
                    <div className="flex flex-col gap-1">
                      <span className="text-[15.5px] font-semibold leading-5.5 text-[var(--v2-ink)]">
                        {item.title}
                      </span>
                      {item.caption && (
                        <span className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">
                          {item.caption}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </article>

            {/* Planned */}
            <article className="flex flex-col gap-5 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
              <h2 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
                Planned.{' '}
                <span className="text-[var(--v2-ink-soft)]">
                  In no set order. Tell us which one matters to you.
                </span>
              </h2>

              <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2">
                {[
                  { id: 'left', items: plannedLeft },
                  { id: 'right', items: plannedRight }
                ].map((column) => (
                  <ul key={column.id} className="flex flex-col">
                    {column.items.map((item) => (
                      <li
                        key={item.title}
                        className="flex items-start gap-2.5 border-t border-[var(--v2-rule)] py-3"
                      >
                        <span
                          aria-hidden="true"
                          className="mt-1.5 size-2.25 shrink-0 rounded-full border-[1.5px] border-[var(--v2-ink-faint)]"
                        />
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[14.5px] font-medium leading-5 text-[var(--v2-ink)]">
                            {item.title}
                          </span>
                          {item.caption && (
                            <span className="text-[13px] leading-4.5 text-[var(--v2-ink-soft)]">
                              {item.caption}
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                ))}
              </div>
            </article>
          </div>
        </section>

        {/* Ch · Shipped log */}
        <RailChapter id="shipped" bodyClassName="px-5 sm:px-8 lg:px-12 py-16 sm:py-22">
          <div className="flex w-full max-w-[1030px] flex-col gap-7">
            <div className="flex flex-col justify-between gap-2 text-start md:flex-row md:items-baseline">
              <h2 className="text-[clamp(1.75rem,3.2vw,2.5rem)] font-semibold leading-[1.1] tracking-[-0.04em]">
                <span className="text-[var(--v2-ink)]">Shipped, </span>
                <span className="v2-two">month by month.</span>
              </h2>
              <p className="text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)] md:text-end">
                Open a month for the full list. Every release has notes in the{' '}
                <Link
                  to="/changelog"
                  className="font-medium text-[var(--v2-accent-warm)] underline-offset-2 hover:underline"
                >
                  changelog
                </Link>
                .
              </p>
            </div>

            <div className="border-b border-[var(--v2-rule)]">
              {LAUNCHED_GROUPS.map((group, idx) => (
                <ShippedMonthRow
                  key={group.id}
                  group={group}
                  isLatest={idx === 0}
                  isOpen={expandedMonths.has(group.id)}
                  onToggle={() => toggleMonth(group.id)}
                />
              ))}
            </div>
          </div>
        </RailChapter>

        {/* Ch · Ask */}
        <section className="mx-auto w-full max-w-[1080px] px-5 pb-20 pt-2 sm:px-8 sm:pb-24 lg:px-6">
          <div className="flex flex-col items-start justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-6 py-7 text-start sm:flex-row sm:items-center sm:px-8">
            <div className="flex flex-col gap-1">
              <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.02em] text-[var(--v2-ink)]">
                Missing something?
              </h2>
              <p className="text-[14.5px] leading-5 text-[var(--v2-ink-soft)]">
                Requests from people who use memrynote every day shape this list.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                to="/changelog"
                className="inline-flex h-11 items-center justify-center rounded-[11px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-4.5 text-[14.5px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-paper)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Read the changelog
              </Link>
              <a
                href={`${GITHUB_URL}/issues`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-11 items-center justify-center rounded-[11px] bg-[var(--v2-ink)] px-4.5 text-[14.5px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Request a feature
              </a>
            </div>
          </div>
        </section>
      </V2PageShell>
    </>
  )
}

function ShippedMonthRow({
  group,
  isLatest,
  isOpen,
  onToggle
}: {
  group: LaunchedGroup
  isLatest: boolean
  isOpen: boolean
  onToggle: () => void
}) {
  const panelId = `shipped-panel-${group.id}`
  const previewTitles = group.items.slice(0, 3).map((item) => item.title)
  const remainingCount = Math.max(group.items.length - previewTitles.length, 0)

  return (
    <div id={`shipped-${group.id}`} className="scroll-mt-24 border-t border-[var(--v2-rule)]">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex w-full cursor-pointer flex-col gap-2 py-4 text-start transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_2%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] md:flex-row md:items-center md:gap-6"
      >
        <div className="flex items-center justify-between gap-3 md:w-[210px] md:shrink-0 md:justify-start">
          <span className="flex items-center gap-2.5">
            <span className="text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">
              {group.period}
            </span>
            {isLatest && (
              <span className="inline-flex h-5 items-center rounded-[6px] bg-[var(--v2-badge-sage-bg)] px-1.75 text-[11px] font-semibold text-[var(--v2-badge-sage-fg)]">
                Latest
              </span>
            )}
          </span>
          <span className="flex items-center gap-2 md:hidden">
            <span className="text-[13px] tabular-nums text-[var(--v2-ink-faint)]">
              {group.items.length}
            </span>
            <ChevronDown
              className={`size-4 text-[var(--v2-ink-faint)] transition-transform duration-200 ${
                isOpen ? 'rotate-180' : ''
              }`}
              aria-hidden="true"
            />
          </span>
        </div>

        <span className="hidden w-9 shrink-0 text-[14px] tabular-nums text-[var(--v2-ink-faint)] md:inline-block">
          {group.items.length}
        </span>

        <span className="min-w-0 flex-1 text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)]">
          {previewTitles.map((title, idx) => (
            <span key={title}>
              {idx > 0 && (
                <span aria-hidden="true" className="mx-1.5 text-[var(--v2-ink-faint)]">
                  ·
                </span>
              )}
              <span>{title}</span>
            </span>
          ))}
          {remainingCount > 0 && (
            <>
              <span aria-hidden="true" className="mx-1.5 text-[var(--v2-ink-faint)]">
                ·
              </span>
              <span className="font-medium text-[var(--v2-accent-warm)]">
                +{remainingCount} more
              </span>
            </>
          )}
        </span>

        <ChevronDown
          className={`hidden size-4 shrink-0 text-[var(--v2-ink-faint)] transition-transform duration-200 md:block ${
            isOpen ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <ul
          id={panelId}
          className="mb-4 mt-1 flex flex-col divide-y divide-[var(--v2-rule)] rounded-[16px] bg-[var(--v2-tile)] px-5 py-2 md:ms-[234px]"
        >
          {group.items.map((item) => (
            <li key={item.title} className="flex flex-col gap-1 py-3.5 text-start">
              <span className="text-[15px] font-medium leading-5.5 text-[var(--v2-ink)]">
                {item.title}
              </span>
              {item.caption && (
                <span className="text-[13.5px] leading-5 text-[var(--v2-ink-soft)]">
                  {item.caption}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
