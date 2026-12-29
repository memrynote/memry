import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { GoogleCalendarIllustration } from '@/v2/pages/guides/GoogleCalendarIllustration'

const sections = [
  {
    id: 'start-connection',
    title: 'Link your Google account',
    content: (
      <>
        <p className="mb-4">
          Use MemryNote on desktop with an internet connection and a Google account that can see the
          calendar you want to bring in.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Calendar</strong>. Under <strong>Connected calendars</strong>,
            click <strong>Connect</strong> beside <strong>Google Calendar</strong>.
          </li>
          <li>
            In your browser, choose your Google account and review the requested access. If you want
            to proceed, grant Calendar access and return to MemryNote.
          </li>
          <li>
            If asked <strong>Which calendar should new memrynote events go to?</strong>, choose a
            writable calendar and click <strong>Use this calendar</strong> to set the default
            destination. <strong>Skip</strong> leaves that choice unset. If outbound sync is on, new
            events routed to Google without a specific destination can still go to the{' '}
            <strong>memrynote</strong> calendar managed by MemryNote in Google.
          </li>
        </ol>
        <GoogleCalendarIllustration frame="disconnected" />
      </>
    )
  },
  {
    id: 'choose-calendars',
    title: 'Choose calendars and check the result',
    content: (
      <>
        <ol>
          <li>
            Back in <strong>Settings → Calendar</strong>, check that{' '}
            <strong>Google Calendar</strong> says <strong>Connected</strong>. Only the primary
            calendar is selected when you first link an account. Tick the other calendars you want
            to bring in.
          </li>
          <li>
            Open <strong>Calendar</strong> and find an event from a selected calendar. In this
            example, Maya selects <strong>Studio North</strong> and looks for{' '}
            <strong>Winter issue proof with Lea</strong> on December 22.
          </li>
        </ol>
        <GoogleCalendarIllustration frame="connected" />
        <p>
          Use <strong>Add account</strong> to link another Google account. Unticking a calendar in{' '}
          <strong>Settings</strong> stops fetching it and removes its imported events from
          MemryNote, not Google. Using it later as a destination for a new event can select it again
          and resume imports. Unticking it on the <strong>Calendar</strong> page only hides it from
          view.
        </p>
      </>
    )
  },
  {
    id: 'sync-direction',
    title: 'Choose what syncs to Google',
    content: (
      <>
        <p className="mb-4">
          Two-way sync is on by default. To bring Google events into MemryNote without sending
          MemryNote events to Google, turn off{' '}
          <strong>Show memrynote events in Google Calendar</strong> in{' '}
          <strong>Settings → Calendar</strong>. Items already sent to Google stay there.
        </p>
        <p>
          Two-way sync does not grant write access. You can display events from a read-only Google
          calendar, but you can’t edit or delete the source events from MemryNote.
        </p>
      </>
    )
  },
  {
    id: 'connection-errors',
    title: 'If a calendar does not sync',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          If access was declined or Calendar permission wasn’t granted, return to{' '}
          <strong>Connect</strong> to try again when you’re ready.
        </li>
        <li>
          Check the individual account row even if Google Calendar still says{' '}
          <strong>Connected</strong>. If a row says <strong>Reconnect Google</strong> or the section
          says <strong>Reconnect Required</strong>, click <strong>Reconnect Google</strong> below
          the calendar list and choose the affected account in your browser.
        </li>
        <li>
          If a calendar row shows <strong>Error</strong>, use <strong>Retry now</strong> beside it.
          If a calendar is missing, check that you connected the right account and use{' '}
          <strong>Sync Now</strong> to refresh the list once no account needs reconnecting.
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
          <Link to="/features/switch-calendar-views">Switch calendar views</Link>
        </li>
        <li>
          <Link to="/features/create-a-calendar-event">Create a calendar event</Link>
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

export function ConnectGoogleCalendarPage() {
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
      <PageHead page="connectGoogleCalendar" />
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
          <h1>Connect Google Calendar</h1>
          <p>
            Choose which Google calendars appear next to your vault events in MemryNote on desktop.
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
