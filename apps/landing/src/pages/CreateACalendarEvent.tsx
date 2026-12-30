import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/create-a-calendar-event'

const sections = [
  { id: 'pick-a-time', title: 'Pick a time on the calendar' },
  { id: 'save-the-event', title: 'Save and reopen the event' },
  { id: 'where-the-event-goes', title: 'Where the event goes' },
  { id: 'related-guides', title: 'Related guides' }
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function CreateACalendarEventPage() {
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
      <PageHead page="createACalendarEvent" />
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
          <h1>Create a calendar event</h1>
          <p>
            Block out a time in MemryNote on desktop. You don’t need to connect a calendar account.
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
          <section id="pick-a-time">
            <h2>Pick a time on the calendar</h2>
            <p>
              Lea needs the folded <strong>Winter issue</strong> proof on Tuesday. Maya blocks time
              to scan the code on the printed sheet before handing it over.
            </p>
            <ol>
              <li>
                Open <strong>Calendar</strong> in your desktop vault and switch to{' '}
                <strong>Week</strong>.
              </li>
              <li>
                Find Tuesday, December 22, 2026. In that column, drag through empty space from 10:00
                AM to 11:00 AM. The form shows the date and time range you selected.
              </li>
            </ol>
          </section>
          <section id="save-the-event">
            <h2>Save and reopen the event</h2>
            <ol start={3}>
              <li>
                In <strong>New Event</strong>, type <strong>Winter issue proof check</strong>. Click{' '}
                <strong>Save</strong> or press <kbd>Enter</kbd>. To leave without creating an event,
                click <strong>Cancel</strong>.
              </li>
            </ol>
            <a href={`${media}/create-event.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/create-event.webp`}
                width="935"
                height="418"
                alt="The selected slot is December 22, 2026, from 10:00 to 11:00 AM. Winter issue proof check is entered beside the Cancel and Save buttons."
              />
            </a>
            <ol start={4}>
              <li>
                The event appears in Tuesday’s 10:00–11:00 AM slot. Click it to reopen the card and
                check the title and times.
              </li>
            </ol>
            <a href={`${media}/reopen-event.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/reopen-event.webp`}
                width="935"
                height="639"
                alt="Winter issue proof check is selected on the week grid. The open event card shows Tuesday, December 22, 10:00 to 11:00 AM, and No reminder."
              />
            </a>
          </section>
          <section id="where-the-event-goes">
            <h2>Where the event goes</h2>
            <p>
              MemryNote saves the event in your vault. The quick form doesn’t let you choose a
              calendar. If you’ve configured MemryNote to write to a connected calendar, the event
              can sync to your default destination. With no connected calendar or only read-only
              calendars, MemryNote doesn’t send it to an external calendar.
            </p>
            <p>
              To choose a writable calendar when creating an event, open the full form with the
              toolbar’s <strong>Create event</strong> (+) button instead. See{' '}
              <a href={`${DOCS_URL}/user-guide/calendar#where-new-events-go`}>
                where new events go
              </a>{' '}
              for how MemryNote picks the default.
            </p>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <a href={`${DOCS_URL}/user-guide/calendar#views`}>Choose a calendar view</a>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/calendar#event-detail-popover`}>
                  Edit an event’s details
                </a>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/day-panel`}>See your schedule in the Day Panel</a>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
