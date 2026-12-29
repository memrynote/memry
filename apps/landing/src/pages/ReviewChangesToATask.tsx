import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/review-changes-to-a-task'

const sections = [
  {
    id: 'open-task-activity',
    title: 'Open task activity',
    content: (
      <>
        <p>
          When a task’s deadline changes, check its history before you act on the old date. In
          Harbor Beta, Nina times how long it takes the buyer and cashier to agree which Oak Bakery
          bag can leave. Maya checks the history of <strong>Run the bakery handoff</strong> before
          confirming the session with Jo.
        </p>
        <ol>
          <li>
            Open your vault in the desktop app, go to <strong>Tasks</strong>, and click an existing
            task to open its details.
          </li>
          <li>
            Scroll to <strong>Activity</strong>. The preview shows up to three recent entries,
            newest first.
          </li>
          <li>
            If more entries are available, click the button that shows the total, such as{' '}
            <strong>Show all 7</strong>. The full timeline groups entries by day, newest first.
          </li>
        </ol>
        <a href={`${mediaRoot}/activity-preview.webp`} className="block w-fit cursor-zoom-in">
          <img
            src={`${mediaRoot}/activity-preview.webp`}
            width="266"
            height="164"
            alt="The task details show Activity with three recent entries and a Show all 7 button."
          />
        </a>
      </>
    )
  },
  {
    id: 'read-and-filter-changes',
    title: 'Read and filter changes',
    content: (
      <>
        <p>
          When a row shows two values, read the old value first and the new value after the arrow.
          When Maya moves the handoff deadline, the <strong>Due date</strong> row shows{' '}
          <strong>Jan 4, 2027 → Jan 6, 2027</strong>. The day heading tells her when she made the
          edit, not when the handoff is due.
        </p>
        <p>
          In the full timeline, open <strong>All changes</strong> and choose{' '}
          <strong>Updated</strong> to find the due date edit or check whether Maya raised the
          priority from Medium to High. The filter does not change the preview in the task details.
        </p>
        <a href={`${mediaRoot}/updated-timeline.webp`} className="block w-fit cursor-zoom-in">
          <img
            src={`${mediaRoot}/updated-timeline.webp`}
            width="420"
            height="447"
            alt="With Updated selected, Run the bakery handoff shows the due date moving from January 4 to January 6, 2027, and the priority rising from Medium to High."
          />
        </a>
        <p>
          Choose <strong>Completed</strong> or <strong>Reopened</strong> to narrow the timeline to
          that action. Both filters show rows labeled <strong>Completion</strong>. Return to{' '}
          <strong>All changes</strong> to see those entries together.
        </p>
        <p>
          <strong>You</strong> identifies an entry from this device. <strong>Another device</strong>{' '}
          does not name the device. If two devices edit the same field and sync keeps one edit over
          the other, look under <strong>Replaced</strong>. A row labeled{' '}
          <strong>Replaced by another device</strong> crosses out the discarded value.
        </p>
      </>
    )
  },
  {
    id: 'know-what-history-keeps',
    title: 'Know what history keeps',
    content: (
      <ul>
        <li>
          Reordering a task within the same list does not add an entry. Moving the task to a
          different project does.
        </li>
        <li>
          A <strong>Description</strong> entry gives the change in length, such as{' '}
          <strong>+20 chars</strong> when Maya adds an instruction about the 10:30 bag. When she
          replaces 10:30 with 11:00, the row says <strong>reworded</strong>. Neither entry shows the
          old or new wording.
        </li>
        <li>
          Structured settings such as <strong>Repeat</strong> can show <strong>changed</strong>{' '}
          without showing the rule. Check the task details for the current setting.
        </li>
        <li>
          MemryNote removes activity older than 90 days. The timeline does not undo edits. If you
          need an earlier due date back, set it again in the task details.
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
          <Link to="/features/tasks">Manage tasks and projects</Link>
        </li>
        <li>
          <Link to="/features/set-a-start-date-for-a-task">Set a start date for a task</Link>
        </li>
        <li>
          <Link to="/features/set-task-dates-with-natural-language">
            Set task dates with natural language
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

export function ReviewChangesToATaskPage() {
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
      <PageHead page="reviewChangesToATask" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/tasks">Tasks and projects</Link>
          </nav>
          <h1>Review changes to a task</h1>
          <p>
            See what changed on a desktop task, when it changed, and what the history leaves out.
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
