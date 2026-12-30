import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'group-tasks-by-project',
    title: 'Group tasks by project',
    content: (
      <>
        <p>
          Before Lea can sign off on the Winter Issue proof, Maya needs to check that the bench
          photograph is cleared for print. Grouping by project puts that task beside the print ad
          without hiding work from her other projects.
        </p>
        <ol>
          <li>
            In the desktop app, open <strong>Tasks</strong>. Set the scope to <strong>All</strong>,
            select <strong>All projects</strong>, and switch to <strong>List view</strong>. Start
            without any active filters to compare the views below.
          </li>
          <li>
            Click <strong>Group by</strong>, the layers icon next to <strong>Filter</strong>. Choose{' '}
            <strong>Project</strong>, then click outside the picker. The list shows a heading and a
            task count for each project represented in the results.
          </li>
        </ol>
        <a href="/guides/group-and-sort-tasks/project.webp" className="block cursor-zoom-in">
          <img
            src="/guides/group-and-sort-tasks/project.webp"
            width="1550"
            height="518"
            alt="Project is selected in Group by. Night Bus EP, Print desk, and Winter Issue each have a heading with three tasks."
          />
        </a>
        <p>
          Look for <strong>Clear the bench photograph for print</strong> and{' '}
          <strong>Design the print ad</strong> under the Winter Issue project. Neither task has
          moved to a different project; only its place in the list has changed. Choose{' '}
          <strong>Priority</strong> instead when you want to review urgent work across projects
          rather than work through one project at a time.
        </p>
      </>
    )
  },
  {
    id: 'sort-tasks-by-title',
    title: 'Sort tasks by title',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Group by</strong> again and choose <strong>Title</strong>. The project
            headings disappear and the tasks form one alphabetical list.
          </li>
          <li>
            At the bottom of the picker, click the up arrow for <strong>Ascending</strong> (A to Z),
            or the down arrow for <strong>Descending</strong> (Z to A). With Title selected, the
            same tasks stay in view; only their order changes.
          </li>
        </ol>
        <a href="/guides/group-and-sort-tasks/title.webp" className="block cursor-zoom-in">
          <img
            src="/guides/group-and-sort-tasks/title.webp"
            width="1550"
            height="420"
            loading="lazy"
            alt="Title is selected with Descending active. The flat list starts with Walk the route and ends with Check on earbuds."
          />
        </a>
        <p>
          The picker uses one field at a time. You can group by <strong>Project</strong> or sort by{' '}
          <strong>Title</strong>, but you can’t keep project headings and choose title order within
          them. To return to sections such as <strong>Overdue</strong> and <strong>Today</strong>,
          choose <strong>Due date</strong> and <strong>Ascending</strong>.
        </p>
      </>
    )
  },
  {
    id: 'filter-without-changing-sort',
    title: 'Filter without changing the sort',
    content: (
      <>
        <p>
          Grouping creates sections. Sorting changes what comes first. Filtering changes which tasks
          qualify to be shown.
        </p>
        <p>
          Leave <strong>Title</strong> selected. Open <strong>Filter</strong> →{' '}
          <strong>Project</strong> and select the Winter Issue project. Now only that project’s
          tasks are shown, still in the title order you picked. Remove the project filter chip to
          bring back the other projects without changing the sort.
        </p>
        <p>
          If a task seems to be missing, check the project and date scopes as well as the filter
          chips. Switching <strong>Group by</strong> won’t bring a task back into a scope it doesn’t
          match.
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
          <Link to="/features/switch-between-list-and-kanban-views">
            Switch between list and Kanban views
          </Link>
        </li>
        <li>
          <Link to="/features/build-and-save-a-task-filter">Build and save a task filter</Link>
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

export function GroupAndSortTasksPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="groupAndSortTasks" />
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
          <h1>Group and sort tasks</h1>
          <p>
            Review tasks project by project, switch to an alphabetical list, or narrow that list
            without changing its order in MemryNote on desktop.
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
