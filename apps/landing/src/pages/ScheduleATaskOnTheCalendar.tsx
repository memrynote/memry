import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/schedule-a-task-on-the-calendar'

const sections = [
  {
    id: 'open-calendar-beside-tasks',
    title: 'Open Calendar beside Tasks',
    content: (
      <>
        <p>
          Lea signs off on the folded proof for Studio North’s winter issue. Maya wants the press
          PDF due before the printer’s Wednesday appointment, without moving the appointment itself.
        </p>
        <ol>
          <li>
            In MemryNote on desktop, open <strong>Tasks</strong> and find the task you want to
            schedule. Maya’s task is <strong>Send PDF to printer</strong>.
          </li>
          <li>
            Right-click <strong>Calendar</strong> in the left rail, choose{' '}
            <strong>Open to the Side</strong>, then select <strong>Week</strong> in Calendar. Go to
            the week where you want to place the task.
          </li>
        </ol>
        <p>You don’t need to connect another calendar to schedule a MemryNote task.</p>
        <a href={`${mediaRoot}/split-view.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/split-view.webp`}
            width="1206"
            height="432"
            alt="Tasks and Calendar Week view side by side. Send PDF to printer is due Thursday without a time. The Press window event sits at 10 AM on Wednesday."
          />
        </a>
      </>
    )
  },
  {
    id: 'drop-and-check-the-task',
    title: 'Drop the task and check its due time',
    content: (
      <>
        <ol start={3}>
          <li>
            Drag the task row from <strong>Tasks</strong> onto the day and time you want in
            Calendar. Maya moves the task from Thursday to Wednesday at 7:45 AM, before{' '}
            <strong>Press window</strong> at 10 AM.
          </li>
          <li>
            Click the task on the calendar. Its card says <strong>Task</strong> and shows the new
            due time. The same task in <strong>Tasks</strong> shows the updated due date and time.
          </li>
        </ol>
        <a href={`${mediaRoot}/due-time.webp`} className="block max-w-[572px] cursor-zoom-in">
          <img
            src={`${mediaRoot}/due-time.webp`}
            width="572"
            height="448"
            alt="The Send PDF to printer task card shows Tomorrow at 7:45 AM. The separate Press window event is still on Wednesday at 10 AM."
          />
        </a>
        <p>
          The drop changes when the existing task is <strong>due</strong>. It doesn’t change its
          start date or create another calendar event. Maya’s start date stays Tuesday, and the
          printer’s appointment stays at 10 AM.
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
          <Link to="/features/set-a-start-date-for-a-task">Set a start date for a task</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/calendar#quick-create`}>
            Create a separate calendar event
          </a>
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

export function ScheduleATaskOnTheCalendarPage() {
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
      <PageHead page="scheduleATaskOnTheCalendar" />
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
          <h1>Schedule a task on the calendar</h1>
          <p>Drag an existing task onto your calendar to set when it’s due on desktop.</p>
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
