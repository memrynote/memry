import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'switch-views',
    title: 'Switch views in Tasks',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the desktop app and choose <strong>Tasks</strong> in the sidebar.
          </li>
          <li>
            In the first toolbar menu, choose <strong>All</strong>. In the project picker beside it,
            choose a project or <strong>All projects</strong>.
          </li>
          <li>
            On the right of the toolbar, click <strong>Kanban view</strong> (the columns icon). The
            task rows become cards. Click <strong>List view</strong> (the horizontal lines) to
            return to rows without editing the tasks.
          </li>
        </ol>
        <p>
          If the switch is missing, check the first menu. <strong>Today</strong>,{' '}
          <strong>Tomorrow</strong>, <strong>Next 7 days</strong>, and <strong>Archived</strong> are
          list-only. If you leave Kanban for one of these scopes, returning to <strong>All</strong>{' '}
          brings back the board.
        </p>
      </>
    )
  },
  {
    id: 'review-the-list',
    title: 'Review deadlines in List',
    content: (
      <>
        <p>
          Before Lea signs the Winter Issue proof, Maya checks what is due. In{' '}
          <strong>List view</strong>, she can expand <strong>Design the print ad</strong> to see{' '}
          <strong>Review proof with Lea</strong> and <strong>Send PDF to printer</strong> as subtask
          rows. Click a task title to open its details.
        </p>
        <a
          href="/guides/switch-between-list-and-kanban-views/list.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/switch-between-list-and-kanban-views/list.webp"
            width="920"
            height="370"
            alt="List view shows Winter Issue by due date. Design the print ad is expanded to show its three subtasks."
          />
        </a>
        <p>
          List starts grouped by <strong>Due date</strong>. Open <strong>Group by</strong> (the
          stacked layers icon) to group rows by <strong>Priority</strong>, <strong>Status</strong>,{' '}
          <strong>Created</strong>, <strong>Project</strong>, <strong>Folder</strong>, or{' '}
          <strong>Note</strong> instead. Choose <strong>Title</strong> for a flat alphabetical list.
        </p>
      </>
    )
  },
  {
    id: 'review-the-board',
    title: 'Review progress in Kanban',
    content: (
      <>
        <p>
          Switch to <strong>Kanban view</strong> to see what has started.{' '}
          <strong>Design the print ad</strong> has one card. Its subtasks show up as progress and
          the next open subtask, not as separate cards.
        </p>
        <ol>
          <li>
            Open <strong>Group by</strong> and choose <strong>Status</strong> if the board is not
            already grouped that way. A single project uses its own status names.{' '}
            <strong>All projects</strong> uses <strong>To Do</strong>, <strong>In Progress</strong>,
            and <strong>Done</strong> across projects.
          </li>
          <li>
            Find <strong>Design the print ad</strong> under <strong>To Do</strong>. Its card shows{' '}
            <strong>Review proof with Lea</strong> as the next open subtask and <strong>1/3</strong>{' '}
            as the progress. The photograph clearance task is already under{' '}
            <strong>In Progress</strong>.
          </li>
        </ol>
        <a
          href="/guides/switch-between-list-and-kanban-views/kanban.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/switch-between-list-and-kanban-views/kanban.webp"
            width="920"
            height="370"
            loading="lazy"
            alt="The same Winter Issue tasks in status columns. The print ad card shows one of three subtasks complete and Review proof with Lea next."
          />
        </a>
        <p>
          On a status board, dragging between columns changes the task’s status. A drop into a done
          status completes the task, and moving it back to an open status reopens it. The board
          includes completed tasks that match your other filters, even if your list shows only
          active tasks.
        </p>
      </>
    )
  },
  {
    id: 'change-board-columns',
    title: 'Choose what the columns mean',
    content: (
      <>
        <p>
          The board starts with <strong>Status</strong> columns. Choose <strong>Priority</strong>,{' '}
          <strong>Due date</strong>, or <strong>Project</strong> in <strong>Group by</strong> to
          change what the columns represent. Dragging between columns can change the task’s priority
          or due date. Dropping into another project moves the task there and maps its status to
          that project’s workflow. The <strong>Project</strong> board has no column for tasks
          without a project.
        </p>
        <p>
          <strong>Created</strong>, <strong>Title</strong>, <strong>Folder</strong>, and{' '}
          <strong>Note</strong> keep status columns in Kanban. Use <strong>List view</strong> if you
          want rows grouped by source note or folder. List and Kanban remember their grouping and
          sort direction separately. Keep the list grouped by due date and the board grouped by
          status, then switch between them without resetting either.
        </p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/filters-sorting`}>Filter and sort tasks</a>
        </li>
        <li>
          <Link to="/features/break-a-task-into-subtasks">Break a task into subtasks</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/on-iphone`}>Use Tasks on iPhone</a>
        </li>
      </ul>
    )
  }
]

function subscribeToViewport(update: () => void) {
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update)
  return () => {
    window.removeEventListener('scroll', update)
    window.removeEventListener('resize', update)
  }
}

function currentSection() {
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function SwitchBetweenListAndKanbanViewsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  useEffect(() => {
    const section = sections.find(({ id }) => window.location.hash === `#${id}`)
    const target = section && document.getElementById(section.id)
    if (target) scrollToLandingTarget(target, { immediate: true })
  }, [])

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="switchBetweenListAndKanbanViews" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/tasks">Tasks</Link>
          </nav>
          <h1>Switch between list and Kanban views</h1>
          <p>
            Review deadlines in a list, then switch to a Kanban board to see the same work by status
            in MemryNote on desktop.
          </p>
        </header>
        <nav className="guide-contents" aria-label="On this page">
          <details className="min-[960px]:hidden">
            <summary className="cursor-pointer text-[var(--v2-ink)]">On this page</summary>
            <div className="mt-2 flex flex-col gap-3">{contents}</div>
          </details>
          <div className="hidden flex-col gap-2 min-[960px]:flex">
            <span>On this page</span>
            {contents}
          </div>
        </nav>
        <div>
          {sections.map(({ id, title, content }) => (
            <section key={id} id={id}>
              <h2>{title}</h2>
              {content}
            </section>
          ))}
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
