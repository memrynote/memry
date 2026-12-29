import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { TodoistImportIllustration } from '@/v2/pages/guides/TodoistImportIllustration'

const sections = [
  {
    id: 'export-a-project-csv',
    title: 'Export a project CSV',
    content: (
      <>
        <ol>
          <li>
            In Todoist, open a project and choose{' '}
            <strong>⋯ → Export as a template → Export as CSV</strong>. Repeat for each project you
            want to move.
          </li>
          <li>
            Keep the files as <code>.csv</code>. The filename without the extension becomes the
            project name in MemryNote. A Todoist backup ZIP is not a supported input.
          </li>
        </ol>
        <p className="guide-example">
          To follow the example, download the synthetic{' '}
          <a href="/guides/import-tasks-from-todoist/Lisbon%20route%20proof.csv" download>
            Lisbon route proof CSV
          </a>{' '}
          and{' '}
          <a href="/guides/import-tasks-from-todoist/Lisbon%20follow-up.csv" download>
            Lisbon follow-up CSV
          </a>
          .
        </p>
      </>
    )
  },
  {
    id: 'review-the-previews',
    title: 'Review the previews',
    content: (
      <>
        <ol start={3}>
          <li>
            Open a vault in MemryNote on macOS, Windows, or Linux. Go to{' '}
            <strong>Settings → Import</strong> and click <strong>Import</strong> next to{' '}
            <strong>Todoist</strong>. You don’t need to connect a Todoist account in MemryNote.
          </li>
          <li>
            In <strong>Import from Todoist</strong>, click <strong>Choose file…</strong> and select
            one or more project CSVs. Check the name, counts, and sample task titles for each file.
            Expand <strong>Warnings</strong> if it appears.
          </li>
        </ol>
        <TodoistImportIllustration frame="preview" />
      </>
    )
  },
  {
    id: 'open-the-new-projects',
    title: 'Open the new projects',
    content: (
      <>
        <ol start={5}>
          <li>
            Click <strong>Import</strong>. In <strong>Import complete</strong>, review the number of
            imported items and any failures, then click <strong>Done</strong>.
          </li>
          <li>
            Find each new project under <strong>Projects</strong> in the sidebar. Review the
            imported tasks in the project’s <strong>Tasks</strong> tab. In this example,{' '}
            <strong>Check the Graça stop</strong> is a subtask in{' '}
            <strong>Lisbon route proof</strong>, while <strong>Send the route to the group</strong>{' '}
            is in <strong>Lisbon follow-up</strong>.
          </li>
        </ol>
        <TodoistImportIllustration frame="result" />
        <p>
          Import each file once. Re-importing it creates another project rather than updating the
          first.
        </p>
      </>
    )
  },
  {
    id: 'check-what-carried-over',
    title: 'Check what carried over',
    content: (
      <ul className="space-y-2">
        <li>
          Titles, descriptions, priorities, and subtasks carry over. Section headings don’t become
          groups; tasks in those sections go directly into the project.
        </li>
        <li>
          Task comments are appended to the description. Attachment links can carry over, but the
          files aren’t downloaded. A comment with no preceding task is a preview skip, not a failed
          task write in the final summary.
        </li>
        <li>
          Dates are best-effort. Relative dates like <code>tomorrow</code> are resolved on the day
          you import. A phrase like <code>every day</code> warns in preview and doesn’t create a
          repeat rule. Without a usable deadline in the CSV, that task has no due date.
        </li>
        <li>
          Labels like <code>@lisbon</code> stay in the task title, not in MemryNote’s tags.
          Completed tasks aren’t part of the Todoist project CSV.
        </li>
      </ul>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/group-and-sort-tasks">Group and sort tasks</Link>
        </li>
        <li>
          <Link to="/features/break-a-task-into-subtasks">Break a task into subtasks</Link>
        </li>
        <li>
          <Link to="/features/review-a-project-in-the-project-hub">
            Review a project in the project hub
          </Link>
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
  const readingLine = window.innerHeight * 0.25
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function ImportTasksFromTodoistPage() {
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
      <PageHead page="importTasksFromTodoist" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import tasks from Todoist</h1>
          <p>
            Bring your Todoist tasks into MemryNote on desktop. Each project CSV creates a new
            project in your open vault.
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
