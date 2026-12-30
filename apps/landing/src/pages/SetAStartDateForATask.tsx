import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/set-a-start-date-for-a-task'

const sections = [
  {
    id: 'choose-when-to-begin',
    title: 'Choose when to begin',
    content: (
      <>
        <p>
          Open a vault in the desktop app and use an existing task. A start date is useful when you
          need to see the work before it is due. Leave it blank if the deadline is enough to plan
          by.
        </p>
        <p>
          For Studio North’s winter issue, Maya needs to check the bleed and scan the code on a
          paper proof for Lea on Wednesday. She starts <strong>Design the print ad</strong> on
          December 29 and keeps December 31 as the deadline for the press PDF.
        </p>
      </>
    )
  },
  {
    id: 'set-the-start-date',
    title: 'Set the start date',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Tasks</strong> and click the task in its project list to open its details.
          </li>
          <li>
            Click <strong>Start date</strong> and pick the day you want to begin. For the print ad,
            choose December 29. Leave the due date as it is.
          </li>
        </ol>
        <a href={`${mediaRoot}/picker.webp`} className="block w-fit cursor-zoom-in">
          <img
            src={`${mediaRoot}/picker.webp`}
            width="267"
            height="438"
            alt="The Start date picker is open for Design the print ad, with December 29 visible in the calendar."
          />
        </a>
        <ol start={3}>
          <li>
            Close and reopen the details. Check for <strong>Starts Dec 29</strong> and a separate{' '}
            <strong>Due Dec 31</strong>.
          </li>
        </ol>
        <a href={`${mediaRoot}/result.webp`} className="block w-fit cursor-zoom-in">
          <img
            src={`${mediaRoot}/result.webp`}
            width="267"
            height="270"
            alt="Design the print ad is still To Do, with Starts Dec 29 and Due Dec 31 shown separately."
          />
        </a>
        <p>
          Choosing a start date does not change the task’s status. When you begin work, change the
          status yourself if you want to track progress.
        </p>
      </>
    )
  },
  {
    id: 'check-today',
    title: 'Check Today',
    content: (
      <>
        <p>
          In <strong>Tasks</strong>, open <strong>Today</strong> on the start day. The print ad
          appears there on December 29 even though it is not due until December 31. It remains in
          Today while it is open and becomes overdue after the deadline.
        </p>
        <a href={`${mediaRoot}/today.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/today.webp`}
            width="836"
            height="197"
            alt="The Today view for Winter Issue includes Design the print ad, with December 29 as its start and December 31 as its due date."
          />
        </a>
        <p>
          A task with a start date and no due date also appears in Today once the start day arrives.
          It stays in the open list until you complete it or clear its start date, without becoming
          overdue.
        </p>
        <p>
          A start date tells you which day to pick up the work. It does not reserve time on your
          calendar. A timed calendar slot is a separate choice.
        </p>
      </>
    )
  },
  {
    id: 'change-or-clear-the-start-date',
    title: 'Change or clear the start date',
    content: (
      <p>
        Open the task and click its <strong>Starts</strong> date. Choose another day, or choose{' '}
        <strong>Remove date</strong> to clear the start date. Clearing it leaves the deadline alone.
        An open task can still appear in Today if it is due today or overdue.
      </p>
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
          <Link to="/features/set-task-dates-with-natural-language">
            Set a due date with natural language
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/calendar#scheduling-tasks-by-drag`}>
            Schedule a task on the calendar
          </a>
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

export function SetAStartDateForATaskPage() {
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
      <PageHead page="setAStartDateForATask" />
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
          <h1>Set a start date for a task</h1>
          <p>Bring a task into Today when you plan to begin, without moving its deadline.</p>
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
