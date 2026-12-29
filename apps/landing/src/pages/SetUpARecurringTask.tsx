import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/set-up-a-recurring-task'

const sections = [
  {
    id: 'set-the-first-due-date',
    title: 'Set the first due date',
    content: (
      <>
        <ol>
          <li>
            In the MemryNote desktop app, open <strong>Tasks</strong> and open the task you want to
            repeat.
          </li>
          <li>
            Set its <strong>Due date</strong> to the first day it should be due. Open the date
            picker and use <strong>Add time</strong> if the task is due at a particular time.
          </li>
        </ol>
        <p>
          For the Winter Issue, Maya needs to scan the QR code on the folded proof, not on the
          monitor. To check two proof rounds, set <strong>Scan the Winter Issue proof</strong> for
          Tuesday, December 29, at 10:30 a.m. The repeat rule picks the dates. The task’s due time
          carries over as 10:30 a.m. local time. A due time doesn’t set a reminder.
        </p>
      </>
    )
  },
  {
    id: 'choose-when-it-repeats',
    title: 'Choose when it repeats',
    content: (
      <>
        <ol start={3}>
          <li>
            In the task drawer, click <strong>Add repeat</strong> to open{' '}
            <strong>Custom Repeat</strong>.
          </li>
          <li>
            Under <strong>Repeat every</strong>, enter <strong>1</strong> and choose{' '}
            <strong>week</strong>. Select Tuesday under <strong>On these days</strong>.
          </li>
          <li>
            Under <strong>Ends</strong>, choose <strong>After</strong> and enter <strong>2</strong>{' '}
            occurrences. Check that <strong>Preview</strong> shows the first Tuesday and the next
            one, then click <strong>Save</strong>. The rule appears in the <strong>Repeat</strong>{' '}
            row.
          </li>
        </ol>
        <a href={`${mediaRoot}/repeat-rule.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/repeat-rule.webp`}
            width="456"
            height="626"
            alt="Custom Repeat is set to every Tuesday, ending after two occurrences. The preview lists December 29 and January 5."
          />
        </a>
        <p>
          Choose <strong>Never</strong> for an ongoing routine or <strong>On date</strong> for a
          series with a last possible due day. Use a daily or yearly interval for simpler patterns,
          or choose a day of the month or a weekday pattern such as the first Monday for monthly
          work.
        </p>
      </>
    )
  },
  {
    id: 'complete-one-occurrence',
    title: 'Complete one occurrence',
    content: (
      <>
        <ol start={6}>
          <li>
            Open the first task and change its status to <strong>Done</strong>. It moves to the{' '}
            <strong>Done</strong> group. A separate open task appears in the same project, due
            Tuesday, January 5, at 10:30 a.m.
          </li>
          <li>
            Mark that second task done. <strong>After 2 occurrences</strong> counts the first task,
            so there is no third task.
          </li>
        </ol>
        <a href={`${mediaRoot}/next-task.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 767px)"
              srcSet={`${mediaRoot}/next-task-detail.webp`}
              width="316"
              height="46"
            />
            <img
              src={`${mediaRoot}/next-task.webp`}
              width="1242"
              height="104"
              alt="The next Winter Issue task is due January 5 at 10:30 AM."
            />
          </picture>
        </a>
        <p>
          The rule counts from the due date, not the day you tick the task off. If the first Tuesday
          check is done on Thursday, the next one is still due Tuesday. If several cycles have
          passed, the next task can already be overdue. If you have a start date, it shifts by the
          same number of days as the due date. Bulk completion closes selected tasks without
          creating the next ones.
        </p>
      </>
    )
  },
  {
    id: 'change-or-stop-the-series',
    title: 'Change or stop the series',
    content: (
      <>
        <p>
          An end date is inclusive and uses your device’s local calendar day. A daily task due
          Thursday with an end date of Friday can still create a Friday task when you complete it on
          Friday. Complete it on Saturday, or complete the Friday task itself, and the series
          creates nothing further.
        </p>
        <p>
          To change the remaining schedule, click the rule in the <strong>Repeat</strong> row and
          choose <strong>Edit</strong>. There’s no separate skip action. To keep the current task
          without repeating it, choose <strong>Stop repeating</strong>, select{' '}
          <strong>Keep this task, stop future occurrences</strong>, then click{' '}
          <strong>Confirm</strong>.
        </p>
        <p>
          Want an interval that starts when you finish instead? The desktop picker doesn’t offer
          that setting. An Obsidian import or the CLI can set a task to repeat from completion.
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
          <Link to="/features/set-task-dates-with-natural-language">
            Set a task’s due date and time
          </Link>
        </li>
        <li>
          <Link to="/features/set-a-start-date-for-a-task">Set a start date for a task</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/capturing#repeats`}>
            Type a repeat rule in Quick Add
          </a>
        </li>
        <li>
          <a
            href={`${DOCS_URL}/user-guide/tasks/subtasks-recurrence#combining-subtasks-and-recurrence`}
          >
            Combine subtasks and recurrence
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

export function SetUpARecurringTaskPage() {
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
      <PageHead page="setUpARecurringTask" />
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
          <h1>Set up a recurring task</h1>
          <p>Give a task a repeating due date, then keep a record of each time you finish it.</p>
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
