import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Map as MapIcon } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { GITHUB_URL } from '@/lib/constants'
import { V2PageShell } from '@/v2/components/V2PageShell'
import {
  ACTIVE_ITEMS,
  LAUNCHED_GROUPS,
  PLANNED_ITEMS,
  TOTAL_LAUNCHED,
  resolveRoadmapChangelogHref,
  type LaunchedGroup
} from '@/v2/pages/roadmap/roadmap-data'

type RoadmapFilter = 'all' | 'building' | 'planned' | 'shipped'
type SpineVariant = 'planned' | 'building' | 'shipped'

const INITIAL_VISIBLE_MONTHS = 3
const INITIAL_ITEMS_PER_MONTH = 3

function formatGroupVersion(id: string): string {
  return `v${id.replace('-', '.')}`
}

export function RoadmapPage() {
  const [filter, setFilter] = useState<RoadmapFilter>('all')
  const [showAllMonths, setShowAllMonths] = useState(false)
  const [expandedMonths, setExpandedMonths] = useState<ReadonlySet<string>>(() => new Set())

  const toggleMonthItems = (id: string) => {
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

  const showPlanned = filter === 'all' || filter === 'planned'
  const showBuilding = filter === 'all' || filter === 'building'
  const showShipped = filter === 'all' || filter === 'shipped'

  const visibleGroups =
    showAllMonths || filter === 'shipped'
      ? LAUNCHED_GROUPS
      : LAUNCHED_GROUPS.slice(0, INITIAL_VISIBLE_MONTHS)
  const hiddenGroups =
    showAllMonths || filter === 'shipped' ? [] : LAUNCHED_GROUPS.slice(INITIAL_VISIBLE_MONTHS)
  const hiddenItemCount = hiddenGroups.reduce((sum, group) => sum + group.items.length, 0)

  return (
    <>
      <PageHead page="roadmap" />
      <V2PageShell>
        {/* Dual-Rail Hero */}
        <header className="relative flex flex-col gap-4.5 overflow-hidden px-5 pt-12 pb-10 text-start sm:px-8 lg:px-14 lg:pt-16 lg:pb-13">
          <div
            aria-hidden="true"
            className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[24rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
          />
          <div
            aria-hidden="true"
            style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
            className="pointer-events-none absolute start-1/2 top-[-14rem] h-[30rem] w-[54rem] -translate-x-1/2 rtl:translate-x-1/2"
          />

          <div className="relative z-10 flex items-center gap-2">
            <MapIcon
              className="size-3.75 shrink-0 text-[var(--v2-accent)]"
              strokeWidth={2}
              aria-hidden="true"
            />
            <span className="text-[13.5px] font-semibold leading-4.5 tracking-[-0.01em] text-[var(--v2-accent)]">
              Roadmap
            </span>
          </div>

          <div className="relative z-10 flex flex-col gap-6 md:flex-row md:items-end md:justify-between md:gap-10">
            <div className="flex max-w-[640px] flex-col gap-3">
              <h1 className="text-[34px] font-semibold leading-[1.09] tracking-[-0.038em] text-[var(--v2-ink)] sm:text-[42px] lg:text-[46px]">
                Where memrynote <span className="v2-two">is headed.</span>
              </h1>
              <p className="text-[15.5px] leading-[1.58] tracking-[-0.01em] text-[var(--v2-ink-soft)] sm:text-[16.5px]">
                See what we’re building right now, what’s queued next, and everything shipped so
                far.
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-6 pb-1.5">
              <div className="flex flex-col gap-0.5">
                <span className="v2-font-mono text-[20px] font-semibold leading-6 tracking-[-0.02em] tabular-nums text-[var(--v2-accent)]">
                  {ACTIVE_ITEMS.length}
                </span>
                <span className="text-[12px] font-medium leading-4 text-[var(--v2-ink-soft)]">
                  In progress
                </span>
              </div>
              <span aria-hidden="true" className="h-7 w-px shrink-0 bg-[var(--v2-rule)]" />
              <div className="flex flex-col gap-0.5">
                <span className="v2-font-mono text-[20px] font-semibold leading-6 tracking-[-0.02em] tabular-nums text-[var(--v2-ink)]">
                  {PLANNED_ITEMS.length}
                </span>
                <span className="text-[12px] font-medium leading-4 text-[var(--v2-ink-soft)]">
                  Planned
                </span>
              </div>
              <span aria-hidden="true" className="h-7 w-px shrink-0 bg-[var(--v2-rule)]" />
              <div className="flex flex-col gap-0.5">
                <span className="v2-font-mono text-[20px] font-semibold leading-6 tracking-[-0.02em] tabular-nums text-[var(--v2-badge-sage-fg)]">
                  {TOTAL_LAUNCHED}
                </span>
                <span className="text-[12px] font-medium leading-4 text-[var(--v2-ink-soft)]">
                  Shipped
                </span>
              </div>
            </div>
          </div>
        </header>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[var(--v2-rule)] px-5 py-3.5 sm:px-8 lg:px-14">
          <fieldset
            aria-label="Filter roadmap"
            className="m-0 flex flex-wrap items-center gap-2 border-0 p-0"
          >
            <FilterPill active={filter === 'all'} label="All" onClick={() => setFilter('all')} />
            <FilterPill
              active={filter === 'building'}
              label="Building"
              count={ACTIVE_ITEMS.length}
              indicator="building"
              onClick={() => setFilter('building')}
            />
            <FilterPill
              active={filter === 'planned'}
              label="Planned"
              count={PLANNED_ITEMS.length}
              indicator="planned"
              onClick={() => setFilter('planned')}
            />
            <FilterPill
              active={filter === 'shipped'}
              label="Shipped"
              count={TOTAL_LAUNCHED}
              indicator="shipped"
              onClick={() => setFilter('shipped')}
            />
          </fieldset>

          <div className="flex items-center gap-4">
            <Link
              to="/changelog"
              className="inline-flex items-center gap-1 text-[13px] font-medium leading-4.5 text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <span>Changelog</span>
              <span aria-hidden="true">↗</span>
            </Link>
            <a
              href={`${GITHUB_URL}/issues`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[13px] font-semibold leading-4.5 text-[var(--v2-accent)] transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <span>Request a feature</span>
              <span aria-hidden="true">→</span>
            </a>
          </div>
        </div>

        {/* Unified Vertical Spine */}
        <section
          aria-label="Roadmap timeline"
          className="flex flex-col px-5 pt-8 pb-14 text-start sm:px-8 lg:px-14 lg:pt-10 lg:pb-16"
        >
          {showPlanned && (
            <SpineRow
              variant="planned"
              isLast={!showBuilding && !showShipped}
              meta={
                <div className="flex flex-col gap-1">
                  <span className="v2-font-mono text-[11px] font-medium leading-4 tracking-[0.04em] text-[var(--v2-ink-faint)]">
                    ON DECK
                  </span>
                  <h2 className="text-[16px] font-semibold leading-5.5 text-[var(--v2-ink)]">
                    Planned
                  </h2>
                  <p className="text-[12.5px] leading-4.5 text-[var(--v2-ink-soft)]">
                    {PLANNED_ITEMS.length} items · no fixed dates
                  </p>
                </div>
              }
            >
              <ul className="grid grid-cols-1 gap-x-7 gap-y-3.5 sm:grid-cols-2">
                {PLANNED_ITEMS.map((item) => (
                  <li key={item.title} className="flex flex-col gap-0.5">
                    <span className="text-[14.5px] font-semibold leading-5 text-[var(--v2-ink)]">
                      {item.title}
                    </span>
                    {item.caption && (
                      <span className="text-[13px] leading-4.75 text-[var(--v2-ink-soft)]">
                        {item.caption}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </SpineRow>
          )}

          {showBuilding && (
            <SpineRow
              variant="building"
              isLast={!showShipped}
              meta={
                <div className="flex flex-col gap-1.5">
                  <span className="inline-flex h-5 items-center self-start rounded-[5px] bg-[var(--v2-badge-peach-bg)] px-1.75 v2-font-mono text-[10.5px] font-semibold leading-3.5 tracking-[0.03em] text-[var(--v2-badge-peach-fg)]">
                    NOW · IN PROGRESS
                  </span>
                  <h2 className="text-[17px] font-semibold leading-5.5 text-[var(--v2-ink)]">
                    Building now
                  </h2>
                  <p className="text-[12.5px] leading-4.5 text-[var(--v2-ink-soft)]">
                    {ACTIVE_ITEMS.length} active workstreams
                  </p>
                </div>
              }
            >
              <ul className="flex flex-col divide-y divide-[var(--v2-rule)] rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-5 sm:px-5.5">
                {ACTIVE_ITEMS.map((item) => (
                  <li
                    key={item.title}
                    className="flex flex-col items-start justify-between gap-2.5 py-4.5 sm:flex-row sm:gap-4"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-[15.5px] font-semibold leading-5.25 text-[var(--v2-ink)]">
                        {item.title}
                      </span>
                      {item.caption && (
                        <span className="text-[13.5px] leading-5 text-[var(--v2-ink-soft)]">
                          {item.caption}
                        </span>
                      )}
                    </div>
                    {item.badge && (
                      <span
                        className="v2-feature-badge v2-font-mono shrink-0"
                        data-badge-tone={item.badgeTone ?? 'stone'}
                      >
                        {item.badge}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </SpineRow>
          )}

          {showShipped &&
            visibleGroups.map((group, idx) => {
              const isLastVisible = idx === visibleGroups.length - 1
              return (
                <ShippedMonthSpineRow
                  key={group.id}
                  group={group}
                  isLatest={idx === 0}
                  isLast={isLastVisible}
                  isExpanded={expandedMonths.has(group.id)}
                  onToggleExpand={() => toggleMonthItems(group.id)}
                  footer={
                    isLastVisible && hiddenGroups.length > 0 ? (
                      <div className="flex flex-col items-start justify-between gap-3 pt-5 sm:flex-row sm:items-center">
                        <p className="text-[13.5px] font-medium leading-5 text-[var(--v2-ink-soft)]">
                          + {hiddenItemCount} earlier features across {hiddenGroups.length} months (
                          {hiddenGroups[0].shortMonth} {hiddenGroups[0].id.slice(0, 4)} –{' '}
                          {hiddenGroups[hiddenGroups.length - 1].shortMonth}{' '}
                          {hiddenGroups[hiddenGroups.length - 1].id.slice(0, 4)})
                        </p>
                        <button
                          type="button"
                          onClick={() => setShowAllMonths(true)}
                          className="inline-flex h-8.5 shrink-0 cursor-pointer items-center rounded-[8px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3.5 text-[13px] font-medium leading-4 text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-rule-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                        >
                          Show earlier months ↓
                        </button>
                      </div>
                    ) : isLastVisible && showAllMonths && filter !== 'shipped' ? (
                      <div className="flex justify-end pt-5">
                        <button
                          type="button"
                          onClick={() => setShowAllMonths(false)}
                          className="inline-flex h-8.5 shrink-0 cursor-pointer items-center rounded-[8px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3.5 text-[13px] font-medium leading-4 text-[var(--v2-ink-soft)] transition-colors hover:border-[var(--v2-rule-strong)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                        >
                          Show fewer months ↑
                        </button>
                      </div>
                    ) : undefined
                  }
                />
              )
            })}
        </section>
      </V2PageShell>
    </>
  )
}

function FilterPill({
  active,
  label,
  count,
  indicator,
  onClick
}: {
  active: boolean
  label: string
  count?: number
  indicator?: SpineVariant
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[13px] font-medium leading-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
        active
          ? 'border-transparent bg-[var(--v2-ink)] text-[var(--v2-paper)]'
          : 'border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[var(--v2-ink-soft)] hover:border-[var(--v2-rule-strong)] hover:text-[var(--v2-ink)]'
      }`}
    >
      {indicator === 'building' && (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-[2px] bg-[var(--v2-accent)]"
        />
      )}
      {indicator === 'planned' && (
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-[2px] border-[1.25px] ${
            active ? 'border-[var(--v2-paper)]' : 'border-[var(--v2-ink-faint)]'
          }`}
        />
      )}
      {indicator === 'shipped' && (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-[2px] bg-[var(--v2-badge-sage-fg)]"
        />
      )}
      <span>{label}</span>
      {count !== undefined && (
        <span
          className={`v2-font-mono text-[11px] font-medium leading-3.5 tabular-nums ${
            active ? 'opacity-70' : 'text-[var(--v2-ink-faint)]'
          }`}
        >
          {count}
        </span>
      )}
    </button>
  )
}

function SpineRow({
  variant,
  isLast,
  meta,
  children
}: {
  variant: SpineVariant
  isLast: boolean
  meta: ReactNode
  children: ReactNode
}) {
  const markerClass =
    variant === 'building'
      ? 'mt-1 size-3 shrink-0 rounded-[3px] bg-[var(--v2-accent)] shadow-[0_0_0_5px_color-mix(in_oklab,var(--v2-accent)_16%,transparent)]'
      : variant === 'shipped'
        ? 'mt-1.5 size-2.5 shrink-0 rounded-[3px] bg-[var(--v2-badge-sage-fg)] shadow-[0_0_0_4px_color-mix(in_oklab,var(--v2-badge-sage-fg)_15%,transparent)]'
        : 'mt-1.5 size-2.5 shrink-0 rounded-[3px] border-[1.5px] border-[var(--v2-ink-faint)] bg-[var(--v2-paper)]'

  const lineClass = isLast
    ? variant === 'shipped'
      ? 'w-[1.5px] flex-1 bg-gradient-to-b from-[color-mix(in_oklab,var(--v2-badge-sage-fg)_26%,transparent)] to-transparent'
      : 'w-px flex-1 bg-gradient-to-b from-[var(--v2-rule-strong)] to-transparent'
    : variant === 'building'
      ? 'w-[2px] flex-1 bg-[color-mix(in_oklab,var(--v2-accent)_35%,transparent)]'
      : variant === 'shipped'
        ? 'w-[1.5px] flex-1 bg-[color-mix(in_oklab,var(--v2-badge-sage-fg)_26%,transparent)]'
        : 'w-px flex-1 bg-[var(--v2-rule-strong)]'

  return (
    <div className="flex flex-col md:flex-row">
      <div className="pb-4 md:w-[196px] md:shrink-0 md:pe-4 md:pb-0">{meta}</div>

      <div
        aria-hidden="true"
        className="hidden md:flex md:w-11 md:shrink-0 md:flex-col md:items-center"
      >
        <span className={markerClass} />
        <span className={lineClass} />
      </div>

      <div className={`min-w-0 flex-1 md:ps-3 ${isLast ? 'pb-2' : 'pb-8 md:pb-9'}`}>{children}</div>
    </div>
  )
}

function ShippedMonthSpineRow({
  group,
  isLatest,
  isLast,
  isExpanded,
  onToggleExpand,
  footer
}: {
  group: LaunchedGroup
  isLatest: boolean
  isLast: boolean
  isExpanded: boolean
  onToggleExpand: () => void
  footer?: ReactNode
}) {
  const hasOverflow = group.items.length > INITIAL_ITEMS_PER_MONTH
  const visibleItems =
    isExpanded || !hasOverflow ? group.items : group.items.slice(0, INITIAL_ITEMS_PER_MONTH)
  const remainingCount = group.items.length - visibleItems.length
  const versionLabel = formatGroupVersion(group.id)
  const monthChangelogHref = resolveRoadmapChangelogHref(group.id)

  return (
    <SpineRow
      variant="shipped"
      isLast={isLast}
      meta={
        <div id={`shipped-${group.id}`} className="scroll-mt-24 flex flex-col gap-1.25">
          {isLatest && (
            <span className="inline-flex h-5 items-center self-start rounded-[5px] bg-[var(--v2-badge-sage-bg)] px-1.75 v2-font-mono text-[10.5px] font-medium leading-3.5 text-[var(--v2-badge-sage-fg)]">
              SHIPPED · LATEST
            </span>
          )}
          {!isLatest && group.milestone && (
            <span className="inline-flex h-5 items-center self-start rounded-[5px] bg-[var(--v2-badge-sky-bg)] px-1.75 v2-font-mono text-[10.5px] font-medium leading-3.5 uppercase text-[var(--v2-badge-sky-fg)]">
              MILESTONE · {group.milestone}
            </span>
          )}
          <h2 className="text-[16px] font-semibold leading-5.5 text-[var(--v2-ink)]">
            {group.period}
          </h2>
          <Link
            to={monthChangelogHref}
            className="v2-font-mono inline-flex w-fit items-center gap-1 text-[11.5px] leading-4 text-[var(--v2-ink-faint)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span>
              {group.items.length > 2 ? `${group.items.length} shipped · ` : ''}
              {versionLabel}
            </span>
            <span aria-hidden="true">↗</span>
          </Link>
        </div>
      }
    >
      <div className="flex flex-col">
        <div
          className={`flex flex-col ${
            !isLast || footer ? 'border-b border-[var(--v2-rule)] pb-7 md:pb-8' : ''
          }`}
        >
          <ul className="flex flex-col gap-5">
            {visibleItems.map((item) => {
              const itemHref = resolveRoadmapChangelogHref(group.id, item)
              return (
                <li key={item.title}>
                  <Link
                    to={itemHref}
                    className="group flex flex-col items-start justify-between gap-1.5 rounded-[8px] text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] sm:flex-row sm:gap-4"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.75">
                      <span className="text-[15px] font-semibold leading-5.25 text-[var(--v2-ink)] decoration-[var(--v2-rule-strong)] underline-offset-4 group-hover:underline">
                        {item.title}
                      </span>
                      {item.caption && (
                        <span className="text-[13.5px] leading-5 text-[var(--v2-ink-soft)]">
                          {item.caption}
                        </span>
                      )}
                    </div>
                    <span className="v2-font-mono inline-flex shrink-0 items-center gap-1 text-[11px] font-medium leading-5.25 text-[var(--v2-badge-sage-fg)]">
                      <span>{item.badge ?? 'Changelog'}</span>
                      <span
                        aria-hidden="true"
                        className="transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                      >
                        ↗
                      </span>
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>

          {hasOverflow && (
            <div className="pt-4">
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={onToggleExpand}
                className="cursor-pointer text-[13px] font-medium leading-4.5 text-[var(--v2-badge-warm-accent)] transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                {isExpanded
                  ? `Show fewer from ${group.period}`
                  : `+${remainingCount} more in ${group.period} ↓`}
              </button>
            </div>
          )}
        </div>

        {footer}
      </div>
    </SpineRow>
  )
}
