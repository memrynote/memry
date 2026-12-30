import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { IcsSubscriptionIllustration } from '@/v2/pages/guides/IcsSubscriptionIllustration'

const sections = [
  {
    id: 'enter-calendar-link',
    title: 'Add the shared link',
    content: (
      <>
        <p className="mb-4">
          You need a network connection that can reach the calendar feed and a shared link from the
          calendar owner. You don’t need a Google account or MemryNote sign-in. Treat a secret
          calendar link like a password. Anyone with it can read the calendar.
        </p>
        <ol>
          <li>
            Copy the shared iCalendar feed URL, not a downloaded <code>.ics</code> file. Use{' '}
            <code>https://</code>, <code>webcal://</code>, or <code>webcals://</code> when
            available. MemryNote also accepts <code>http://</code> but warns that the link and
            events travel without encryption.
          </li>
          <li>
            Open <strong>Settings → Calendar</strong>. Under <strong>Connected calendars</strong>,
            expand <strong>Subscribed calendars</strong> if it isn’t open.
          </li>
          <li>
            Paste the link in the <strong>Calendar link</strong> field and click{' '}
            <strong>Subscribe</strong>. If you need help finding a feed URL, use{' '}
            <strong>Where do I find the link?</strong> below the field.
          </li>
        </ol>
        <IcsSubscriptionIllustration frame="link" />
        <p>
          MemryNote checks the feed before it adds a subscription. If the link isn’t accepted, the
          reason appears below the field. A valid feed is listed under{' '}
          <strong>Subscribed calendars</strong>; the confirmation reports the count and date range
          when there are events to show.
        </p>
      </>
    )
  },
  {
    id: 'read-subscribed-event',
    title: 'Open a read-only event',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Calendar</strong> and find an event from the subscription. In this example,
            Maya looks for <strong>Night Bus low-end check</strong> on December 22.
          </li>
          <li>
            Click the event. The card labeled <strong>Subscribed calendar</strong> shows the source
            name and event details. Maya sees <strong>Night Bus Sessions</strong> and its 3:30 PM
            start.
          </li>
        </ol>
        <IcsSubscriptionIllustration frame="event" />
        <p>
          You can’t move, resize, edit, or delete the source event in MemryNote. Make changes in the
          calendar that publishes the feed.
        </p>
      </>
    )
  },
  {
    id: 'refresh-subscription',
    title: 'Refresh the subscription',
    content: (
      <>
        <p className="mb-4">
          In <strong>Settings → Calendar</strong>, click <strong>Refresh</strong> beside the
          subscription to check for changes now. MemryNote normally checks about once an hour. A
          feed can request a different interval.
        </p>
        <p>
          If a refresh fails, the reason appears under the subscription. The events you already see
          stay on the calendar until the next successful update.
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
          <Link to="/features/switch-calendar-views">Switch calendar views</Link>
        </li>
        <li>
          <Link to="/features/connect-google-calendar">Connect Google Calendar</Link>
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

export function SubscribeToAnIcsCalendarPage() {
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
      <PageHead page="subscribeToAnIcsCalendar" />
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
          <h1>Subscribe to an ICS calendar</h1>
          <p>Use a shared iCalendar link to follow a read-only schedule in MemryNote on desktop.</p>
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
