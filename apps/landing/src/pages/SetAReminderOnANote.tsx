import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { NoteReminderIllustration } from '@/v2/pages/guides/NoteReminderIllustration'

const sections = [
  {
    id: 'choose-time',
    title: 'Choose a date and time',
    content: (
      <>
        <p className="mb-4">
          Maya sets a reminder on <strong>Checkout review</strong> to ask Nina to check the two-pass
          order before sign-off.
        </p>
        <ol>
          <li>Open the note in MemryNote on desktop.</li>
          <li>
            Click the alarm clock in the note toolbar. Its tooltip says{' '}
            <strong>Set reminder</strong> when no reminder is active.
          </li>
          <li>
            Choose <strong>Pick date &amp; time</strong>. Select a future day and set the{' '}
            <strong>Time</strong> in your local time.
          </li>
          <li>
            In <strong>Note (optional)</strong>, add what you want to do. Maya writes “Ask Nina to
            check the two-pass order.”
          </li>
          <li>
            Click <strong>Set reminder</strong> at the bottom of the picker.
          </li>
        </ol>
        <NoteReminderIllustration frame="custom" />
      </>
    )
  },
  {
    id: 'check-reminder',
    title: 'Check or change the reminder',
    content: (
      <>
        <p>
          The alarm clock turns amber. Click it again and look under <strong>SET</strong> for the
          saved time and your message. Maya’s picker shows <strong>SET (1)</strong> with{' '}
          <strong>Jan 5, 2027 at 10:30 AM</strong>.
        </p>
        <NoteReminderIllustration frame="saved" />
        <p className="mb-4">
          Use <strong>Edit reminder</strong> to change the schedule, then click{' '}
          <strong>Save</strong>. Use <strong>Delete reminder</strong> to remove it.
        </p>
        <p>
          The row confirms that the reminder is scheduled. It doesn’t tell you that it has fired or
          that a notification was delivered.
        </p>
      </>
    )
  },
  {
    id: 'use-a-preset',
    title: 'Use a preset instead',
    content: (
      <>
        <p className="mb-4">
          Type your message in <strong>Add a note (optional)</strong> first. Pick{' '}
          <strong>Later Today</strong>, <strong>Tomorrow</strong>, <strong>Next Week</strong>, or{' '}
          <strong>In 1 Month</strong> to save immediately.
        </p>
        <p>
          If the whole note already has a pending or snoozed reminder, choosing a new time
          reschedules it. It leaves any reminders attached to highlights unchanged.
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
          <Link to="/features/plan-your-day-in-the-day-panel">Plan your day in the Day Panel</Link>
        </li>
        <li>
          <Link to="/features/snooze-a-capture">Snooze a capture</Link>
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

export function SetAReminderOnANotePage() {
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
      <PageHead page="setAReminderOnANote" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/tasks">Tasks</Link>
          </nav>
          <h1>Set a reminder on a note</h1>
          <p>
            Choose when to come back to a note and check the saved reminder in MemryNote on desktop.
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
