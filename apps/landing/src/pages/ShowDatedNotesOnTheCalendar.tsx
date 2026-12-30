import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/show-dated-notes-on-the-calendar'

const sections = [
  {
    id: 'show-a-date-property',
    title: 'Show a note on its property date',
    content: (
      <>
        <p>
          Maya is taking a folded proof to Lea Park. She wants to open the{' '}
          <strong>Winter issue</strong> brief from the day it’s due so she can check the red layout,
          the 3 mm bleed, and the QR code on paper.
        </p>
        <ol>
          <li>
            In MemryNote on desktop, open a note you can edit. In <strong>Properties</strong>, find
            a <strong>Date</strong> property. To make one, choose <strong>Add property</strong>,
            name it, and select <strong>Date</strong> under <strong>Type</strong>.
          </li>
          <li>
            Click the property value and pick a day. In <strong>Winter issue</strong>, Maya uses{' '}
            <strong>Proof due</strong> with December 22, 2026. A blank property or a date typed in
            the note body won’t put the note on the calendar.
          </li>
          <li>
            Hover over the property row and click the calendar icon labeled{' '}
            <strong>Show on calendar</strong>. The icon stays tinted and its tooltip changes to{' '}
            <strong>Showing on calendar</strong>.
          </li>
        </ol>
        <a href={`${mediaRoot}/proof-due.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/proof-due.webp`}
            width="720"
            height="519"
            alt="Winter issue has Proof due set to December 22. The tinted calendar icon says Showing on calendar, and Delivery is not turned on."
          />
        </a>
        <p>
          The switch applies to the property name across your vault. Any note with a date in{' '}
          <strong>Proof due</strong> appears on its own date. To show <strong>Delivery</strong>{' '}
          dates as well, turn on the icon on that row separately.
        </p>
      </>
    )
  },
  {
    id: 'open-the-note-from-calendar',
    title: 'Open the original note from Calendar',
    content: (
      <>
        <ol start={4}>
          <li>
            Open <strong>Calendar</strong>, choose <strong>Week</strong>, and go to the week with
            your date. Look for <strong>Winter issue</strong> in the all-day row on December 22.
          </li>
          <li>
            Click the chip. The <strong>Note</strong> popover shows <strong>Proof due</strong> and
            its date. Choose <strong>Open note</strong> to return to the original brief.
          </li>
        </ol>
        <a href={`${mediaRoot}/open-note.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/open-note.webp`}
            width="877"
            height="369"
            alt="Winter issue appears in the all-day row on Tuesday, December 22. Its Note popover shows Proof due and the Open note button."
          />
        </a>
        <p>
          The chip is a link back to your note, not an event that reserves time or a task you can
          check off. To move the chip, change the date in the note. You don’t need to connect an
          external calendar. If Calendar is missing from the navigation rail, turn it on in{' '}
          <strong>Settings → Features → Modules</strong>.
        </p>
      </>
    )
  },
  {
    id: 'show-notes-by-creation-date',
    title: 'Show notes by creation date',
    content: (
      <p>
        In <strong>Settings → Calendar</strong>, turn on <strong>Show notes on calendar</strong> to
        see notes on the days you created them, even if they have no Date property. This switch is
        off by default. It doesn’t write a date to the note or control the chips from Date
        properties. If both would put the same note on its creation day, it appears there once.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/add-properties-to-a-note">Add properties to a note</Link>
        </li>
        <li>
          <Link to="/features/schedule-a-task-on-the-calendar">
            Schedule a task on the calendar
          </Link>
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

export function ShowDatedNotesOnTheCalendarPage() {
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
      <PageHead page="showDatedNotesOnTheCalendar" />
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
          <h1>Show dated notes on the calendar</h1>
          <p>Put a note on the day you need it, then open it directly from Calendar on desktop.</p>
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
