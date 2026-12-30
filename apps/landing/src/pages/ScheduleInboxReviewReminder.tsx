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
    id: 'set-the-time',
    title: 'Turn on the reminder and set the time',
    content: (
      <>
        <p>
          Maya saves a note to check the aisle 5 arrow on the Tide Books bookmark before Eli walks
          the route. She sets her inbox review for 5:30 PM so she can sort that capture with the
          rest of the day’s work.
        </p>
        <ol>
          <li>
            Open your vault in the desktop app. Click the <strong>Settings</strong> gear at the
            bottom of the sidebar. Choose <strong>Modules</strong>, then click the{' '}
            <strong>Inbox</strong> row to open its settings. If the Inbox module is off, turn it on
            first.
          </li>
          <li>
            Under <strong>Daily review reminder</strong>, turn on{' '}
            <strong>Remind me to review my inbox</strong>. It is off by default.
          </li>
          <li>
            In <strong>Reminder time</strong>, enter the hour and minutes. If you use a 12-hour
            clock, set <strong>AM</strong> or <strong>PM</strong>. Tab or click out of the field to
            save the time.
          </li>
          <li>
            Close and reopen <strong>Settings</strong>. Return to <strong>Inbox</strong> under{' '}
            <strong>Modules</strong>. The switch stays on and <strong>Reminder time</strong> shows
            your saved time.
          </li>
        </ol>
        <a
          href="/guides/schedule-an-inbox-review-reminder/schedule.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/schedule-an-inbox-review-reminder/schedule.webp"
            width="710"
            height="325"
            alt="Inbox settings reopened with the daily review reminder switched on and the reminder time set to 5:30 PM."
          />
        </a>
      </>
    )
  },
  {
    id: 'when-it-fires',
    title: 'Know when the reminder fires',
    content: (
      <>
        <p>
          The reminder uses this device’s local time. With the same schedule, it nudges you at most
          once per day on this device. If you reopen MemryNote after the scheduled time, it can
          remind you that day. A missed reminder does not carry over to the next day.
        </p>
        <p>
          The reminder uses the number on the sidebar’s <strong>Inbox</strong> badge. Snoozed items
          and reminders you have already viewed do not count. If nothing is waiting for review,
          there is no nudge.
        </p>
        <p>
          When the in-app message shows how many items are waiting, click{' '}
          <strong>Open inbox</strong> to see them. On a desktop that allows system notifications,
          you can also click the <strong>Time to review your inbox</strong> notification.
        </p>
        <a
          href="/guides/schedule-an-inbox-review-reminder/review-nudge.webp"
          className="block max-w-[348px] cursor-zoom-in"
        >
          <img
            src="/guides/schedule-an-inbox-review-reminder/review-nudge.webp"
            width="348"
            height="86"
            loading="lazy"
            alt="The in-app message says Time to review 3 items and offers an Open inbox button."
          />
        </a>
        <a
          href="/guides/schedule-an-inbox-review-reminder/inbox.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/schedule-an-inbox-review-reminder/inbox.webp"
            width="803"
            height="195"
            loading="lazy"
            alt="Inbox after choosing Open inbox, with Maya’s Tide Books capture about the aisle 5 arrow still waiting."
          />
        </a>
      </>
    )
  },
  {
    id: 'check-system-notifications',
    title: 'Check desktop notifications',
    content: (
      <p>
        To check whether your computer shows MemryNote notifications, return to the{' '}
        <strong>Inbox</strong> settings under <strong>Modules</strong>. Click{' '}
        <strong>Send test</strong>. This sends a test without changing your schedule. If no system
        notification appears on a supported desktop, check that MemryNote is allowed to show
        notifications and that Focus or Do Not Disturb is off.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/capture-an-idea-in-the-inbox">Capture an idea in the inbox</Link>
        </li>
        <li>
          <Link to="/features/process-an-inbox-item">Process an inbox item</Link>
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

export function ScheduleInboxReviewReminderPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="scheduleInboxReviewReminder" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/inbox">Inbox</Link>
          </nav>
          <h1>Schedule an inbox review reminder</h1>
          <p>
            Pick a time for MemryNote on desktop to remind you to review the captures still in your
            inbox.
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
