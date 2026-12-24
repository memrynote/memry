import { useState, type DragEvent } from 'react'
import { PLAN_DAYS, PLAN_INITIAL_EVENTS, PLAN_UNSCHEDULED_TASKS } from '../data/landing-v2-data'
import type { PlanDayId } from '../types'
import { TaskStatusGlyph } from './V2Primitives'

type PlacedTask = { id: string; title: string; day: PlanDayId; topPx: number }

const WEEK_HOURS: readonly string[] = ['9 AM', '11 AM', '1 PM', '3 PM', '5 PM', '7 PM']
const CANDIDATE_SLOTS: readonly number[] = [178, 90, 134, 46, 222, 2]

function findAvailableTopPx(
  day: PlanDayId,
  placed: readonly PlacedTask[],
  preferredTopPx?: number
): number {
  const occupied = [
    ...PLAN_INITIAL_EVENTS.filter((ev) => ev.day === day).map((ev) => ({
      top: ev.topPx,
      bottom: ev.topPx + ev.heightPx
    })),
    ...placed.filter((t) => t.day === day).map((t) => ({ top: t.topPx, bottom: t.topPx + 24 }))
  ]
  const candidates: number[] = []
  if (preferredTopPx !== undefined) {
    candidates.push(Math.max(2, Math.min(222, Math.floor(preferredTopPx / 44) * 44 + 2)))
  }
  for (const slot of CANDIDATE_SLOTS) {
    if (!candidates.includes(slot)) candidates.push(slot)
  }
  return (
    candidates.find(
      (slot) => !occupied.some((b) => slot < b.bottom + 2 && slot + 24 > b.top - 2)
    ) ?? 178
  )
}

export function V2PlanWeekBoard() {
  const [showPreview, setShowPreview] = useState(true)
  const [placedTasks, setPlacedTasks] = useState<readonly PlacedTask[]>([])
  const [armedTaskId, setArmedTaskId] = useState<string | null>(null)
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null)
  const [dragOverDay, setDragOverDay] = useState<PlanDayId | null>(null)
  const [hasScrolledWeek, setHasScrolledWeek] = useState(false)

  const unscheduled = PLAN_UNSCHEDULED_TASKS.filter((t) => !placedTasks.some((p) => p.id === t.id))

  const scheduleTask = (taskId: string, day: PlanDayId, preferredTopPx?: number) => {
    const source = PLAN_UNSCHEDULED_TASKS.find((t) => t.id === taskId)
    if (!source) return
    setShowPreview(false)
    setArmedTaskId(null)
    setDraggingTaskId(null)
    setDragOverDay(null)
    setPlacedTasks((prev) => {
      const rest = prev.filter((item) => item.id !== taskId)
      return [
        ...rest,
        {
          id: source.id,
          title: source.title,
          day,
          topPx: findAvailableTopPx(day, rest, preferredTopPx)
        }
      ]
    })
  }

  const handleDragStart = (event: DragEvent<HTMLButtonElement>, taskId: string) => {
    event.dataTransfer.setData('text/plain', taskId)
    event.dataTransfer.effectAllowed = 'move'
    setShowPreview(false)
    setDraggingTaskId(taskId)
    setArmedTaskId(null)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>, day: PlanDayId) => {
    event.preventDefault()
    const droppedId = event.dataTransfer.getData('text/plain') || draggingTaskId
    if (droppedId)
      scheduleTask(droppedId, day, event.clientY - event.currentTarget.getBoundingClientRect().top)
  }

  return (
    <div className="flex flex-col gap-[14px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="v2-font-ui pe-1 text-[12px] leading-[16px] whitespace-nowrap text-[var(--v2-body)]">
          Unscheduled
        </span>
        {unscheduled.length === 0 ? (
          <span className="v2-font-ui text-[12px] leading-[32px] text-[var(--v2-body)]">
            All scheduled — click a green task to return it
          </span>
        ) : (
          unscheduled.map((task) => {
            const isGhost = showPreview && task.id === 'sardine'
            const isArmed = armedTaskId === task.id
            const pillClass = isArmed
              ? 'border-[1.5px] border-[var(--v2-word-orange)] bg-[color-mix(in_oklab,var(--v2-word-orange)_14%,var(--v2-obj))] text-[var(--v2-ink)]'
              : isGhost
                ? 'border-[1.5px] border-dashed border-[var(--v2-rule-strong)] bg-transparent text-[var(--v2-ink-faint)] hover:border-[var(--v2-word-orange)] hover:text-[var(--v2-ink)]'
                : 'border border-[var(--v2-rule)] bg-[var(--v2-obj)] text-[var(--v2-ink)] hover:border-[var(--v2-rule-strong)]'
            return (
              <button
                key={task.id}
                type="button"
                draggable
                aria-pressed={isArmed}
                onDragStart={(e) => handleDragStart(e, task.id)}
                onDragEnd={() => {
                  setDraggingTaskId(null)
                  setDragOverDay(null)
                }}
                onClick={() => {
                  setShowPreview(false)
                  setArmedTaskId((prev) => (prev === task.id ? null : task.id))
                }}
                className={`v2-font-ui inline-flex h-[32px] shrink-0 cursor-grab items-center gap-[7px] rounded-[9px] px-[11px] text-[12px] leading-[16px] whitespace-nowrap transition-colors active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)] ${pillClass}`}
              >
                <TaskStatusGlyph variant="todo" size={13} />
                <span>{task.title}</span>
              </button>
            )
          })
        )}
        {armedTaskId !== null && (
          <span className="v2-font-ui text-[11px] leading-[16px] text-[var(--v2-word-orange)]">
            Tap or click a day to place
          </span>
        )}
      </div>

      <div className="relative">
        <div
          onScroll={(event) => {
            if (!hasScrolledWeek && event.currentTarget.scrollLeft > 12) setHasScrolledWeek(true)
          }}
          className="v2-obj overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <div className="min-w-[590px]">
            <div className="grid h-[46px] grid-cols-[44px_repeat(7,minmax(78px,1fr))] items-center border-b border-[var(--v2-rule)]">
              <div aria-hidden="true" />
              {PLAN_DAYS.map((day) => (
                <div
                  key={day.id}
                  className="flex h-[46px] items-center justify-center gap-[6px] border-s border-[var(--v2-rule)]"
                >
                  <span className="v2-font-ui text-[12px] leading-[16px] text-[var(--v2-ink-soft)]">
                    {day.short}
                  </span>
                  <span
                    className={
                      day.today
                        ? 'v2-font-ui inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-[#FF671A] text-[12px] font-semibold leading-[16px] text-white'
                        : 'v2-font-ui text-[12px] font-semibold leading-[16px] text-[var(--v2-ink)]'
                    }
                  >
                    {day.date}
                  </span>
                </div>
              ))}
            </div>

            <div className="grid h-[264px] grid-cols-[44px_repeat(7,minmax(78px,1fr))]">
              <div className="flex flex-col">
                {WEEK_HOURS.map((hour) => (
                  <div key={hour} className="flex h-[44px] justify-end pe-2 pt-1">
                    <span className="v2-font-ui text-[10px] leading-[12px] text-[var(--v2-ink-faint)]">
                      {hour}
                    </span>
                  </div>
                ))}
              </div>

              {PLAN_DAYS.map((day) => {
                const dayEvents = PLAN_INITIAL_EVENTS.filter((ev) => ev.day === day.id)
                const dayPlaced = placedTasks.filter((t) => t.day === day.id)
                const colBg =
                  dragOverDay === day.id
                    ? 'bg-[color-mix(in_oklab,var(--v2-word-orange)_10%,transparent)]'
                    : day.weekend
                      ? 'bg-[color-mix(in_oklab,var(--v2-ink)_2.5%,transparent)]'
                      : 'bg-transparent'
                return (
                  <div
                    key={day.id}
                    onDragOver={(e) => {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      if (dragOverDay !== day.id) setDragOverDay(day.id)
                    }}
                    onDragLeave={(e) => {
                      if (
                        !(
                          e.relatedTarget instanceof Node &&
                          e.currentTarget.contains(e.relatedTarget)
                        )
                      )
                        setDragOverDay((prev) => (prev === day.id ? null : prev))
                    }}
                    onDrop={(e) => handleDrop(e, day.id)}
                    className={`relative flex flex-col border-s border-[var(--v2-rule)] transition-colors ${colBg}`}
                  >
                    {WEEK_HOURS.map((hour) => (
                      <div
                        key={hour}
                        className="h-[44px] shrink-0 border-t border-[var(--v2-rule)]"
                      />
                    ))}
                    {armedTaskId !== null && (
                      <button
                        type="button"
                        aria-label={`Schedule task on ${day.short} ${day.date}`}
                        onClick={() => scheduleTask(armedTaskId, day.id)}
                        className="absolute inset-0 z-[5] cursor-pointer bg-[#FF671A]/[0.03] transition-colors hover:bg-[#FF671A]/[0.09] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)]"
                      />
                    )}
                    {dayEvents.map((ev) => {
                      const isTask = ev.tone === 'task'
                      return (
                        <div
                          key={ev.id}
                          style={{ top: `${ev.topPx}px`, height: `${ev.heightPx}px` }}
                          className={`pointer-events-none absolute inset-x-[3px] z-[6] flex gap-[5px] overflow-hidden rounded-[6px] px-[6px] ${
                            isTask
                              ? 'bg-[color-mix(in_oklab,var(--v2-word-green)_18%,var(--v2-obj))] pt-[5px] pb-1'
                              : 'bg-[color-mix(in_oklab,var(--v2-word-blue)_18%,var(--v2-obj))] py-1'
                          }`}
                        >
                          <span
                            className={`w-[2px] shrink-0 rounded-[2px] ${isTask ? 'bg-[var(--v2-word-green)]' : 'bg-[var(--v2-word-blue)]'}`}
                          />
                          <div className="flex min-w-0 flex-col">
                            <span
                              className={`v2-font-ui truncate text-[10px] font-semibold leading-[13px] ${
                                isTask
                                  ? 'text-[var(--v2-word-green)]'
                                  : 'text-[var(--v2-word-blue)]'
                              }`}
                            >
                              {ev.title}
                            </span>
                            {ev.time && (
                              <span className="v2-font-ui text-[9px] leading-[12px] text-[var(--v2-ink-soft)]">
                                {ev.time}
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    {dayPlaced.map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        title="Click to return to unscheduled tray"
                        onClick={() => {
                          setShowPreview(false)
                          setPlacedTasks((prev) => prev.filter((item) => item.id !== task.id))
                        }}
                        style={{ top: `${task.topPx}px`, height: '24px' }}
                        className="absolute inset-x-[3px] z-10 flex cursor-pointer items-center gap-[5px] overflow-hidden rounded-[6px] bg-[color-mix(in_oklab,var(--v2-word-green)_18%,var(--v2-obj))] px-[6px] pt-[5px] pb-1 text-start transition-colors hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                      >
                        <span className="h-full w-[2px] shrink-0 rounded-[2px] bg-[var(--v2-word-green)]" />
                        <span className="v2-font-ui truncate text-[10px] font-semibold leading-[13px] text-[var(--v2-word-green)]">
                          {task.title}
                        </span>
                      </button>
                    ))}
                    {day.today && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute -start-[4px] end-0 top-[119px] z-[8] flex h-2 items-center"
                      >
                        <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-[#FF671A]" />
                        <span className="h-[1.5px] flex-1 bg-[#FF671A]" />
                      </div>
                    )}
                    {showPreview && day.id === 'fri' && (
                      <>
                        <button
                          type="button"
                          aria-label="Drop Book the sardine place on Friday at 5 PM"
                          onClick={() => scheduleTask('sardine', 'fri', 178)}
                          className="absolute inset-x-[3px] top-[178px] z-[9] h-[30px] cursor-pointer rounded-[6px] border-[1.5px] border-dashed border-[var(--v2-word-orange)] bg-[color-mix(in_oklab,var(--v2-word-orange)_14%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                        />
                        <button
                          type="button"
                          draggable
                          onDragStart={(e) => handleDragStart(e, 'sardine')}
                          onClick={() => scheduleTask('sardine', 'fri', 178)}
                          className="v2-font-ui absolute start-[18px] top-[163px] z-20 inline-flex h-[36px] origin-top -rotate-3 cursor-grab items-center gap-[7px] rounded-[8px] border border-[color-mix(in_oklab,var(--v2-word-orange)_45%,transparent)] bg-[var(--v2-sheet)] px-[10px] text-[12px] font-semibold leading-[16px] whitespace-nowrap text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow-lift)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                        >
                          <TaskStatusGlyph variant="progress-amber" size={13} />
                          <span>Book the sardine place</span>
                        </button>
                        <svg
                          width="18"
                          height="22"
                          viewBox="0 0 18 22"
                          aria-hidden="true"
                          className="pointer-events-none absolute start-[122px] top-[185px] z-20"
                        >
                          <path
                            d="M1 1l15 11-6.5 1.2L13 20l-2.6 1.2-3.4-6.9L1 18z"
                            fill="#1D2521"
                            stroke="#FFFFFF"
                            strokeWidth="1.2"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        {!hasScrolledWeek && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 end-0 w-9 rounded-e-[18px] bg-linear-to-l from-[var(--v2-obj)] to-transparent md:hidden"
          />
        )}
      </div>
      <p className="v2-font-ui -mt-1.5 text-end text-[11.5px] leading-4 text-[var(--v2-ink-faint)] md:hidden">
        {hasScrolledWeek
          ? 'Tap a task above, then tap a day'
          : 'Tap a task to place · Swipe week →'}
      </p>
    </div>
  )
}
