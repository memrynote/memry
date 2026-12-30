import { useState } from 'react'
import {
  BentoTile,
  ChapterHeading,
  PriorityBarsGlyph,
  RailChapter,
  TaskStatusGlyph
} from '@/v2/components/V2Primitives'
import {
  INITIAL_KANBAN_CARDS,
  INITIAL_PROJECT_STATUSES,
  PROJECT_HUB_ITEMS,
  type KanbanColumnId,
  type ProjectStatusRow
} from './tasks-data'

function StatusesTile() {
  const [statuses, setStatuses] = useState<readonly ProjectStatusRow[]>(INITIAL_PROJECT_STATUSES)
  const hasPacking = statuses.some((s) => s.id === 'packing')

  const togglePacking = () => {
    if (hasPacking) {
      setStatuses(INITIAL_PROJECT_STATUSES)
    } else {
      setStatuses([
        ...INITIAL_PROJECT_STATUSES.slice(0, 3),
        { id: 'packing', name: 'Packing', category: 'In Progress', color: '#8B5CF6' },
        INITIAL_PROJECT_STATUSES[3]
      ])
    }
  }

  return (
    <BentoTile
      title="Statuses per project."
      description="Name the steps, pick colors, drag to reorder. Each project keeps its own."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex h-10 items-center gap-1.5 px-3.5">
          <span className="size-2 shrink-0 rounded-[2px] bg-[#0EA5E9]" />
          <span className="text-[12.5px] font-semibold text-[var(--v2-ink)]">Lisbon Weekend</span>
          <span className="text-[12px] text-[var(--v2-ink-faint)]">· Statuses</span>
        </div>

        {statuses.map((row) => (
          <div
            key={row.id}
            className="flex h-[34px] items-center gap-2 border-t border-[var(--v2-rule)] px-3"
          >
            <svg
              width="10"
              height="14"
              viewBox="0 0 10 14"
              aria-hidden="true"
              className="shrink-0 text-[var(--v2-ink-faint)]"
            >
              <circle cx="3" cy="3" r="1.1" fill="currentColor" />
              <circle cx="7" cy="3" r="1.1" fill="currentColor" />
              <circle cx="3" cy="7" r="1.1" fill="currentColor" />
              <circle cx="7" cy="7" r="1.1" fill="currentColor" />
              <circle cx="3" cy="11" r="1.1" fill="currentColor" />
              <circle cx="7" cy="11" r="1.1" fill="currentColor" />
            </svg>
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: row.color }}
            />
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--v2-ink)]">
              {row.name}
            </span>
            <span className="shrink-0 text-[11px] text-[var(--v2-ink-faint)]">{row.category}</span>
          </div>
        ))}

        <button
          type="button"
          onClick={togglePacking}
          className="flex h-9 w-full cursor-pointer items-center gap-1.5 border-t border-[var(--v2-rule)] px-3.5 text-start text-[12.5px] font-medium text-[var(--v2-word-orange)] transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_3%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)]"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
            <path
              d="M12 5v14M5 12h14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
          <span>{hasPacking ? 'Reset statuses' : 'Add status'}</span>
        </button>
      </div>
    </BentoTile>
  )
}

function SubtasksTile() {
  const [doneIds, setDoneIds] = useState<readonly string[]>(['flights', 'flat', 'find-map'])

  const toggle = (id: string) => {
    setDoneIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const sardineChildrenDone =
    (doneIds.includes('find-map') ? 1 : 0) + (doneIds.includes('call-6pm') ? 1 : 0)
  const sardineComplete = sardineChildrenDone === 2
  const topCompleted =
    (doneIds.includes('flights') ? 1 : 0) +
    (doneIds.includes('flat') ? 1 : 0) +
    (sardineComplete ? 1 : 0) +
    (doneIds.includes('layers') ? 1 : 0)
  const pct = Math.round((topCompleted / 4) * 100)

  return (
    <BentoTile
      title="Subtasks, nested."
      description="Break a task down as far as it needs. Progress shows on the parent."
    >
      <div className="v2-obj v2-font-ui flex flex-col p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--v2-ink)]">
            <TaskStatusGlyph variant={topCompleted === 4 ? 'done' : 'progress-amber'} size={14} />
            <span>Plan the Lisbon weekend</span>
          </span>
          <span className="text-[11px] text-[var(--v2-ink-faint)] tabular-nums">
            {topCompleted} of 4
          </span>
        </div>

        <div className="mb-1.5 mt-2.5 flex h-1 overflow-hidden rounded-full bg-[var(--v2-surface-muted)]">
          <span
            className="h-full rounded-full bg-[var(--v2-accent)] transition-[width] duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>

        {(
          [
            { id: 'flights', label: 'Book flights' },
            { id: 'flat', label: 'Book the flat' }
          ] as const
        ).map((item) => {
          const isDone = doneIds.includes(item.id)
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => toggle(item.id)}
              className="flex h-7 cursor-pointer items-center gap-2 ps-3.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <TaskStatusGlyph variant={isDone ? 'done' : 'todo'} size={14} />
              <span
                className={`text-[12.5px] ${
                  isDone ? 'text-[var(--v2-ink-faint)] line-through' : 'text-[var(--v2-ink)]'
                }`}
              >
                {item.label}
              </span>
            </button>
          )
        })}

        <div className="flex h-7 items-center gap-2 ps-3.5">
          <TaskStatusGlyph variant={sardineComplete ? 'done' : 'todo'} size={14} />
          <span
            className={`text-[12.5px] ${
              sardineComplete ? 'text-[var(--v2-ink-faint)] line-through' : 'text-[var(--v2-ink)]'
            }`}
          >
            Book the sardine place
          </span>
          <span className="rounded-full bg-[var(--v2-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--v2-ink-soft)] tabular-nums">
            {sardineChildrenDone} of 2
          </span>
        </div>

        <div className="ms-5 flex flex-col border-s border-[var(--v2-rule)] ps-3.5">
          {(
            [
              { id: 'find-map', label: 'Find it on the map' },
              { id: 'call-6pm', label: 'Call before 6 PM' }
            ] as const
          ).map((child) => {
            const isDone = doneIds.includes(child.id)
            return (
              <button
                key={child.id}
                type="button"
                onClick={() => toggle(child.id)}
                className="flex h-7 cursor-pointer items-center gap-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <TaskStatusGlyph variant={isDone ? 'done' : 'todo'} size={14} />
                <span
                  className={`text-[12.5px] ${
                    isDone ? 'text-[var(--v2-ink-faint)] line-through' : 'text-[var(--v2-ink)]'
                  }`}
                >
                  {child.label}
                </span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => toggle('layers')}
          className="flex h-7 cursor-pointer items-center gap-2 ps-3.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          <TaskStatusGlyph variant={doneIds.includes('layers') ? 'done' : 'todo'} size={14} />
          <span
            className={`text-[12.5px] ${
              doneIds.includes('layers')
                ? 'text-[var(--v2-ink-faint)] line-through'
                : 'text-[var(--v2-ink)]'
            }`}
          >
            Pack light layers
          </span>
        </button>
      </div>
    </BentoTile>
  )
}

type ProjectHubTab = 'Overview' | 'Tasks' | 'Notes' | 'Files' | 'Events'

function ProjectHubTile() {
  const [activeTab, setActiveTab] = useState<ProjectHubTab>('Overview')
  const visibleItems =
    activeTab === 'Overview'
      ? PROJECT_HUB_ITEMS
      : PROJECT_HUB_ITEMS.filter((item) => item.tab === activeTab)

  return (
    <BentoTile
      title="Projects hold everything."
      description="Tasks, notes, files and events for one project, in one hub."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-2.5 px-3.5 pb-2.5 pt-3.5">
        <div className="flex items-center gap-2">
          <span className="size-2.5 shrink-0 rounded-[3px] bg-[#0EA5E9]" />
          <span className="text-[14px] font-bold leading-[18px] text-[var(--v2-ink)]">
            Lisbon Weekend
          </span>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex h-[5px] overflow-hidden rounded-full bg-[var(--v2-surface-muted)]">
            <span className="h-full w-[44%] rounded-full bg-[var(--v2-accent)]" />
          </div>
          <span className="text-[11px] text-[var(--v2-ink-faint)]">4 of 9 done</span>
        </div>

        <div
          role="tablist"
          aria-label="Project sections"
          className="flex gap-3 overflow-x-auto border-b border-[var(--v2-rule)]"
        >
          {(['Overview', 'Tasks', 'Notes', 'Files', 'Events'] as const).map((tab) => {
            const active = activeTab === tab
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab)}
                className={`flex h-7 shrink-0 cursor-pointer items-center border-b-2 px-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  active
                    ? 'border-[var(--v2-accent)] font-semibold text-[var(--v2-ink)]'
                    : 'border-transparent text-[var(--v2-ink-faint)] hover:text-[var(--v2-ink)]'
                }`}
              >
                {tab}
              </button>
            )
          })}
        </div>

        <div className="flex min-h-[112px] flex-col">
          {visibleItems.map((item) => (
            <div key={item.id} className="flex h-7 items-center gap-2">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: item.color }}
              />
              <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--v2-ink)]">
                {item.title}
              </span>
              <span className="shrink-0 text-[11px] text-[var(--v2-ink-faint)]">{item.meta}</span>
            </div>
          ))}
        </div>
      </div>
    </BentoTile>
  )
}

export function TasksProjectsChapter() {
  return (
    <RailChapter id="tasks-projects">
      <ChapterHeading line1="Projects that" line2="work your way." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        <StatusesTile />
        <SubtasksTile />
        <ProjectHubTile />
      </div>
    </RailChapter>
  )
}

const KANBAN_COLUMNS: readonly {
  readonly id: KanbanColumnId
  readonly label: string
  readonly dotColor: string
}[] = [
  { id: 'todo', label: 'To Do', dotColor: '#A8A29E' },
  { id: 'booking', label: 'Booking', dotColor: '#3B82F6' },
  { id: 'done', label: 'Done', dotColor: '#16A34A' }
]

const NEXT_COLUMN: Record<KanbanColumnId, KanbanColumnId> = {
  todo: 'booking',
  booking: 'done',
  done: 'todo'
}

function KanbanTile() {
  const [cards, setCards] = useState(INITIAL_KANBAN_CARDS)

  const moveCard = (cardId: string) => {
    setCards((prev) =>
      prev.map((card) =>
        card.id === cardId ? { ...card, column: NEXT_COLUMN[card.column], lifted: false } : card
      )
    )
  }

  return (
    <BentoTile
      title="List or Kanban."
      description="The same tasks as rows or cards. Drag a card to another column to change its status."
    >
      <div className="v2-obj v2-font-ui overflow-x-auto p-4">
        <div className="grid min-w-[420px] grid-cols-3 gap-2">
          {KANBAN_COLUMNS.map((col) => {
            const colCards = cards.filter((c) => c.column === col.id)
            return (
              <div
                key={col.id}
                className="flex flex-col gap-2 rounded-[11px] bg-[var(--v2-surface-subtle)] p-2"
              >
                <div className="flex h-[18px] items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: col.dotColor }}
                  />
                  <span className="text-[11.5px] font-semibold text-[var(--v2-ink)]">
                    {col.label}
                  </span>
                  <span className="text-[11px] text-[var(--v2-ink-faint)] tabular-nums">
                    {colCards.length}
                  </span>
                </div>

                {colCards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => moveCard(card.id)}
                    title="Click to move to next column"
                    className={`flex cursor-pointer flex-col gap-1.5 rounded-[9px] border bg-[var(--v2-sheet)] px-2.5 py-2 text-start transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                      card.lifted
                        ? 'rotate-[2deg] border-[var(--v2-badge-warm-border)] shadow-[var(--v2-obj-shadow-lift)]'
                        : 'border-[var(--v2-rule)]'
                    }`}
                  >
                    <span className="text-[12px] font-medium leading-[15px] text-[var(--v2-ink)]">
                      {card.title}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <PriorityBarsGlyph level={card.priority} />
                      <span className="text-[10.5px] text-[var(--v2-ink-faint)]">{card.due}</span>
                    </span>
                  </button>
                ))}
              </div>
            )
          })}
        </div>
      </div>
    </BentoTile>
  )
}

type MatchMode = 'all' | 'any' | 'none'

const MATCH_COUNTS: Record<MatchMode, number> = {
  all: 3,
  any: 11,
  none: 6
}

function FiltersTile() {
  const [matchMode, setMatchMode] = useState<MatchMode>('all')
  const [saved, setSaved] = useState(false)

  const cycleMode = () => {
    setMatchMode((prev) => (prev === 'all' ? 'any' : prev === 'any' ? 'none' : 'all'))
    setSaved(false)
  }

  return (
    <BentoTile
      title="Filters you can keep."
      description="Match all, any or none of your rules. Save a filter and it stays one click away."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-2.5 p-4">
        <div className="flex items-center gap-1.5 text-[12.5px] text-[var(--v2-ink)]">
          <span className="font-semibold">Match</span>
          <button
            type="button"
            onClick={cycleMode}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--v2-rule-strong)] px-2 text-[12px] font-medium hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span>{matchMode}</span>
            <svg
              width="10"
              height="10"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="text-[var(--v2-ink-faint)]"
            >
              <path
                d="m7 10 5 5 5-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <span>of these</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-[8px] bg-[var(--v2-surface-subtle)] px-2.5 py-1.5 text-[11.5px]">
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            Priority
          </span>
          <span className="text-[var(--v2-ink-faint)]">is any of</span>
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            High
          </span>
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            Urgent
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-[8px] bg-[var(--v2-surface-subtle)] px-2.5 py-1.5 text-[11.5px]">
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            Due date
          </span>
          <span className="text-[var(--v2-ink-faint)]">is</span>
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            This week
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-[8px] bg-[var(--v2-surface-subtle)] px-2.5 py-1.5 text-[11.5px]">
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            Project
          </span>
          <span className="text-[var(--v2-ink-faint)]">is any of</span>
          <span className="flex h-6 items-center rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2 text-[var(--v2-ink)]">
            Lisbon Weekend
          </span>
        </div>

        <div className="flex gap-3.5 ps-0.5 text-[11.5px] font-medium text-[var(--v2-word-orange)]">
          <span>+ Add rule</span>
          <span>+ Add group</span>
        </div>

        <div className="mt-auto flex items-center justify-between border-t border-[var(--v2-rule)] pt-2.5">
          <span className="text-[12px] text-[var(--v2-ink-soft)] tabular-nums">
            {MATCH_COUNTS[matchMode]} tasks match
          </span>
          <button
            type="button"
            onClick={() => setSaved((prev) => !prev)}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] bg-[var(--v2-ink)] px-2.5 text-[12px] font-medium text-[var(--v2-ground)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
              <path
                d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"
                fill="currentColor"
              />
            </svg>
            <span>{saved ? 'Saved to sidebar' : 'Save filter'}</span>
          </button>
        </div>
      </div>
    </BentoTile>
  )
}

export function TasksViewsChapter() {
  return (
    <RailChapter id="tasks-views">
      <ChapterHeading line1="A list or a board," line2="filtered to the point." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-2">
        <KanbanTile />
        <FiltersTile />
      </div>
    </RailChapter>
  )
}
