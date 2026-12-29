import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/switch-calendar-views'

const sections = [
  {
    id: 'switch-views',
    title: 'Switch views',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the desktop app and select <strong>Calendar</strong> in the sidebar.
            If it’s hidden, enable <strong>Calendar</strong> under <strong>Settings</strong> →{' '}
            <strong>Features</strong>.
          </li>
          <li>
            In the Calendar toolbar, click <strong>Day</strong>, <strong>Week</strong>,{' '}
            <strong>Month</strong>, <strong>Year</strong>, or <strong>Timeline</strong>. The
            selected button is highlighted and the calendar changes below it. Switching views does
            not reschedule anything.
          </li>
        </ol>
        <p>
          If the calendar connection prompt appears, click <strong>Not now</strong>. You can switch
          views and see your local events and dated tasks without connecting an account.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-view',
    title: 'Choose a view',
    content: (
      <>
        <p>
          Maya’s Tide Books proof is due December 22. Before she hands over the bookmark map, she
          needs to print it at 2 × 6 inches, then walk from the till to poetry to check the arrows.
          In <strong>Month</strong>, select December 21, then switch views from the toolbar.
        </p>
        <ul className="space-y-2">
          <li>
            <strong>Day:</strong> Read the hour-by-hour schedule. On December 21, look for the 10:30
            AM <strong>Tide Books aisle walk</strong>.
          </li>
          <li>
            <strong>Week:</strong> See the aisle walk and the December 22 proof handoff in the same
            week.
          </li>
          <li>
            <strong>Month:</strong> Find the proof handoff in December without scanning an hourly
            grid.
          </li>
        </ul>
        <a href={`${mediaRoot}/week.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/week.webp`}
            width="1497"
            height="530"
            alt="Week is selected. Tide Books aisle walk sits at 10:30 AM on Monday, December 21, and Proof handoff is in Tuesday’s all-day row."
          />
        </a>
      </>
    )
  },
  {
    id: 'see-the-year',
    title: 'See the year',
    content: (
      <>
        <p>
          Choose <strong>Year</strong> to see all twelve months. Select the marked December 22 to
          see <strong>Proof handoff</strong> and <strong>Revise the aisle arrows</strong> without
          leaving the year view.
        </p>
        <a href={`${mediaRoot}/year.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/year.webp`}
            width="1497"
            height="864"
            alt="Year is selected. The December 22 date popover lists Proof handoff and Revise the aisle arrows."
          />
        </a>
      </>
    )
  },
  {
    id: 'see-the-timeline',
    title: 'See how long work spans',
    content: (
      <>
        <p>
          Choose <strong>Timeline</strong> to see tasks against their start and due dates. In{' '}
          <strong>Print desk</strong>, <strong>Revise the aisle arrows</strong> spans December
          21–22. The all-day <strong>Proof handoff</strong> is in <strong>Events</strong>, but the
          timed aisle walk doesn’t appear in Timeline.
        </p>
        <a href={`${mediaRoot}/timeline.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/timeline.webp`}
            width="1497"
            height="396"
            alt="Timeline is selected. Proof handoff is in Events on December 22, and Revise the aisle arrows has a December 21–22 bar in Print desk."
          />
        </a>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/calendar#timeline`}>
            Work with scheduled tasks in Timeline
          </a>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-note">Link a task to its source note</Link>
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

export function SwitchCalendarViewsPage() {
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
      <PageHead page="switchCalendarViews" />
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
          <h1>Switch calendar views</h1>
          <p>
            See what’s on today, find a deadline next month, or chart how long a project task spans
            in the desktop calendar.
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
