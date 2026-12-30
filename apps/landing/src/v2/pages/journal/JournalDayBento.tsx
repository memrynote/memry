import { useState } from 'react'
import {
  BentoTile,
  ChapterHeading,
  RailChapter,
  TaskStatusGlyph
} from '@/v2/components/V2Primitives'
import {
  DAY_UNSCHEDULED_TASKS,
  INITIAL_WEEKDAY_TEMPLATES,
  SCHEDULE_HOURS,
  TEMPLATE_CHOICES
} from './journal-data'

function DayScheduleTile() {
  const [scheduledTaskId, setScheduledTaskId] = useState<string>('sardine')
  const scheduledTask =
    DAY_UNSCHEDULED_TASKS.find((t) => t.id === scheduledTaskId) ?? DAY_UNSCHEDULED_TASKS[0]

  return (
    <BentoTile
      title="Your day, beside the page."
      description="Events and tasks for the date sit in the day panel. Drag a task onto an hour, pull its edge to set how long."
      titleMaxWidthClass="lg:max-w-[600px]"
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden md:flex-row">
        <div className="relative h-[340px] flex-1 border-b border-[var(--v2-rule)] md:border-b-0 md:border-e">
          <div className="flex items-center justify-between px-4 pt-3.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              DAY SCHEDULE
            </span>
            <span className="text-[11px] text-[var(--v2-ink-faint)]">Fri, Aug 7</span>
          </div>

          <div className="relative mt-2.5 h-[286px]">
            {SCHEDULE_HOURS.map((hour, idx) => (
              <div
                key={hour}
                style={{ top: `${idx * 34}px` }}
                className="absolute inset-x-0 flex h-[34px] border-t border-[var(--v2-rule)]"
              >
                <span className="v2-font-mono w-[52px] shrink-0 ps-4 pt-0.5 text-[9.5px] leading-3 text-[var(--v2-ink-faint)]">
                  {hour}
                </span>
              </div>
            ))}

            {/* 09:00 Coffee at the kiosk */}
            <div className="absolute start-[58px] end-3 top-[3px] flex h-[28px] items-center gap-2 rounded-[6px] bg-[var(--v2-badge-sage-bg)] px-2">
              <span className="h-4 w-0.5 shrink-0 rounded-full bg-[var(--v2-badge-sage-fg)]" />
              <span className="truncate text-[11.5px] font-medium text-[var(--v2-ink)]">
                Coffee at the kiosk
              </span>
              <span className="v2-font-mono ms-auto hidden shrink-0 text-[9.5px] text-[var(--v2-ink-soft)] sm:inline">
                09:00 – 09:45
              </span>
            </div>

            {/* 10:00 Ferry to Cacilhas */}
            <div className="absolute start-[58px] end-3 top-[37px] flex h-[47px] gap-2 rounded-[6px] bg-[var(--v2-badge-sky-bg)] px-2 py-1.5">
              <span className="w-0.5 shrink-0 rounded-full bg-[var(--v2-badge-sky-fg)]" />
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-medium leading-3.5 text-[var(--v2-ink)]">
                  Ferry to Cacilhas
                </p>
                <p className="v2-font-mono text-[9.5px] leading-3 text-[var(--v2-ink-soft)]">
                  10:00 – 11:30
                </p>
              </div>
            </div>

            {/* 13:30 Tram 28 */}
            <div className="absolute start-[58px] end-3 top-[155px] flex h-[30px] items-center gap-2 rounded-[6px] bg-[var(--v2-badge-peach-bg)] px-2">
              <span className="h-4 w-0.5 shrink-0 rounded-full bg-[var(--v2-badge-peach-fg)]" />
              <span className="truncate text-[11.5px] font-medium text-[var(--v2-ink)]">
                Tram 28, early
              </span>
              <span className="v2-font-mono ms-auto hidden shrink-0 text-[9.5px] text-[var(--v2-ink-soft)] sm:inline">
                13:30 – 14:30
              </span>
            </div>

            {/* Current time line */}
            <div
              aria-hidden="true"
              className="absolute start-[50px] end-3 top-[211px] h-0.5 bg-[var(--v2-word-red)]"
            />
            <span
              aria-hidden="true"
              className="absolute start-[46px] top-[208px] size-2 rounded-full bg-[var(--v2-word-red)]"
            />

            {/* Drop target slot + floating dragged card */}
            <div
              aria-hidden="true"
              className="absolute start-[58px] end-3 top-[223px] h-[30px] rounded-[6px] border-[1.5px] border-dashed border-[var(--v2-accent)] bg-[color-mix(in_oklab,var(--v2-accent)_8%,transparent)]"
            />
            <div className="absolute end-5 top-[214px] flex h-[34px] -rotate-[2deg] items-center gap-2 rounded-[8px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-sheet)] px-2.5 shadow-[var(--v2-obj-shadow-lift)]">
              <TaskStatusGlyph variant={scheduledTask.status} size={13} />
              <span className="max-w-[170px] truncate text-[12px] font-medium text-[var(--v2-ink)]">
                {scheduledTask.title}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 bg-[var(--v2-surface-subtle)] p-3.5 md:w-[216px] md:shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
            ALL-DAY ITEMS
          </span>
          <span
            className="v2-feature-badge h-[26px] justify-start px-2.5 text-[11.5px]"
            data-badge-tone="lilac"
          >
            Lisbon trip
          </span>

          <span className="pt-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
            UNSCHEDULED
          </span>
          <div className="flex flex-col gap-2">
            {DAY_UNSCHEDULED_TASKS.map((task) => {
              const isScheduled = task.id === scheduledTaskId
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setScheduledTaskId(task.id)}
                  className={`flex h-8 w-full cursor-pointer items-center gap-2 rounded-[8px] border bg-[var(--v2-sheet)] px-2.5 text-start transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    isScheduled
                      ? 'border-dashed border-[var(--v2-rule-strong)] opacity-45'
                      : 'border-[var(--v2-rule)] hover:border-[var(--v2-rule-strong)]'
                  }`}
                >
                  <TaskStatusGlyph variant={task.status} size={13} />
                  <span className="truncate text-[12px] text-[var(--v2-ink)]">{task.title}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </BentoTile>
  )
}

function WeekdayTemplatesTile() {
  const [enabled, setEnabled] = useState(true)
  const [days, setDays] = useState(() => INITIAL_WEEKDAY_TEMPLATES.map((d) => ({ ...d })))

  const customCount = days.filter((d) => d.template !== 'Default · Daily').length

  const cycleDayTemplate = (dayName: string) => {
    setDays((prev) =>
      prev.map((row) => {
        if (row.day !== dayName) return row
        const idx = TEMPLATE_CHOICES.indexOf(row.template)
        const next = TEMPLATE_CHOICES[(idx + 1) % TEMPLATE_CHOICES.length] ?? TEMPLATE_CHOICES[0]
        return { ...row, template: next }
      })
    )
  }

  return (
    <BentoTile
      title="A template for each weekday."
      description="A long review on Sunday, two lines on Monday. Unset days use the default."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--v2-rule)] px-4 pb-3 pt-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
              Use a different template per day
            </span>
            <span className="text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
              {enabled ? `${customCount} of 7 set` : 'Using Default · Daily'}
            </span>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Use a different template per day"
            onClick={() => setEnabled((prev) => !prev)}
            className={`flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full px-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
              enabled
                ? 'justify-end bg-[var(--v2-ink)]'
                : 'justify-start bg-[var(--v2-rule-strong)]'
            }`}
          >
            <span className="size-3.5 rounded-full bg-[var(--v2-ground)]" />
          </button>
        </div>

        <div
          className={`divide-y divide-[var(--v2-rule)] transition-opacity ${enabled ? '' : 'opacity-45'}`}
        >
          {days.map((row) => {
            const isDefault = row.template === 'Default · Daily'
            return (
              <button
                key={row.day}
                type="button"
                disabled={!enabled}
                onClick={() => cycleDayTemplate(row.day)}
                className="flex h-[34px] w-full cursor-pointer items-center justify-between px-4 text-start transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_3%,transparent)] disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)]"
              >
                <span className="text-[12.5px] text-[var(--v2-ink)]">{row.day}</span>
                <span className="flex items-center gap-1.5">
                  <span
                    className={`text-[12px] ${
                      isDefault ? 'text-[var(--v2-ink-faint)]' : 'font-medium text-[var(--v2-ink)]'
                    }`}
                  >
                    {enabled ? row.template : 'Default · Daily'}
                  </span>
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className="shrink-0 text-[var(--v2-ink-faint)]"
                  >
                    <path
                      d="m7 10 5 5 5-5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </BentoTile>
  )
}

export function JournalDayBento() {
  return (
    <RailChapter id="journal-day">
      <ChapterHeading line1="The day writes" line2="half of itself." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-[660fr_408fr]">
        <DayScheduleTile />
        <WeekdayTemplatesTile />
      </div>
    </RailChapter>
  )
}
