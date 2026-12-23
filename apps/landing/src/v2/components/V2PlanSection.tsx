import { useState } from 'react'
import { CALENDAR_SOURCES } from '../data/landing-v2-data'
import { parseQuickTask } from '../lib/quick-add-parser'
import type { DemoSceneId, ParsedQuickTask, QuickAddSegment, QuickAddTokenKind } from '../types'
import { V2PlanSyncCard } from './V2PlanSyncCard'
import { V2PlanWeekBoard } from './V2PlanWeekBoard'
import {
  BentoTile,
  ChapterHeading,
  DemoJumpButton,
  PriorityBarsGlyph,
  RailChapter,
  TaskStatusGlyph
} from './V2Primitives'

type SortedGroupId = 'overdue' | 'today' | 'tomorrow'
type ProjectTabId = 'overview' | 'tasks' | 'notes' | 'files' | 'events'
type ProjectCategory = Exclude<ProjectTabId, 'overview'>

const SORTED_GROUPS: readonly { id: SortedGroupId; label: string; colorVar: string }[] = [
  { id: 'overdue', label: 'Overdue', colorVar: 'var(--v2-word-red)' },
  { id: 'today', label: 'Today', colorVar: 'var(--v2-word-orange)' },
  { id: 'tomorrow', label: 'Tomorrow', colorVar: 'var(--v2-word-blue)' }
]
const SORTED_TASKS: readonly {
  id: string
  group: SortedGroupId
  title: string
  status: 'todo' | 'overdue' | 'progress-amber' | 'progress-blue'
  priority: 'high' | 'medium' | 'low'
}[] = [
  {
    id: 'tax',
    group: 'overdue',
    title: 'File the tax extension',
    status: 'overdue',
    priority: 'high'
  },
  {
    id: 'ferry',
    group: 'today',
    title: 'Check ferry times',
    status: 'progress-amber',
    priority: 'medium'
  },
  {
    id: 'sardine',
    group: 'today',
    title: 'Book the sardine place',
    status: 'progress-amber',
    priority: 'high'
  },
  {
    id: 'itinerary',
    group: 'today',
    title: 'Share itinerary with Mina',
    status: 'progress-blue',
    priority: 'medium'
  },
  {
    id: 'taxi',
    group: 'tomorrow',
    title: 'Book taxi to the airport',
    status: 'todo',
    priority: 'medium'
  },
  {
    id: 'coffee',
    group: 'tomorrow',
    title: 'Coffee with M. on Saturday',
    status: 'todo',
    priority: 'low'
  }
]
const PROJECT_TABS: readonly { id: ProjectTabId; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'notes', label: 'Notes' },
  { id: 'files', label: 'Files' },
  { id: 'events', label: 'Events' }
]
const PROJECT_HUB_ITEMS: readonly {
  id: string
  title: string
  meta: string
  category: ProjectCategory
}[] = [
  { id: 'hub-sardine', title: 'Book the sardine place', meta: 'Fri', category: 'tasks' },
  { id: 'hub-notes', title: 'Lisbon Notes', meta: 'note', category: 'notes' },
  { id: 'hub-dinner', title: 'Dinner with Mina', meta: 'Fri 8 PM', category: 'events' },
  { id: 'hub-ferry-pdf', title: 'ferry-timetable.pdf', meta: 'file', category: 'files' }
]
const TOKEN_COLOR: Record<QuickAddTokenKind, string> = {
  text: 'text-[var(--v2-ink)]',
  date: 'text-[var(--v2-word-orange)]',
  priority: 'text-[var(--v2-word-red)]',
  project: 'text-[var(--v2-word-blue)]',
  repeat: 'text-[var(--v2-word-violet)]',
  tag: 'text-[var(--v2-word-green)]',
  link: 'text-[var(--v2-word-orange)]'
}

function buildKeyedSegments(segments: readonly QuickAddSegment[]) {
  let offset = 0
  return segments.map((segment) => {
    const entry = { key: `${offset}-${segment.kind}`, segment }
    offset += segment.raw.length
    return entry
  })
}

function buildQuickAddChips(parsed: ParsedQuickTask) {
  const chips: { key: string; label: string; tone: string }[] = []
  if (parsed.dateLabel)
    chips.push({
      key: 'date',
      label: parsed.dateLabel,
      tone: 'bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] text-[var(--v2-word-orange)]'
    })
  if (parsed.priorityLabel)
    chips.push({
      key: 'priority',
      label: parsed.priorityLabel,
      tone: 'bg-[color-mix(in_oklab,var(--v2-word-red)_16%,transparent)] text-[var(--v2-word-red)]'
    })
  if (parsed.projectLabel)
    chips.push({
      key: 'project',
      label: parsed.projectLabel,
      tone: 'bg-[color-mix(in_oklab,var(--v2-word-blue)_16%,transparent)] text-[var(--v2-word-blue)]'
    })
  if (parsed.repeatLabel)
    chips.push({
      key: 'repeat',
      label: parsed.repeatLabel,
      tone: 'bg-[color-mix(in_oklab,var(--v2-word-violet)_16%,transparent)] text-[var(--v2-word-violet)]'
    })
  for (const tag of parsed.tags)
    chips.push({
      key: `tag-${tag}`,
      label: tag,
      tone: 'bg-[color-mix(in_oklab,var(--v2-word-green)_16%,transparent)] text-[var(--v2-word-green)]'
    })
  if (parsed.linkedNote)
    chips.push({
      key: 'link',
      label: parsed.linkedNote,
      tone: 'bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] text-[var(--v2-word-orange)]'
    })
  return chips
}

function ProjectItemIcon({ category }: { category: ProjectCategory }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      {category === 'tasks' && (
        <circle cx="12" cy="12" r="8" fill="none" stroke="#F59E0B" strokeWidth="1.9" />
      )}
      {category === 'notes' && (
        <path
          d="M6 3h9l4 4v14H6z"
          fill="none"
          stroke="#4DB6A5"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
      {category === 'events' && (
        <>
          <rect
            x="3"
            y="5"
            width="18"
            height="16"
            rx="2"
            fill="none"
            stroke="#4AA3C7"
            strokeWidth="1.9"
          />
          <path d="M3 10h18" fill="none" stroke="#4AA3C7" strokeWidth="1.9" strokeLinecap="round" />
        </>
      )}
      {category === 'files' && (
        <path
          d="M6 3h9l4 4v14H6zM14 3v5h5"
          fill="none"
          stroke="#DC2626"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

function SortedTasksCard() {
  const [doneIds, setDoneIds] = useState<readonly string[]>([])

  return (
    <div className="v2-obj flex flex-col overflow-hidden py-[6px]">
      {SORTED_GROUPS.map((group) => {
        const tasks = SORTED_TASKS.filter((task) => task.group === group.id)
        const remaining = tasks.filter((t) => !doneIds.includes(t.id)).length
        return (
          <div key={group.id} className="flex flex-col">
            <div className="flex h-[30px] shrink-0 items-center gap-[7px] bg-[color-mix(in_oklab,var(--v2-ink)_3.5%,transparent)] px-[10px]">
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <rect
                  x="3"
                  y="5"
                  width="18"
                  height="16"
                  rx="2"
                  fill="none"
                  stroke={group.colorVar}
                  strokeWidth="2"
                />
                <path d="M3 10h18" fill="none" stroke={group.colorVar} strokeWidth="2" />
              </svg>
              <span
                style={{ color: group.colorVar }}
                className="v2-font-ui text-[12px] font-semibold leading-[16px]"
              >
                {group.label}
              </span>
              <span className="v2-font-ui text-[11px] leading-[14px] text-[var(--v2-ink-faint)] tabular-nums">
                {remaining}
              </span>
            </div>
            {tasks.map((task) => {
              const isDone = doneIds.includes(task.id)
              return (
                <button
                  key={task.id}
                  type="button"
                  aria-pressed={isDone}
                  onClick={() =>
                    setDoneIds((prev) =>
                      prev.includes(task.id)
                        ? prev.filter((id) => id !== task.id)
                        : [...prev, task.id]
                    )
                  }
                  className="flex h-[32px] w-full shrink-0 cursor-pointer items-center gap-[9px] px-3 text-start transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)]"
                >
                  <TaskStatusGlyph variant={isDone ? 'done' : task.status} size={14} />
                  <PriorityBarsGlyph level={task.priority} />
                  <span
                    className={`v2-font-ui truncate text-[12.5px] leading-[16px] ${
                      isDone ? 'text-[var(--v2-ink-faint)] line-through' : 'text-[var(--v2-ink)]'
                    }`}
                  >
                    {task.title}
                  </span>
                </button>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

function QuickAddCard() {
  const [value, setValue] = useState('Call Mom @sunday 6pm !high +Family every week')
  const parsed = parseQuickTask(value)
  const segments = buildKeyedSegments(parsed.segments)
  const chips = buildQuickAddChips(parsed)

  return (
    <div className="v2-obj flex flex-col gap-3 overflow-hidden p-[14px]">
      <div className="rounded-[10px] border-[1.5px] border-[color-mix(in_oklab,var(--v2-word-orange)_45%,transparent)] bg-[color-mix(in_oklab,var(--v2-word-orange)_6%,transparent)] px-3 py-[10px] transition-colors focus-within:border-[var(--v2-word-orange)]">
        <div className="grid">
          <div
            aria-hidden="true"
            className="v2-font-ui pointer-events-none col-start-1 row-start-1 text-[13px] leading-[21px] break-words whitespace-pre-wrap"
          >
            {value.length === 0 ? (
              <span className="text-[var(--v2-ink-faint)]">
                Try: Call Mom @sunday 6pm !high +Family
              </span>
            ) : (
              segments.map(({ key, segment }) => (
                <span key={key} className={TOKEN_COLOR[segment.kind]}>
                  {segment.raw}
                </span>
              ))
            )}
            {value.endsWith('\n') ? '\u200B' : ''}
          </div>
          <textarea
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label="Quick add task with natural language tokens"
            rows={2}
            spellCheck={false}
            className="v2-font-ui col-start-1 row-start-1 h-full w-full resize-none overflow-hidden bg-transparent text-[13px] leading-[21px] break-words whitespace-pre-wrap text-transparent caret-[var(--v2-word-orange)] outline-none selection:bg-[#FFE3D1]/40"
          />
        </div>
      </div>

      <div className="flex min-h-[54px] flex-wrap content-start gap-[6px]">
        {chips.length > 0 ? (
          chips.map((chip) => (
            <span
              key={chip.key}
              className={`v2-font-ui inline-flex h-[24px] items-center rounded-[6px] px-2 text-[11px] font-medium leading-[14px] whitespace-nowrap ${chip.tone}`}
            >
              {chip.label}
            </span>
          ))
        ) : (
          <span className="v2-font-ui inline-flex h-[24px] items-center rounded-[6px] bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] px-2 text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
            Add @date, !priority or +project
          </span>
        )}
      </div>

      <p className="v2-font-ui text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
        @date !priority +project #tag [[note]]
      </p>
    </div>
  )
}

function ProjectHubCard() {
  const [activeTab, setActiveTab] = useState<ProjectTabId>('overview')
  const items =
    activeTab === 'overview'
      ? PROJECT_HUB_ITEMS
      : PROJECT_HUB_ITEMS.filter((i) => i.category === activeTab)

  return (
    <div className="v2-obj flex flex-col gap-[10px] overflow-hidden px-[14px] pt-[14px] pb-[10px]">
      <div className="flex items-center gap-2">
        <span className="h-[9px] w-[9px] shrink-0 rounded-[3px] bg-[var(--v2-word-blue)]" />
        <span className="v2-font-ui text-[14px] font-bold leading-[18px] text-[var(--v2-ink)]">
          Lisbon Weekend
        </span>
      </div>
      <div className="flex flex-col gap-[5px]">
        <div className="flex h-[5px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_10%,transparent)]">
          <div className="h-[5px] w-[44%] rounded-full bg-[var(--v2-word-orange)]" />
        </div>
        <span className="v2-font-ui text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
          4 of 9 done
        </span>
      </div>
      <div role="tablist" className="flex gap-3 border-b border-[var(--v2-rule)]">
        {PROJECT_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`v2-font-ui flex h-[28px] cursor-pointer items-center border-b-2 px-[2px] text-[11px] leading-[14px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
              activeTab === tab.id
                ? 'border-[var(--v2-word-orange)] font-semibold text-[var(--v2-ink)]'
                : 'border-transparent text-[var(--v2-ink-faint)] hover:text-[var(--v2-ink)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className="flex min-h-[112px] flex-col">
        {items.map((item) => (
          <div key={item.id} className="flex h-[28px] shrink-0 items-center gap-2">
            <ProjectItemIcon category={item.category} />
            <span className="v2-font-ui min-w-0 flex-1 truncate text-[12px] leading-[16px] text-[var(--v2-ink)]">
              {item.title}
            </span>
            <span className="v2-font-ui shrink-0 text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
              {item.meta}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function CalendarSourcesList() {
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(CALENDAR_SOURCES.map((source) => [source.id, source.initialEnabled]))
  )

  return (
    <div className="flex flex-col gap-2">
      {CALENDAR_SOURCES.map((source) => {
        const isEnabled = enabled[source.id]
        return (
          <button
            key={source.id}
            type="button"
            aria-pressed={isEnabled}
            onClick={() => setEnabled((prev) => ({ ...prev, [source.id]: !prev[source.id] }))}
            className={`v2-obj flex h-[50px] w-full shrink-0 cursor-pointer items-center gap-[10px] !rounded-[12px] px-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
              isEnabled ? 'ring-[1.5px] ring-[var(--v2-ink)]' : 'opacity-85 hover:opacity-100'
            }`}
          >
            <span
              style={{ backgroundColor: source.badgeBg }}
              className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[8px] text-white"
            >
              {source.icon === 'device' ? (
                <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                  <rect
                    x="4"
                    y="5"
                    width="16"
                    height="11"
                    rx="1.5"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="1.8"
                  />
                  <path
                    d="M2 19h20"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <span className="v2-font-ui text-[13px] font-bold leading-[16px]">
                  {source.badgeText}
                </span>
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="v2-font-ui text-[13px] font-semibold leading-[16px] text-[var(--v2-ink)]">
                {source.name}
              </span>
              <span className="v2-font-ui text-[11px] leading-[14px] text-[var(--v2-ink-soft)]">
                {source.detail}
              </span>
            </span>
            {isEnabled ? (
              <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)]">
                <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="m5 12 5 5 9-10"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            ) : (
              <span className="h-[18px] w-[18px] shrink-0 rounded-full border-[1.5px] border-[var(--v2-rule-strong)]" />
            )}
          </button>
        )
      })}
    </div>
  )
}

export function V2PlanSection({ onJumpToDemo }: { onJumpToDemo: (scene: DemoSceneId) => void }) {
  return (
    <RailChapter id="v2-plan">
      <ChapterHeading line1="Plan the week," line2="then go live it." />
      <div className="flex w-full max-w-[1080px] flex-col gap-[18px]">
        <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-[714fr_348fr]">
          <BentoTile
            title="Drag tasks onto days."
            description="Your tasks and your Google, CalDAV or local calendars share one week."
            titleMaxWidthClass="max-w-[620px]"
          >
            <V2PlanWeekBoard />
          </BentoTile>
          <BentoTile
            title="Today, already sorted."
            description="Overdue, today and tomorrow, each in its place. Nothing hides."
            titleMaxWidthClass="max-w-[292px]"
          >
            <SortedTasksCard />
          </BentoTile>
        </div>
        <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-2">
          <BentoTile
            title="Type it like you say it."
            description="Dates, priority, project, tags and repeats, parsed as you type."
            titleMaxWidthClass="max-w-[440px]"
          >
            <QuickAddCard />
          </BentoTile>
          <BentoTile
            title="Projects hold everything."
            description="Tasks, notes, files and events for one project, in one hub."
            titleMaxWidthClass="max-w-[440px]"
          >
            <ProjectHubCard />
          </BentoTile>
        </div>
        <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-2">
          <BentoTile
            tone="green"
            title="Sync it, and know."
            description="Two-way sync with Google and CalDAV. Every change stays encrypted in your vault and lands on all your devices."
            titleMaxWidthClass="max-w-[460px]"
          >
            <V2PlanSyncCard />
          </BentoTile>
          <BentoTile
            title="Every calendar you have."
            description="Google both ways, CalDAV, ICS feeds and your local calendars."
            titleMaxWidthClass="max-w-[440px]"
          >
            <CalendarSourcesList />
          </BentoTile>
        </div>
      </div>
      <DemoJumpButton label="See the week in the demo" scene="calendar" onJump={onJumpToDemo} />
    </RailChapter>
  )
}
