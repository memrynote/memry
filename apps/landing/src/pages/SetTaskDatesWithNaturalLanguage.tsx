import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'type-a-date',
    title: 'Type a date in Tasks',
    content: (
      <>
        <p>Open a vault in MemryNote on desktop with Tasks enabled.</p>
        <ol>
          <li>
            Open <strong>Tasks</strong> and click the <strong>Add a task…</strong> field at the top.
          </li>
          <li>
            Type <code>Scan the proof QR code @tomorrow at 09:30</code>. Put a space before{' '}
            <code>@</code> and start the date immediately after it.
          </li>
        </ol>
        <p>
          In this example, Maya needs to check that the QR code scans from the printed Winter Issue
          proof before Lea signs it. The words before <code>@</code> name the work. The phrase after
          it gives the task a deadline.
        </p>
        <a
          href="/guides/set-task-dates-with-natural-language/date-preview.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/set-task-dates-with-natural-language/date-preview.webp"
            width="1086"
            height="289"
            alt="In Winter Issue, the task field highlights @tomorrow at 09:30. The date chip reads Tomorrow 9:30 AM."
          />
        </a>
        <p>
          If you type <code>@tomo</code> and see the rest of the word in gray, press <kbd>Tab</kbd>{' '}
          to accept it or keep typing. <kbd>Enter</kbd> saves the task without accepting the gray
          text first.
        </p>
      </>
    )
  },
  {
    id: 'check-and-save',
    title: 'Check the deadline and save',
    content: (
      <>
        <ol start={3}>
          <li>
            Look for the highlighted date phrase and check the date chip at the end of the field.
            For this example, it should show tomorrow and 9:30 AM, or 09:30 in a 24-hour display.
          </li>
          <li>
            Press <kbd>Enter</kbd>. Open <strong>Scan the proof QR code</strong> and check its{' '}
            <strong>Due date</strong>. The date and time are saved there, not in the task title.
          </li>
        </ol>
        <a
          href="/guides/set-task-dates-with-natural-language/saved-deadline.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/set-task-dates-with-natural-language/saved-deadline.webp"
            width="264"
            height="303"
            alt="The saved Scan the proof QR code task shows Due Dec 30 at 9:30 AM, marked Tomorrow."
          />
        </a>
        <p>
          A due time says when the task is due. Typing one does not set a reminder or a start date.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-phrase',
    title: 'Choose a date phrase',
    content: (
      <>
        <p>Use the English phrases below after your task title:</p>
        <ul>
          <li>
            <code>@tomorrow</code> sets the next calendar day without a time.
          </li>
          <li>
            <code>@in 3 days</code> sets a date three calendar days from today.
          </li>
          <li>
            <code>@next friday</code> sets a Friday. Check the actual date in the picker before you
            save, especially if you mean a specific week.
          </li>
          <li>
            <code>@tomorrow at 09:30</code> sets both tomorrow’s date and a due time.
          </li>
        </ul>
        <p>
          Relative phrases count from the day you add the task. Use the date picker for an exact
          date rather than relying on a phrase to match what you meant.
        </p>
      </>
    )
  },
  {
    id: 'if-the-date-is-wrong',
    title: 'If the date looks wrong',
    content: (
      <p>
        If text such as <code>@bob</code> stays plain, MemryNote treats it as part of the title, not
        a date. A date can still appear in the chip because Tasks starts with <strong>Today</strong>
        . Remove or correct the text if you meant a date. To set the date by hand, click the date on
        the chip and choose the day in the calendar before saving.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a
            href={`${DOCS_URL}/user-guide/tasks/capturing#setting-properties-before-you-press-enter`}
          >
            Set other task properties before saving
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/capturing#start-dates-for-longer-tasks`}>
            Set a separate start date
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/subtasks-recurrence#recurrence`}>
            Set a task to repeat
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
  const readingLine = window.innerHeight * 0.25
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function SetTaskDatesWithNaturalLanguagePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="setTaskDatesWithNaturalLanguage" />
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
          <h1>Set task dates with natural language</h1>
          <p>
            Add a due date to a new desktop task by typing an English phrase like{' '}
            <code>@tomorrow</code>. Check the date before you save.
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
