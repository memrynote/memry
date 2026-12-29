import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { MacCalendarIllustration } from '@/v2/pages/guides/MacCalendarIllustration'

const sections = [
  {
    id: 'allow-calendar-access',
    title: 'Allow calendar access',
    content: (
      <>
        <p className="mb-4">
          Use MemryNote on macOS with the calendars you want already set up in Apple’s Calendar app.
          This works with accounts like iCloud or Exchange, as well as <strong>On My Mac</strong>{' '}
          calendars. You don’t need to sign in to those accounts again. <strong>This Mac</strong>{' '}
          isn’t available on Windows or Linux.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Calendar</strong>. Under <strong>Connected calendars</strong>,
            choose <strong>Add calendar → This Mac</strong> to open the panel.
          </li>
          <li>
            Click <strong>Allow calendar access</strong>. If macOS offers a choice, select{' '}
            <strong>Allow Full Access</strong>. Access that only lets MemryNote add events isn’t
            enough to show them. Full access lets MemryNote read the calendar list before you choose
            which calendars to show.
          </li>
        </ol>
        <MacCalendarIllustration frame="access" />
        <p>
          If access was denied or is write-only, use <strong>Open System Settings</strong> and give
          MemryNote full access under <strong>Privacy &amp; Security → Calendars</strong>. Return to
          MemryNote and click <strong>Check again</strong>.
        </p>
      </>
    )
  },
  {
    id: 'see-your-events',
    title: 'Choose calendars and see your events',
    content: (
      <>
        <ol start={3}>
          <li>
            In <strong>This Mac</strong>, tick the calendars you want to show. MemryNote groups them
            by the accounts they belong to in Apple’s Calendar app. If the same calendar is already
            connected through Google Calendar or CalDAV, the Mac copy may start off to avoid
            duplicates.
          </li>
          <li>
            Open <strong>Calendar</strong> and go to the day of an event. With{' '}
            <strong>Studio North</strong> enabled, Maya sees{' '}
            <strong>Brand workshop with Lea</strong> on December 20 at 11:00 AM. If an enabled
            calendar isn’t visible, check <strong>Filter calendars</strong> in Calendar.
          </li>
        </ol>
        <MacCalendarIllustration frame="day" />
        <p>MemryNote shows events from the last 90 days through the next year.</p>
      </>
    )
  },
  {
    id: 'read-only-on-this-mac',
    title: 'What stays on this Mac',
    content: (
      <p>
        Events from <strong>This Mac</strong> are read-only in MemryNote. Edit them in Apple’s
        Calendar app. MemryNote doesn’t sync these calendars or events to your other devices. In
        Calendar settings, <strong>Disconnect</strong> removes them from MemryNote on this Mac
        without changing anything in Apple’s Calendar app.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/switch-calendar-views">Switch calendar views</Link>
        </li>
        <li>
          <Link to="/features/connect-google-calendar">Connect Google Calendar directly</Link>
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

export function ShowCalendarsFromYourMacPage() {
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
      <PageHead page="showCalendarsFromYourMac" />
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
          <h1>Show calendars from your Mac</h1>
          <p>
            Show events from Apple’s Calendar app in MemryNote without setting up your accounts
            again.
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
