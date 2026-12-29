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
    id: 'find-the-event',
    title: 'Find the event',
    content: (
      <>
        <ol>
          <li>
            In MemryNote on desktop, click <strong>Calendar</strong> in the sidebar and select{' '}
            <strong>Week</strong>. This guide uses an event created in MemryNote. Events on
            read-only calendars can’t be moved.
          </li>
          <li>Go to the event’s week and find its block in the time grid.</li>
        </ol>
        <p>
          Maya and Lea need to scan the code on Studio North’s folded Winter Issue proof before
          sending the press PDF. Maya needs more time to print the sheet, so she moves{' '}
          <strong>Proof with Lea</strong> later on Tuesday, December 22.
        </p>
        <a href="/guides/reschedule-a-calendar-event/before.webp" className="block cursor-zoom-in">
          <img
            src="/guides/reschedule-a-calendar-event/before.webp"
            width="800"
            height="665"
            alt="Proof with Lea is on Tuesday, December 22, from 9:00 to 9:30 AM. The event card shows 30 minutes."
          />
        </a>
      </>
    )
  },
  {
    id: 'move-it-to-a-new-time',
    title: 'Move it to a new time',
    content: (
      <>
        <ol start={3}>
          <li>
            Drag the middle of the event block to the new start time and release. Maya drags{' '}
            <strong>Proof with Lea</strong> from 9:00 AM to 10:30 AM on the same day.
          </li>
          <li>
            Click the moved event to check its times: 10:30–11:00 AM instead of 9:00–9:30 AM. It
            still lasts 30 minutes. The separate <strong>Press window</strong> stays on Wednesday at
            10:00–10:30 AM.
          </li>
        </ol>
        <a href="/guides/reschedule-a-calendar-event/after.webp" className="block cursor-zoom-in">
          <img
            src="/guides/reschedule-a-calendar-event/after.webp"
            width="800"
            height="665"
            alt="Proof with Lea now runs from 10:30 to 11:00 AM on Tuesday and still lasts 30 minutes. Press window remains at 10:00 AM on Wednesday."
          />
        </a>
        <p>
          Dragging the middle moves the whole event. Dragging the top or bottom edge changes when it
          starts or ends without moving the other edge. To undo a drag of a non-repeating event,
          immediately press <kbd>⌘</kbd> + <kbd>Z</kbd> on Mac or <kbd>Ctrl</kbd> + <kbd>Z</kbd> on
          Windows and Linux. Don’t use this shortcut to undo a move of a repeating event.
        </p>
      </>
    )
  },
  {
    id: 'move-it-to-another-day',
    title: 'Move it to another day',
    content: (
      <p>
        Switch to <strong>Month</strong> and drag the event onto a different date. Open the moved
        event to check its start and end times, especially if the move crosses a daylight saving
        time change. To pick a new day and time together, drag the event in <strong>Week</strong>.
      </p>
    )
  },
  {
    id: 'enter-exact-times',
    title: 'Enter exact times',
    content: (
      <p>
        Click the event to open its card. Click each time in the date range (the{' '}
        <strong>Start</strong> and <strong>End</strong> controls). Set both times to keep the same
        duration, then click <strong>Save</strong>.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/create-a-calendar-event">Create a calendar event</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/calendar#event-detail-popover`}>
            Edit an event’s details
          </a>
        </li>
        <li>
          <Link to="/features/switch-calendar-views">Switch calendar views</Link>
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

export function RescheduleACalendarEventPage() {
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
      <PageHead page="rescheduleACalendarEvent" />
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
          <h1>Reschedule a calendar event</h1>
          <p>
            Move an existing event to a new time or date in MemryNote on desktop. Use the time grid
            to move the whole event instead of resizing it.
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
