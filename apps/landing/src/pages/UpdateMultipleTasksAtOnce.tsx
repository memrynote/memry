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
    id: 'select-tasks',
    title: 'Select the tasks you want to change',
    content: (
      <>
        <p>Open a vault in MemryNote on desktop with Tasks enabled.</p>
        <ol>
          <li>
            Open <strong>Tasks</strong> in list view. Set the project or filters first so you can
            see the tasks you want to change.
          </li>
          <li>
            Hover over a task and click the selection checkbox at the start of its row. This is
            separate from the status control that marks a task done. Click the same checkbox on each
            additional task.
          </li>
          <li>
            Check the count in the <strong>Bulk actions</strong> bar at the bottom. If it says{' '}
            <strong>2 selected</strong>, the action you choose will apply to those two tasks.
          </li>
        </ol>
        <p>
          For a range, select the first task, then hold <kbd>Shift</kbd> and click the last task’s
          row. To toggle one row without changing the others, hold <kbd>⌘</kbd> on Mac or{' '}
          <kbd>Ctrl</kbd> on Windows and Linux as you click the row. To select all tasks in the
          current list, press <kbd>⌘</kbd> + <kbd>A</kbd> or <kbd>Ctrl</kbd> + <kbd>A</kbd> while
          you’re outside a text field. Press <kbd>Esc</kbd> or click{' '}
          <strong>Cancel selection</strong> (×) to start over.
        </p>
      </>
    )
  },
  {
    id: 'set-a-shared-due-date',
    title: 'Give two tasks the same due date',
    content: (
      <>
        <p>
          Maya is making a bookmark that doubles as a map for Tide Books. She needs to print it at
          full size and walk from the till to poetry before approving the proof. If the numbered
          aisles send someone to Drama instead, she can fix the arrow before the print run.
        </p>
        <ol start={4}>
          <li>
            Select <strong>Print at actual size</strong> and <strong>Walk the route</strong>. Leave{' '}
            <strong>Sketch the floor plan</strong> out: that work is already done.
          </li>
          <li>
            Click <strong>Due Date</strong>, then choose <strong>Tomorrow</strong>. Both checks are
            now due tomorrow, so Maya can print the bookmark and test the route in one visit.
          </li>
        </ol>
        <a
          href="/guides/update-multiple-tasks-at-once/due-date-menu.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/update-multiple-tasks-at-once/due-date-menu.webp"
            width="1550"
            height="900"
            alt="Print at actual size and Walk the route are checked. The bar shows 2 selected and the Due Date menu is open to the list that includes Tomorrow."
          />
        </a>
        <ol start={6}>
          <li>
            Check the due date on both task rows. The selection clears after the update. If a row
            disappears because you were filtering by the old date, clear that filter to find it.
          </li>
        </ol>
        <a
          href="/guides/update-multiple-tasks-at-once/shared-due-date.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/update-multiple-tasks-at-once/shared-due-date.webp"
            width="1550"
            height="365"
            alt="Both Tide Books tasks appear under Tomorrow with Dec 30 due dates. The two Oak Bakery tasks keep their original dates."
          />
        </a>
        <p>
          Use <strong>Pick a date...</strong> for a specific day or <strong>Remove due date</strong>{' '}
          to clear the deadline on every selected task. If you picked the wrong day, press{' '}
          <kbd>⌘</kbd> + <kbd>Z</kbd> on Mac or <kbd>Ctrl</kbd> + <kbd>Z</kbd> on Windows and Linux
          within 10 seconds to restore the previous dates.
        </p>
      </>
    )
  },
  {
    id: 'other-bulk-actions',
    title: 'Choose another bulk action',
    content: (
      <ul>
        <li>
          <strong>Complete</strong> marks the selected tasks done without reopening completed tasks.
        </li>
        <li>
          <strong>Priority</strong> sets one priority for the selection. Choose{' '}
          <strong>No Priority</strong> to clear it.
        </li>
        <li>
          <strong>Move to</strong> puts the tasks in another project. Archived projects don’t appear
          in the menu.
        </li>
        <li>
          <strong>Archive</strong> archives the selected tasks. In <strong>Archived</strong>, use{' '}
          <strong>Unarchive</strong> to restore them.
        </li>
        <li>
          <strong>Delete</strong> opens a confirmation before removing the selected tasks.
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
          <Link to="/features/build-and-save-a-task-filter">Build and save a task filter</Link>
        </li>
        <li>
          <Link to="/features/set-task-dates-with-natural-language">
            Set task dates with natural language
          </Link>
        </li>
        <li>
          <Link to="/features/edit-multiple-notes-at-once">Edit multiple notes at once</Link>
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

export function UpdateMultipleTasksAtOncePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="updateMultipleTasksAtOnce" />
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
          <h1>Update multiple tasks at once</h1>
          <p>
            Select several tasks in MemryNote on desktop and give them the same due date without
            opening each one.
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
