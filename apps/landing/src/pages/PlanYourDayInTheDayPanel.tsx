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
    id: 'pick-a-date',
    title: 'Pick the day you’re planning',
    content: (
      <>
        <p>
          Maya is making a bookmark map for Tide Books. Before she walks the route from the till to
          poetry with the bookshop team, she needs to print the proof at its actual size: 2 × 6
          inches. The walk is a calendar event. Printing the proof is a task she can check off.
        </p>
        <ol>
          <li>
            In the desktop app, click <strong>Day Panel</strong> at the end of the tab bar. You can
            also press <kbd>⌘</kbd> + <kbd>⇧</kbd> + <kbd>B</kbd> on Mac or <kbd>Ctrl</kbd> +{' '}
            <kbd>Shift</kbd> + <kbd>B</kbd> on Windows and Linux.
          </li>
          <li>
            If the right panel is on <strong>Agent</strong>, select <strong>Day</strong> (the
            calendar icon). Choose a date in the mini calendar, or click <strong>Today</strong> to
            return to today. The timeline and task list follow the selected date, from midnight to
            midnight in your local time.
          </li>
        </ol>
        <p>
          Keep Calendar and Tasks enabled for the full workflow. With Calendar off, the task list
          can still show due tasks, but there’s no timeline to drop them onto.
        </p>
      </>
    )
  },
  {
    id: 'make-time-for-a-task',
    title: 'Give a due task a time',
    content: (
      <>
        <ol start={3}>
          <li>
            Look at the day’s timeline first. Maya has <strong>Walk the bookmark route</strong> at
            11:00 AM, so she looks for an open slot before it.
          </li>
        </ol>
        <a
          href="/guides/plan-your-day-in-the-day-panel/untimed.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/plan-your-day-in-the-day-panel/untimed.webp"
            width="450"
            height="780"
            alt="December 30 is selected. Walk the bookmark route runs from 11:00 to 11:45 AM, and Print at actual size is under Unscheduled."
          />
        </a>
        <ol start={4}>
          <li>
            Under <strong>Unscheduled</strong>, drag <strong>Print at actual size</strong> to 10:00
            AM on the timeline. <strong>Unscheduled</strong> lists unfinished tasks due on the
            selected date that don’t have a time. If your task isn’t there, check its due date and
            whether it already has a time.
          </li>
        </ol>
        <p>
          The task moves out of <strong>Unscheduled</strong> into a 10:00–10:30 AM block. The grid
          snaps to half-hour slots. The checkbox belongs to the task; the 11:00 AM event is
          unchanged.
        </p>
      </>
    )
  },
  {
    id: 'adjust-the-plan',
    title: 'Move or clear the time',
    content: (
      <>
        <ol start={5}>
          <li>
            Drag the bottom edge of the task block down to give it more time. Maya extends hers to
            11:00 AM, just before the walk. To change the start time instead, drag the whole block.
          </li>
        </ol>
        <a
          href="/guides/plan-your-day-in-the-day-panel/planned.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/plan-your-day-in-the-day-panel/planned.webp"
            width="450"
            height="780"
            loading="lazy"
            alt="Print at actual size has a checkbox and runs from 10:00 to 11:00 AM. The separate Walk the bookmark route event still runs from 11:00 to 11:45 AM."
          />
        </a>
        <ol start={6}>
          <li>
            When the proof is printed, tick the checkbox on the task block. The task leaves the
            timeline. The bookshop walk stays on the calendar.
          </li>
        </ol>
        <a
          href="/guides/plan-your-day-in-the-day-panel/completed.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/plan-your-day-in-the-day-panel/completed.webp"
            width="450"
            height="780"
            loading="lazy"
            alt="The completed print task is gone from the timeline. The 11:00 AM event and the separate untimed Trim spare bookmarks task remain."
          />
        </a>
        <p>
          Need to free the slot without finishing the task? Drag the block back to{' '}
          <strong>Unscheduled</strong>. This clears its time but keeps its due date.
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
          <Link to="/features/calendar">Calendar</Link>
        </li>
        <li>
          <Link to="/features/set-task-dates-with-natural-language">
            Set task dates with natural language
          </Link>
        </li>
        <li>
          <Link to="/features/create-a-task-inside-a-note">Create a task inside a note</Link>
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

export function PlanYourDayInTheDayPanelPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="planYourDayInTheDayPanel" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/calendar">Calendar</Link>
          </nav>
          <h1>Plan your day in the day panel</h1>
          <p>
            See what’s on the calendar for one day, then give a due task a time in MemryNote on
            desktop.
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
