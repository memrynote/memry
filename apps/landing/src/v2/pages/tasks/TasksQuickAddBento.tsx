import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import {
  QUICK_ADD_EXAMPLES,
  QUICK_ADD_SYNTAX_LEFT,
  QUICK_ADD_SYNTAX_RIGHT,
  REPEAT_WEEKDAYS
} from './tasks-data'

function QuickAddTile() {
  const [exampleIdx, setExampleIdx] = useState(0)
  const example = QUICK_ADD_EXAMPLES[exampleIdx] ?? QUICK_ADD_EXAMPLES[0]

  return (
    <BentoTile
      title="One line, every field."
      description="Date, time, priority, project, tags, a linked note and a repeat, read as you type. Press Enter and it is filed."
      titleMaxWidthClass="lg:max-w-[600px]"
    >
      <div className="v2-obj v2-font-ui flex flex-col justify-center gap-3.5 px-5 py-5 sm:px-5.5">
        <div className="flex items-start gap-2.5 rounded-[12px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-sheet)] px-3.5 py-3 shadow-[0_0_0_3px_color-mix(in_oklab,var(--v2-accent)_10%,transparent)]">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[var(--v2-word-orange)]"
          >
            <path
              d="M12 5v14M5 12h14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          <p className="min-w-0 flex-1 text-[14.5px] leading-[22px] text-[var(--v2-ink)]">
            {example.title}{' '}
            <span className="text-[var(--v2-word-orange)]">{example.dateSyntax}</span>{' '}
            <span className="text-[var(--v2-word-red)]">{example.prioritySyntax}</span>{' '}
            <span className="text-[var(--v2-word-blue)]">{example.projectSyntax}</span>{' '}
            <span className="text-[var(--v2-word-violet)]">{example.tagSyntax}</span>{' '}
            <span className="text-[var(--v2-word-orange)]">{example.noteSyntax}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="v2-feature-badge h-6 px-2.5 text-[12px]" data-badge-tone="peach">
            {example.parsedDate}
          </span>
          <span className="v2-feature-badge h-6 px-2.5 text-[12px]" data-badge-tone="rose">
            {example.parsedPriority}
          </span>
          <span className="v2-feature-badge h-6 px-2.5 text-[12px]" data-badge-tone="sky">
            {example.parsedProject}
          </span>
          <span className="v2-feature-badge h-6 px-2.5 text-[12px]" data-badge-tone="lilac">
            {example.parsedTag}
          </span>
          <span className="v2-feature-badge h-6 px-2.5 text-[12px]" data-badge-tone="stone">
            {example.parsedNote}
          </span>
          <button
            type="button"
            onClick={() => setExampleIdx((prev) => (prev + 1) % QUICK_ADD_EXAMPLES.length)}
            className="ms-auto cursor-pointer text-[11px] font-medium text-[var(--v2-ink-faint)] underline-offset-2 hover:text-[var(--v2-ink)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            Try another example
          </button>
        </div>

        <div className="grid grid-cols-1 gap-x-6 border-t border-[var(--v2-rule)] pt-3 sm:grid-cols-2">
          <div className="flex flex-col">
            {QUICK_ADD_SYNTAX_LEFT.map((row) => (
              <div key={row.token} className="flex h-[26px] items-center gap-2.5">
                <span className="v2-font-mono w-[96px] shrink-0 text-[11.5px] text-[var(--v2-word-orange)]">
                  {row.token}
                </span>
                <span className="text-[12px] text-[var(--v2-ink-soft)]">{row.meaning}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-col">
            {QUICK_ADD_SYNTAX_RIGHT.map((row) => (
              <div key={row.token} className="flex h-[26px] items-center gap-2.5">
                <span className="v2-font-mono w-[96px] shrink-0 text-[11.5px] text-[var(--v2-word-orange)]">
                  {row.token}
                </span>
                <span className="text-[12px] text-[var(--v2-ink-soft)]">{row.meaning}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </BentoTile>
  )
}

type EndMode = 'never' | 'date' | 'after'

function RepeatsTile() {
  const [selectedDays, setSelectedDays] = useState<readonly string[]>(() =>
    REPEAT_WEEKDAYS.filter((d) => d.defaultActive).map((d) => d.id)
  )
  const [endMode, setEndMode] = useState<EndMode>('after')

  const toggleDay = (id: string) => {
    setSelectedDays((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((d) => d !== id) : prev
      }
      return [...prev, id]
    })
  }

  const summaryText =
    endMode === 'never'
      ? 'Mon, Aug 10 · Thu, Aug 13 · repeats every 2 weeks'
      : endMode === 'date'
        ? 'Mon, Aug 10 · Thu, Aug 13 · ends Oct 1'
        : 'Mon, Aug 10 · Thu, Aug 13 · Mon, Aug 24 · and more'

  return (
    <BentoTile
      title="Repeats that know when to stop."
      description="Every weekday, every other Monday, the first of the month. End on a date or after a count."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-3 p-4.5">
        <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
          Custom Repeat
        </span>

        <div className="flex items-center gap-2 text-[12.5px]">
          <span className="text-[var(--v2-ink-soft)]">Repeat every</span>
          <span className="flex h-7 w-10 items-center justify-center rounded-[7px] border border-[var(--v2-rule-strong)] text-[var(--v2-ink)] tabular-nums">
            2
          </span>
          <span className="flex h-7 items-center gap-2 rounded-[7px] border border-[var(--v2-rule-strong)] px-2.5 text-[var(--v2-ink)]">
            <span>weeks</span>
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="text-[var(--v2-ink-faint)]"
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
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[11.5px] text-[var(--v2-ink-faint)]">On these days</span>
          <div className="flex gap-1.5">
            {REPEAT_WEEKDAYS.map((day) => {
              const active = selectedDays.includes(day.id)
              return (
                <button
                  key={day.id}
                  type="button"
                  aria-label={day.label}
                  aria-pressed={active}
                  onClick={() => toggleDay(day.id)}
                  className={`flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    active
                      ? 'bg-[var(--v2-ink)] text-[var(--v2-ground)]'
                      : 'border border-[var(--v2-rule-strong)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  {day.short}
                </button>
              )
            })}
          </div>
        </div>

        <div className="flex flex-col gap-0.5" aria-label="Repeat ends">
          <span className="pb-1 text-[11.5px] text-[var(--v2-ink-faint)]">Ends</span>
          {(
            [
              { id: 'never', label: 'Never' },
              { id: 'date', label: 'On date' },
              { id: 'after', label: 'After' }
            ] as const
          ).map((option) => {
            const active = endMode === option.id
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => setEndMode(option.id)}
                className="flex h-[26px] cursor-pointer items-center gap-2 text-start text-[12.5px] text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <span
                  className={`flex size-3.5 shrink-0 items-center justify-center rounded-full border-[1.5px] ${
                    active ? 'border-[var(--v2-ink)]' : 'border-[var(--v2-rule-strong)]'
                  }`}
                >
                  {active && <span className="size-1.5 rounded-full bg-[var(--v2-ink)]" />}
                </span>
                <span>{option.label}</span>
                {option.id === 'after' && (
                  <>
                    <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule-strong)] px-2 text-[12px] tabular-nums">
                      10
                    </span>
                    <span>occurrences</span>
                  </>
                )}
              </button>
            )
          })}
        </div>

        <div className="rounded-[8px] bg-[var(--v2-surface-subtle)] px-2.5 py-2 text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
          {summaryText}
        </div>
      </div>
    </BentoTile>
  )
}

export function TasksQuickAddBento() {
  return (
    <RailChapter id="tasks-quick-add">
      <ChapterHeading line1="Type it like" line2="you say it." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-[660fr_408fr]">
        <QuickAddTile />
        <RepeatsTile />
      </div>
    </RailChapter>
  )
}
