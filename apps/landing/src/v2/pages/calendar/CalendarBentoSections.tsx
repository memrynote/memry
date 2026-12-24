import { useState } from 'react'
import { V2PlanWeekBoard } from '../../components/V2PlanWeekBoard'
import { BentoTile, ChapterHeading, RailChapter } from '../../components/V2Primitives'
import { CalendarDetailsChapter } from './CalendarDetailsChapter'
import {
  CALENDAR_SOURCES,
  TIMELINE_BARS,
  TIMELINE_COLUMNS,
  type CalendarSourceRow,
  type TimelineZoom
} from './calendar-data'

function SourceBadgeIcon({ source }: { source: CalendarSourceRow }) {
  if (source.iconKind === 'letter') {
    return (
      <span
        className={`flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[13px] font-bold ${source.badgeBg}`}
      >
        {source.badge}
      </span>
    )
  }

  if (source.iconKind === 'link') {
    return (
      <span
        className={`flex size-8 shrink-0 items-center justify-center rounded-[8px] ${source.badgeBg}`}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
          <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
        </svg>
      </span>
    )
  }

  return (
    <span
      className={`flex size-8 shrink-0 items-center justify-center rounded-[8px] ${source.badgeBg}`}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M2 20h20" />
      </svg>
    </span>
  )
}

function SourcesChapter() {
  const [twoWayEnabled, setTwoWayEnabled] = useState(true)

  return (
    <RailChapter id="sources">
      <ChapterHeading line1="Every calendar" line2="you already use." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
        <BentoTile
          title="Connect what you have."
          description="Google syncs both ways, across accounts. CalDAV covers iCloud, Fastmail and Nextcloud. Add any ICS link, or read the calendars on your Mac."
          titleMaxWidthClass="max-w-[38rem]"
        >
          <div className="v2-obj overflow-hidden rounded-[16px] text-start">
            <div className="flex h-11 items-center justify-between px-4">
              <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
                Connected calendars
              </span>
              <span className="v2-font-ui inline-flex h-6.5 items-center gap-1 rounded-[7px] border border-[var(--v2-rule)] px-2.5 text-[11.5px] text-[var(--v2-ink)]">
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>Add calendar</span>
              </span>
            </div>

            {CALENDAR_SOURCES.map((source) => (
              <div
                key={source.id}
                className="flex items-center gap-3 border-t border-[var(--v2-rule)] px-4 py-3"
              >
                <SourceBadgeIcon source={source} />
                <div className="min-w-0 flex-1">
                  <p className="v2-font-ui truncate text-[13px] font-semibold text-[var(--v2-ink)]">
                    {source.name}
                  </p>
                  <p className="v2-font-ui truncate text-[11.5px] text-[var(--v2-ink-soft)]">
                    {source.detail}
                  </p>
                </div>
                <span
                  className="v2-feature-badge"
                  data-badge-tone={source.mode === 'Two-way' ? 'sage' : 'stone'}
                >
                  {source.mode}
                </span>
                <span className="v2-font-ui hidden items-center gap-1.5 text-[11px] text-[var(--v2-ink-soft)] sm:inline-flex">
                  <span className="size-[7px] rounded-full bg-[var(--v2-green)]" />
                  Connected
                </span>
              </div>
            ))}
          </div>
        </BentoTile>

        <BentoTile
          title="Both ways, or one."
          description="Create an event in memrynote and it lands in Google. Turn that off and Google only flows in."
        >
          <div className="v2-obj flex flex-col justify-center gap-4 rounded-[16px] p-5 text-start">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
                  Show memrynote events in Google Calendar
                </span>
                <span className="v2-font-ui text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
                  Turn off for one-way sync. You still see your Google events here.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={twoWayEnabled}
                aria-label="Show memrynote events in Google Calendar"
                onClick={() => setTwoWayEnabled((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                  twoWayEnabled ? 'bg-[var(--v2-ink)]' : 'bg-[var(--v2-rule-strong)]'
                }`}
              >
                <span
                  className={`size-4 rounded-full bg-[var(--v2-sheet)] transition-transform ${
                    twoWayEnabled ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="flex flex-col gap-2.5 rounded-[10px] bg-[var(--v2-surface-subtle)] p-3.5 ring-1 ring-[var(--v2-rule)]">
              <div className="flex items-center gap-2.5">
                <span className="h-7.5 w-1 shrink-0 rounded-[2px] bg-[#8E6CC8]" />
                <div className="flex flex-col gap-0.5">
                  <span className="v2-font-ui text-[12.5px] font-semibold text-[var(--v2-ink)]">
                    Dinner with Mina
                  </span>
                  <span className="v2-font-ui text-[11px] text-[var(--v2-ink-soft)]">
                    Fri, Aug 7 · 8 – 9 PM
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2 border-t border-[var(--v2-rule)] pt-2">
                <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">Calendar</span>
                <span className="v2-font-ui inline-flex h-5.5 items-center gap-1.5 rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[11px] text-[var(--v2-ink)]">
                  <span className="size-[7px] rounded-[2px] bg-[#8E6CC8]" />
                  {twoWayEnabled ? 'Personal · Google' : 'Local vault only'}
                </span>
              </div>
            </div>

            <div className="v2-font-ui flex items-center gap-1.5 text-[11.5px] text-[var(--v2-ink-soft)]">
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--v2-green)"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m5 12 5 5 9-10" />
              </svg>
              <span>
                {twoWayEnabled
                  ? 'Edit it in either app; the change syncs back'
                  : 'Google events flow in; local events stay private'}
              </span>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function PlanChapter() {
  const [zoom, setZoom] = useState<TimelineZoom>('Months')
  const cols = TIMELINE_COLUMNS[zoom]
  const bars = TIMELINE_BARS[zoom]

  return (
    <RailChapter id="plan">
      <ChapterHeading line1="Plan the week," line2="then the quarter." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
        <BentoTile
          title="Drag tasks onto days."
          description="Tasks and events share one week. Drop a task on an hour and it gets that time."
          titleMaxWidthClass="max-w-[38rem]"
        >
          <V2PlanWeekBoard />
        </BentoTile>

        <BentoTile
          title="A timeline for longer work."
          description="Tasks with a start and due date become bars. Zoom out to months or quarters."
        >
          <div className="v2-obj overflow-hidden rounded-[16px] text-start">
            <div className="flex items-center justify-between px-3.5 py-3">
              <div
                role="tablist"
                aria-label="Timeline zoom"
                className="inline-flex rounded-[7px] bg-[var(--v2-surface-muted)] p-0.5"
              >
                {(['Weeks', 'Months', 'Quarters'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    role="tab"
                    aria-selected={zoom === option}
                    onClick={() => setZoom(option)}
                    className={`v2-font-ui cursor-pointer rounded-[5px] px-2 py-1 text-[10.5px] transition-colors ${
                      zoom === option
                        ? 'bg-[var(--v2-sheet)] font-semibold text-[var(--v2-ink)] shadow-xs'
                        : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
              <span className="v2-font-ui text-[10.5px] text-[var(--v2-ink-soft)]">By Project</span>
            </div>

            <div className="relative border-t border-[var(--v2-rule)]">
              <div className="grid grid-cols-[112px_1fr] border-b border-[var(--v2-rule)] text-[10px]">
                <div className="v2-font-ui px-3 py-2 font-semibold tracking-[0.06em] text-[var(--v2-ink-faint)]">
                  TASKS
                </div>
                <div className="grid grid-cols-3 border-s border-[var(--v2-rule)]">
                  {cols.map((col, idx) => (
                    <div
                      key={col}
                      className={`v2-font-ui px-2 py-2 text-[var(--v2-ink-soft)] ${
                        idx > 0 ? 'border-s border-[var(--v2-rule)]' : ''
                      }`}
                    >
                      {col}
                    </div>
                  ))}
                </div>
              </div>

              <div className="relative">
                {/* Today line */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 start-[112px] end-0"
                >
                  <span
                    style={{ insetInlineStart: bars.todayStart }}
                    className="absolute inset-y-0 w-[1.5px] bg-[#DC2626]"
                  />
                </div>

                {/* Project 1 */}
                <div className="flex items-center gap-1.5 border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-3 py-2">
                  <span className="size-[7px] rounded-[2px] bg-[#0EA5E9]" />
                  <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-ink)]">
                    Lisbon Weekend
                  </span>
                </div>
                <div className="grid grid-cols-[112px_1fr] items-center border-b border-[var(--v2-rule)]">
                  <span className="v2-font-ui truncate py-2 ps-6 pe-2 text-[11px] text-[var(--v2-ink)]">
                    Book the trip
                  </span>
                  <div className="relative h-7 border-s border-[var(--v2-rule)]">
                    <span
                      style={{ insetInlineStart: bars.bookStart, width: bars.bookWidth }}
                      className="absolute top-1.5 h-3.5 rounded-[4px] bg-[#7DC4E8] transition-all duration-300"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-[112px_1fr] items-center border-b border-[var(--v2-rule)]">
                  <span className="v2-font-ui truncate py-2 ps-6 pe-2 text-[11px] text-[var(--v2-ink)]">
                    Lisbon days
                  </span>
                  <div className="relative h-7 border-s border-[var(--v2-rule)]">
                    <span
                      style={{ insetInlineStart: bars.daysStart, width: bars.daysWidth }}
                      className="absolute top-1.5 h-3.5 rounded-[4px] bg-[#0EA5E9] transition-all duration-300"
                    />
                  </div>
                </div>

                {/* Project 2 */}
                <div className="flex items-center gap-1.5 border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-3 py-2">
                  <span className="size-[7px] rounded-[2px] bg-[#84CC16]" />
                  <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-ink)]">
                    Home
                  </span>
                </div>
                <div className="grid grid-cols-[112px_1fr] items-center border-b border-[var(--v2-rule)]">
                  <span className="v2-font-ui truncate py-2 ps-6 pe-2 text-[11px] text-[var(--v2-ink)]">
                    Repaint kitchen
                  </span>
                  <div className="relative h-7 border-s border-[var(--v2-rule)]">
                    <span
                      style={{ insetInlineStart: bars.kitchenStart, width: bars.kitchenWidth }}
                      className="absolute top-1.5 h-3.5 rounded-[4px] bg-[#A3D35B] transition-all duration-300"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-[112px_1fr] items-center">
                  <span className="v2-font-ui truncate py-2 ps-6 pe-2 text-[11px] text-[var(--v2-ink)]">
                    Tax extension
                  </span>
                  <div className="relative h-7 border-s border-[var(--v2-rule)]">
                    <span
                      style={{ insetInlineStart: bars.taxStart }}
                      className="absolute top-2.5 size-2.5 rotate-45 bg-[#DC2626] transition-all duration-300"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

export function CalendarBentoSections() {
  return (
    <>
      <SourcesChapter />
      <PlanChapter />
      <CalendarDetailsChapter />
    </>
  )
}
