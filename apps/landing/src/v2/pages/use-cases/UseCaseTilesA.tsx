import {
  AlertCircle,
  Archive,
  Calendar,
  CheckSquare,
  Clock,
  FileText,
  Folder,
  Link2,
  Lock,
  Mic,
  Paperclip,
  Plus,
  Sparkles,
  Table2
} from 'lucide-react'
import { BentoTile, PriorityBarsGlyph, TaskStatusGlyph } from '@/v2/components/V2Primitives'

export function KnowledgeWorkersBento() {
  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-[2fr_1fr]">
      <BentoTile
        title="Link as you type."
        description="Type [[ and pick a note. Backlinks write themselves, both ways."
      >
        <div className="relative flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] px-5 pt-5 pb-6 shadow-[var(--v2-obj-shadow)] sm:px-7">
          <span className="v2-font-ui text-[12px] text-[var(--v2-ink-faint)]">
            travel / Lisbon weekend
          </span>
          <span className="v2-font-heading text-[26px] font-medium leading-9 tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[30px]">
            Lisbon weekend
          </span>
          <div className="flex flex-wrap gap-1.5">
            <span className="v2-feature-badge rounded-full px-2.5" data-badge-tone="rose">
              travel
            </span>
            <span className="v2-feature-badge rounded-full px-2.5" data-badge-tone="sky">
              lisbon
            </span>
          </div>
          <p className="v2-font-ui pt-1 text-[14.5px] leading-6 text-[var(--v2-ink)]">
            Friday dinner at the sardine place Mina liked. Ferry to Cacilhas on Saturday morning,
            then lunch near <span className="font-medium text-[var(--v2-accent)]">[[Lis</span>
          </p>

          {/* Autocomplete popover */}
          <div className="v2-font-ui mt-1 flex flex-col rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-1.5 shadow-[var(--v2-obj-shadow-lift)] sm:ms-auto sm:w-[290px]">
            <div className="flex h-8.5 items-center gap-2 rounded-[7px] bg-[var(--v2-badge-warm-bg)] px-2.25">
              <FileText className="size-3.5 shrink-0 text-[var(--v2-accent)]" aria-hidden="true" />
              <span className="flex-1 truncate text-[13px] font-medium text-[var(--v2-ink)]">
                Lisbon Notes
              </span>
              <span className="text-[11px] text-[var(--v2-ink-soft)]">travel</span>
            </div>
            <div className="flex h-8.5 items-center gap-2 px-2.25">
              <FileText
                className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]"
                aria-hidden="true"
              />
              <span className="flex-1 truncate text-[13px] text-[var(--v2-ink)]">
                A local’s guide to Lisbon
              </span>
              <span className="text-[11px] text-[var(--v2-ink-faint)]">reading</span>
            </div>
            <div className="flex h-8.5 items-center gap-2 px-2.25">
              <Plus className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]" aria-hidden="true" />
              <span className="text-[13px] text-[var(--v2-ink-soft)]">Create “Lis”</span>
            </div>
            <div className="flex h-7 items-center border-t border-[var(--v2-rule)] px-2.25 text-[11px] text-[var(--v2-ink-faint)]">
              Type | to name the link
            </div>
          </div>
        </div>
      </BentoTile>

      <BentoTile
        title="Properties that work."
        description="Status, project, dates and relations, listed live by a View block."
      >
        <div className="v2-font-ui flex flex-col rounded-[16px] bg-[var(--v2-sheet)] px-4 py-3 shadow-[var(--v2-obj-shadow)]">
          <div className="flex h-9 items-center gap-2.5">
            <Folder className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]" aria-hidden="true" />
            <span className="w-15.5 shrink-0 text-[12px] text-[var(--v2-ink-soft)]">Project</span>
            <span className="v2-feature-badge" data-badge-tone="sky">
              Lisbon Weekend
            </span>
          </div>
          <div className="flex h-9 items-center gap-2.5">
            <Clock className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]" aria-hidden="true" />
            <span className="w-15.5 shrink-0 text-[12px] text-[var(--v2-ink-soft)]">Status</span>
            <span className="v2-feature-badge" data-badge-tone="stone">
              In progress
            </span>
          </div>
          <div className="flex h-9 items-center gap-2.5">
            <Link2 className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]" aria-hidden="true" />
            <span className="w-15.5 shrink-0 text-[12px] text-[var(--v2-ink-soft)]">Relation</span>
            <span className="v2-feature-badge" data-badge-tone="peach">
              Ferry to Cacilhas
            </span>
          </div>
          <div className="flex h-9 items-center gap-2.5">
            <Calendar className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]" aria-hidden="true" />
            <span className="w-15.5 shrink-0 text-[12px] text-[var(--v2-ink-soft)]">Date</span>
            <span className="text-[12px] text-[var(--v2-ink)]">Fri, Aug 7</span>
          </div>
          <div className="mt-1 flex h-10 items-center gap-2 border-t border-[var(--v2-rule)]">
            <Table2 className="size-3.5 shrink-0 text-[var(--v2-accent)]" aria-hidden="true" />
            <span className="flex-1 text-[12px] font-medium text-[var(--v2-ink)]">
              View · #travel
            </span>
            <span className="text-[12px] text-[var(--v2-ink-faint)]">12 notes</span>
          </div>
        </div>
      </BentoTile>
    </div>
  )
}

export function StudentsBento() {
  const days = [
    { day: 'Mon', num: '3', event: 'CS 201 lecture', tone: 'sky' as const },
    { day: 'Tue', num: '4', event: 'Reading group', tone: 'sage' as const },
    { day: 'Wed', num: '5', today: true, event: 'Lab report due', tone: 'peach' as const },
    { day: 'Thu', num: '6', event: 'Seminar notes', tone: 'lilac' as const },
    { day: 'Fri', num: '7', event: 'Problem set 4', tone: 'rose' as const }
  ]

  const todayTasks = [
    {
      title: 'Submit Biology lab report',
      meta: 'Today · BIO 104',
      status: 'overdue' as const,
      prio: 'high' as const
    },
    {
      title: 'Review lecture 8 flashcards',
      meta: 'Today · CS 201',
      status: 'progress-amber' as const,
      prio: 'medium' as const
    },
    {
      title: 'Outline history essay',
      meta: 'Thu · HIS 210',
      status: 'todo' as const,
      prio: 'medium' as const
    },
    {
      title: 'Summary for Ch. 6 notes',
      meta: 'Done',
      status: 'done' as const,
      prio: 'low' as const
    }
  ]

  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-[2fr_1fr]">
      <BentoTile
        title="Drag tasks onto days."
        description="Your tasks and your Google, CalDAV or Mac calendars share one week."
      >
        <div className="v2-font-ui flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-[var(--v2-ink-soft)]">Unscheduled</span>
            <span className="inline-flex h-7.5 items-center gap-1.5 rounded-[9px] border-[1.5px] border-dashed border-[var(--v2-rule-strong)] px-2.5 text-[12px] text-[var(--v2-ink-faint)]">
              <TaskStatusGlyph variant="todo" size={12} />
              Revise calculus proofs
            </span>
            <span className="inline-flex h-7.5 items-center gap-1.5 rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 text-[12px] text-[var(--v2-ink)]">
              <TaskStatusGlyph variant="todo" size={12} />
              Email TA about lab
            </span>
          </div>

          <div className="overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
            <div className="grid grid-cols-5 border-b border-[var(--v2-rule)]">
              {days.map((d) => (
                <div
                  key={d.day}
                  className="flex items-center justify-center gap-1 border-e border-[var(--v2-rule)] py-2.5 last:border-e-0"
                >
                  <span className="text-[11px] text-[var(--v2-ink-soft)]">{d.day}</span>
                  <span
                    className={`flex size-5 items-center justify-center rounded-full text-[11px] font-semibold ${
                      d.today ? 'bg-[var(--v2-accent)] text-white' : 'text-[var(--v2-ink)]'
                    }`}
                  >
                    {d.num}
                  </span>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-5 gap-1.5 p-2.5">
              {days.map((d) => (
                <div
                  key={d.day}
                  className="flex min-h-[120px] flex-col gap-1.5 rounded-[10px] bg-[var(--v2-surface-subtle)] p-1.5"
                >
                  <span
                    className="v2-feature-badge h-auto whitespace-normal py-1 text-[10.5px] leading-3.5"
                    data-badge-tone={d.tone}
                  >
                    {d.event}
                  </span>
                  {d.today && (
                    <span className="rounded-[6px] border border-[var(--v2-accent)] bg-[var(--v2-badge-warm-bg)] px-1.5 py-1 text-[10px] font-medium leading-3.5 text-[var(--v2-badge-warm-fg)]">
                      14:00 Study block
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </BentoTile>

      <BentoTile
        title="Today, already sorted."
        description="Overdue, due today, and upcoming coursework in one calm list."
      >
        <div className="v2-font-ui flex flex-col divide-y divide-[var(--v2-rule)] rounded-[16px] bg-[var(--v2-sheet)] px-4 py-1 shadow-[var(--v2-obj-shadow)]">
          {todayTasks.map((task) => (
            <div key={task.title} className="flex items-center gap-2.5 py-3">
              <TaskStatusGlyph variant={task.status} size={14} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={`truncate text-[12.5px] font-medium ${
                    task.status === 'done'
                      ? 'text-[var(--v2-ink-faint)] line-through'
                      : 'text-[var(--v2-ink)]'
                  }`}
                >
                  {task.title}
                </span>
                <span className="text-[11px] text-[var(--v2-ink-soft)]">{task.meta}</span>
              </div>
              <PriorityBarsGlyph level={task.prio} />
            </div>
          ))}
        </div>
      </BentoTile>
    </div>
  )
}

export function FreelancersBento() {
  const columns = [
    {
      name: 'To Do',
      dot: 'bg-[var(--v2-ink-faint)]',
      cards: [
        {
          title: 'Draft homepage copy',
          tags: [
            { label: 'Thu', tone: 'stone' as const },
            { label: 'High', tone: 'peach' as const }
          ]
        },
        {
          title: 'Send invoice #014',
          tags: [
            { label: 'Fri', tone: 'stone' as const },
            { label: 'Harbor Studio', tone: 'sky' as const }
          ]
        }
      ]
    },
    {
      name: 'In Progress',
      dot: 'bg-[#F59E0B]',
      cards: [
        {
          title: 'Logo, second round',
          tags: [
            { label: 'Today', tone: 'peach' as const },
            { label: 'High', tone: 'peach' as const }
          ]
        },
        { title: 'Notes from the kickoff call', tags: [{ label: 'Note', tone: 'stone' as const }] }
      ]
    },
    {
      name: 'Done',
      dot: 'bg-[var(--v2-green)]',
      cards: [
        { title: 'Moodboard', tags: [{ label: 'Mon', tone: 'stone' as const }] },
        { title: 'Contract signed', tags: [{ label: 'Oct 30', tone: 'stone' as const }] }
      ]
    }
  ]

  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-[2fr_1fr]">
      <BentoTile
        title="Plan deliverables on a board."
        description="Drag a card from To Do to Done. Group by status, priority, project or due date."
      >
        <div className="v2-font-ui flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="size-2.25 rounded-[3px] bg-[#0EA5E9]" />
              <span className="text-[13.5px] font-bold text-[var(--v2-ink)]">
                Harbor Studio website
              </span>
            </div>
            <div className="flex items-center gap-0.5 rounded-[8px] bg-[var(--v2-tile)] p-0.5 text-[11px]">
              <span className="px-2 py-0.5 text-[var(--v2-ink-soft)]">List</span>
              <span className="rounded-[6px] bg-[var(--v2-sheet)] px-2 py-0.5 font-semibold text-[var(--v2-ink)]">
                Board
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {columns.map((col) => (
              <div
                key={col.name}
                className="flex flex-col gap-2 rounded-[12px] bg-[var(--v2-surface-subtle)] p-2.5"
              >
                <div className="flex items-center gap-1.5 px-0.5 pb-0.5 text-[11px]">
                  <span className={`size-2 rounded-full ${col.dot}`} />
                  <span className="font-semibold text-[var(--v2-ink)]">{col.name}</span>
                  <span className="text-[var(--v2-ink-faint)]">{col.cards.length}</span>
                </div>
                {col.cards.map((card) => (
                  <div
                    key={card.title}
                    className="flex flex-col gap-2 rounded-[10px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.75 py-2.5"
                  >
                    <span className="text-[12px] font-medium leading-4 text-[var(--v2-ink)]">
                      {card.title}
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {card.tags.map((t) => (
                        <span
                          key={t.label}
                          className="v2-feature-badge h-4.5 px-1.5 text-[10px]"
                          data-badge-tone={t.tone}
                        >
                          {t.label}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </BentoTile>

      <BentoTile
        title="Projects hold everything."
        description="Notes, deliverables, rates and deadlines linked in one place per client."
      >
        <div className="v2-font-ui flex flex-col gap-2.5 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
          <div className="flex items-center justify-between border-b border-[var(--v2-rule)] pb-2.5">
            <span className="text-[13px] font-semibold text-[var(--v2-ink)]">Harbor Studio</span>
            <span className="v2-feature-badge" data-badge-tone="sage">
              Active
            </span>
          </div>
          {[
            { label: 'Kickoff call notes.md', kind: 'Note' },
            { label: 'Brand guidelines v2.pdf', kind: 'File' },
            { label: '6 tasks · 2 done', kind: 'Board' },
            { label: 'Retainer · Due Nov 30', kind: 'Property' }
          ].map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-2 text-[12px]">
              <span className="truncate text-[var(--v2-ink)]">{row.label}</span>
              <span className="shrink-0 text-[11px] text-[var(--v2-ink-faint)]">{row.kind}</span>
            </div>
          ))}
        </div>
      </BentoTile>
    </div>
  )
}

export function AdhdBrainsBento() {
  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-3">
      {/* Tile 1 */}
      <BentoTile
        title="Capture from anywhere."
        description="Paste a link, type a thought, drop a file or record a voice memo."
      >
        <div className="v2-font-ui flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
          <div className="flex h-11 items-center gap-2 border-b border-[var(--v2-rule)] px-3">
            <FileText className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]" aria-hidden="true" />
            <span className="flex-1 truncate text-[12px] text-[var(--v2-ink)]">
              alfama-tasca.pt/menu
            </span>
            <Paperclip className="size-3.5 text-[var(--v2-ink-faint)]" aria-hidden="true" />
            <Mic className="size-3.5 text-[var(--v2-ink-faint)]" aria-hidden="true" />
          </div>
          <div className="flex flex-col gap-1.5 px-3 py-2.5">
            <div className="flex items-center gap-2 py-1 text-[12.5px]">
              <Mic className="size-3.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
              <span className="flex-1 truncate text-[var(--v2-ink)]">Voice memo — 22:14</span>
              <span className="text-[11px] text-[var(--v2-badge-warm-accent)]">
                Transcribing...
              </span>
            </div>
            <div className="flex items-center gap-2 py-1 text-[12.5px]">
              <Link2
                className="size-3.5 shrink-0 text-[var(--v2-word-violet)]"
                aria-hidden="true"
              />
              <span className="flex-1 truncate text-[var(--v2-ink)]">Four Thousand Weeks</span>
            </div>
            <div className="flex items-center gap-2 rounded-[8px] bg-[var(--v2-badge-warm-bg)] px-2.5 py-2 text-[11.5px] text-[var(--v2-badge-warm-fg)]">
              <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Already captured: “Four Thousand Weeks”</span>
            </div>
          </div>
        </div>
      </BentoTile>

      {/* Tile 2 */}
      <BentoTile
        title="It knows where things go."
        description="Suggestions come from a model on your device and learn how you file."
      >
        <div className="v2-font-ui flex flex-col gap-2 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
          <div className="flex items-center justify-between pb-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              File to
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--v2-badge-warm-accent)]">
              <Sparkles className="size-3" aria-hidden="true" />
              AI
            </span>
          </div>
          <div className="flex h-9.5 items-center justify-between rounded-[9px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-2.75 text-[12.5px]">
            <span className="font-medium text-[var(--v2-ink)]">Recipes</span>
            <span className="text-[11px] font-medium text-[var(--v2-badge-warm-accent)]">
              Strong match
            </span>
          </div>
          <div className="flex h-9.5 items-center justify-between rounded-[9px] border border-[var(--v2-rule)] px-2.75 text-[12.5px]">
            <span className="font-medium text-[var(--v2-ink)]">Weeknight cooking</span>
            <span className="text-[11px] text-[var(--v2-ink-faint)]">Likely match</span>
          </div>
          <div className="flex h-9.5 items-center justify-between rounded-[9px] border border-[var(--v2-rule)] px-2.75 text-[12.5px]">
            <span className="font-medium text-[var(--v2-ink)]">Travel</span>
            <span className="text-[11px] text-[var(--v2-ink-faint)]">Weak match</span>
          </div>
          <div className="flex items-center gap-1.5 pt-0.5 text-[11px] text-[var(--v2-ink-faint)]">
            <Lock className="size-3" aria-hidden="true" />
            <span>Runs locally on your device</span>
          </div>
        </div>
      </BentoTile>

      {/* Tile 3 */}
      <BentoTile
        title="Turn it into anything."
        description="File an inbox item as a note, turn it into a task, snooze it for later, or archive."
      >
        <div className="v2-font-ui flex flex-col gap-2 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
          {[
            { icon: FileText, label: 'Convert to note', key: 'N' },
            { icon: CheckSquare, label: 'Turn into a task', key: 'T' },
            { icon: Clock, label: 'Snooze until tomorrow', key: 'S' },
            { icon: Archive, label: 'Archive item', key: 'E' }
          ].map((action) => (
            <div
              key={action.label}
              className="flex items-center justify-between rounded-[9px] border border-[var(--v2-rule)] px-3 py-2 text-[12.5px]"
            >
              <span className="flex items-center gap-2 text-[var(--v2-ink)]">
                <action.icon className="size-3.5 text-[var(--v2-ink-soft)]" aria-hidden="true" />
                <span>{action.label}</span>
              </span>
              <kbd className="v2-font-mono flex size-5.5 items-center justify-center rounded-[5px] bg-[var(--v2-tile)] text-[10.5px] text-[var(--v2-ink-soft)]">
                {action.key}
              </kbd>
            </div>
          ))}
        </div>
      </BentoTile>
    </div>
  )
}
