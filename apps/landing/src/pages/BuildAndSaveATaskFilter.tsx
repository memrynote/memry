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
    id: 'build-the-filter',
    title: 'Build rules for the tasks you need',
    content: (
      <>
        <p>
          Lea signs off on the Winter Issue print proof before Maya sends the PDF to the printer.
          Maya wants both tasks in one list without pulling in every task for the issue.
        </p>
        <ol>
          <li>
            In the desktop app, open <strong>Tasks</strong>. Set the date scope to{' '}
            <strong>All</strong> and select <strong>Winter Issue</strong> in the project picker.
            Start without any active filters so they don’t carry into this example.
          </li>
          <li>
            Open <strong>Filter</strong> in the Tasks toolbar and choose{' '}
            <strong>Advanced filter…</strong>.
          </li>
          <li>
            Click <strong>Add rule</strong>. Choose <strong>Title</strong> and{' '}
            <strong>contains</strong>, then enter <strong>proof</strong>. Add a second{' '}
            <strong>Title contains</strong> rule for <strong>printer</strong>.
          </li>
          <li>
            Change <strong>Match all of these</strong> to <strong>Match any of these</strong>. Check
            the match count at the bottom of the builder. Click outside the builder to close it. The
            rules appear above the task list.
          </li>
        </ol>
        <p>
          <strong>Review proof with Lea</strong> and <strong>Send PDF to printer</strong> each match
          one rule. <strong>Confirm ad size</strong> matches neither. With <strong>all</strong>{' '}
          instead of <strong>any</strong>, a title would need to contain both words. The count
          includes <strong>Design the print ad</strong>, the parent task, so you can see where the
          two matching subtasks belong.
        </p>
        <a href="/guides/build-and-save-a-task-filter/rules.webp" className="block cursor-zoom-in">
          <img
            src="/guides/build-and-save-a-task-filter/rules.webp"
            width="1039"
            height="246"
            alt="The builder matches any of two title rules, proof or printer. Both matching subtasks appear under Design the print ad."
          />
        </a>
      </>
    )
  },
  {
    id: 'save-the-filter',
    title: 'Save the rules under a name',
    content: (
      <>
        <ol start={5}>
          <li>
            Open <strong>Filter</strong> again. In <strong>Save current filter...</strong>, type{' '}
            <strong>Print handoff</strong> and click <strong>Save</strong>.
          </li>
          <li>
            Check for the <strong>Filter saved</strong> message and the named filter below the save
            field.
          </li>
        </ol>
        <a
          href="/guides/build-and-save-a-task-filter/saved.webp"
          className="block max-w-[378px] cursor-zoom-in"
        >
          <img
            src="/guides/build-and-save-a-task-filter/saved.webp"
            width="378"
            height="94"
            loading="lazy"
            alt="Confirmation: Print handoff has been saved to your filters."
          />
        </a>
        <p>
          For a one-off check, stop after the list narrows. Closing the builder applies the rules,
          but it doesn’t create a named filter. Save when you want to recall the same rules without
          setting them up again.
        </p>
      </>
    )
  },
  {
    id: 'reapply-the-filter',
    title: 'Clear the results and reopen the saved filter',
    content: (
      <>
        <ol start={7}>
          <li>
            Close the menu and click <strong>Clear all</strong> above the task list. The rule
            summary disappears and the other Winter Issue tasks are visible again.
          </li>
        </ol>
        <a
          href="/guides/build-and-save-a-task-filter/cleared.webp"
          className="block max-w-[695px] cursor-zoom-in"
        >
          <img
            src="/guides/build-and-save-a-task-filter/cleared.webp"
            width="695"
            height="333"
            loading="lazy"
            alt="After clearing the filter, Winter Issue shows Confirm ad size and Pull a copy for the studio archive again."
          />
        </a>
        <ol start={8}>
          <li>
            Open <strong>Filter</strong> and choose <strong>Print handoff</strong>. The rule summary
            returns, and the list shows the proof review and printer handoff again.
          </li>
        </ol>
        <a
          href="/guides/build-and-save-a-task-filter/reapplied.webp"
          className="block max-w-[695px] cursor-zoom-in"
        >
          <img
            src="/guides/build-and-save-a-task-filter/reapplied.webp"
            width="695"
            height="246"
            loading="lazy"
            alt="After reapplying Print handoff, the two-rule summary returns and the proof review and printer tasks are visible."
          />
        </a>
        <p>
          The saved filter keeps the rules, not a copy of the tasks that matched when you saved. A
          new matching task can appear the next time you apply it. If a task is missing, check the
          date scope and project picker first. Your rules still apply inside those selections.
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
          <a href={`${DOCS_URL}/user-guide/tasks/filters-sorting#advanced-filter`}>
            Task filter fields, operators, and groups
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/list-vs-kanban`}>Choose a task scope or view</a>
        </li>
        <li>
          <Link to="/features/filter-notes-and-save-a-view">
            Filter notes and save a folder view
          </Link>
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

export function BuildAndSaveATaskFilterPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="buildAndSaveATaskFilter" />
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
          <h1>Build and save a task filter</h1>
          <p>
            Combine rules in Tasks on desktop, then save them under a name so you can reapply the
            filter later.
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
