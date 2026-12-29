import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { CaldavAccountIllustration } from '@/v2/pages/guides/CaldavAccountIllustration'

const sections = [
  {
    id: 'connect-the-account',
    title: 'Connect the account',
    content: (
      <>
        <p className="mb-4">
          On macOS, Windows, or Linux, you need a network connection that can reach your CalDAV
          server and the username and password it accepts. Use an app password if your service
          offers or requires one. The desktop app supports HTTP Basic and Digest authentication, not
          OAuth for CalDAV. You don’t need to sign in to MemryNote.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Calendar</strong>. Under <strong>Connected calendars</strong>,
            choose <strong>Add calendar → CalDAV</strong>.
          </li>
          <li>
            Pick your <strong>Service</strong>. A preset can fill in the address. For Nextcloud,
            enter the <strong>Server name</strong>. If your service isn’t listed, choose{' '}
            <strong>Other CalDAV server</strong> and enter the <strong>Server address</strong>. Use
            HTTPS to protect your credentials in transit.
          </li>
          <li>
            Fill in <strong>Username</strong> and <strong>App password</strong>. For{' '}
            <strong>Apple iCloud</strong>, the first field is <strong>Apple ID (email)</strong>. Use
            an app-specific password instead of your Apple ID password.
          </li>
          <li>
            Click <strong>Test connection</strong>. The test finds calendars that hold events
            without saving the account. Under <strong>Calendars to show</strong>, keep at least one
            selected and click <strong>Connect</strong>. Maya keeps <strong>Harbor Beta</strong>{' '}
            selected and clears <strong>Studio holds</strong>.
          </li>
        </ol>
        <CaldavAccountIllustration frame="selection" />
        <p>
          MemryNote keeps the app password on this device. If you see a warning about older
          MemryNote versions on your other devices, update them before connecting to avoid duplicate
          events.
        </p>
      </>
    )
  },
  {
    id: 'see-calendar-events',
    title: 'See calendar events',
    content: (
      <>
        <ol start={5}>
          <li>
            Open <strong>Calendar</strong> and go to the event’s date. Events from your selected
            calendars appear after the first refresh. Maya sees{' '}
            <strong>Oak Bakery counter trial</strong> at 10:30 AM on December 18.
          </li>
        </ol>
        <CaldavAccountIllustration frame="event" />
        <p>
          In the <strong>CalDAV</strong> settings, turn off{' '}
          <strong>Write memrynote events to this calendar</strong> to stop writes to all connected
          CalDAV calendars. MemryNote still reads events from your selected calendars. With the
          switch on, you can send changes to an existing calendar that gives your account write
          access. A shared calendar that only grants read access stays read-only.
        </p>
      </>
    )
  },
  {
    id: 'refresh-or-reconnect',
    title: 'Refresh or reconnect',
    content: (
      <>
        <p className="mb-4">
          MemryNote checks about every 15 minutes. To check now, open{' '}
          <strong>Settings → Calendar → CalDAV</strong> and click <strong>Sync Now</strong>. If a
          calendar fails to refresh, its existing events stay visible. Other calendars may still
          update. To retry the failed calendar, click <strong>Retry now</strong> beside it.
        </p>
        <ul className="list-disc space-y-2 ps-5">
          <li>
            If <strong>Test connection</strong> fails, read the reason under the form. Check for a
            wrong password, an unreachable server, a wrong CalDAV path, or an account with no event
            calendars. Fix the problem and test again.
          </li>
          <li>
            If a connected account’s password is missing on this device or the server stops
            accepting it, use <strong>Reconnect</strong> and enter the current app password. Your
            calendar choices stay in place.
          </li>
        </ul>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/caldav/`}>CalDAV setup by provider</a>
        </li>
        <li>
          <Link to="/features/subscribe-to-an-ics-calendar">Subscribe to an ICS calendar</Link> if
          you have a shared read-only link instead of an account.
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

export function ConnectACaldavAccountPage() {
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
      <PageHead page="connectACaldavAccount" />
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
          <h1>Connect a CalDAV account</h1>
          <p>Show events from a CalDAV calendar service alongside your schedule in MemryNote.</p>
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
