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
    id: 'link-an-existing-task',
    title: 'Link a note to an existing task',
    content: (
      <>
        <p>
          Maya is clearing a photo for Studio North’s winter ad. Her task links to{' '}
          <strong>East Quay Library</strong>, which lists the bench photo. She adds the{' '}
          <strong>Winter issue</strong> brief to find the layout and credit instructions right from
          the task.
        </p>
        <ol>
          <li>
            In the desktop app, open the vault that holds both the task and the note. In{' '}
            <strong>Tasks</strong>, click <strong>Clear the bench photograph for print</strong> to
            open its details.
          </li>
          <li>
            Under <strong>Related</strong>, click <strong>Add related item</strong>.
          </li>
          <li>
            In <strong>Search related…</strong>, type <strong>Winter issue</strong> and select the
            note. Search looks beyond the recent items shown when the picker first opens.
          </li>
        </ol>
        <a href="/guides/link-a-task-to-a-note/pick-note.webp" className="block cursor-zoom-in">
          <img
            src="/guides/link-a-task-to-a-note/pick-note.webp"
            width="266"
            height="194"
            alt="The task already links to East Quay Library. Searching Related finds the Winter issue note."
          />
        </a>
        <p>
          Both notes now appear under <strong>Related</strong>. Adding the brief keeps the library
          note linked and leaves the original task in its project.
        </p>
      </>
    )
  },
  {
    id: 'find-the-task-from-the-note',
    title: 'Open the same task from the note',
    content: (
      <>
        <ol start={4}>
          <li>
            Click <strong>Winter issue</strong> under <strong>Related</strong> to open the brief.
          </li>
          <li>
            Below the note body, look under <strong>Linked Tasks</strong>. Click{' '}
            <strong>Clear the bench photograph for print</strong> to reopen the same task.
          </li>
        </ol>
        <a href="/guides/link-a-task-to-a-note/linked-task.webp" className="block cursor-zoom-in">
          <img
            src="/guides/link-a-task-to-a-note/linked-task.webp"
            width="380"
            height="293"
            alt="The Winter issue note lists Clear the bench photograph for print under Linked Tasks."
          />
        </a>
        <p>
          The task shows up in the note’s linked list, not as a new checkbox in the brief. Maya can
          start with the brief during a proof review or open it later from the task. Either way,
          there’s only one task to update.
        </p>
        <p>
          Linked the wrong note? Hover over its row under <strong>Related</strong> and click its
          remove button. This removes the link, not the note or the task.
        </p>
      </>
    )
  },
  {
    id: 'create-a-new-task-in-the-note',
    title: 'Create a task in the note instead',
    content: (
      <>
        <p>
          Use this for new work that belongs on a line in the brief. Maya already has a task for
          clearing the photo; moving its credit away from the gutter is a separate layout edit.
        </p>
        <ol>
          <li>
            On a blank line in <strong>Winter issue</strong>, type <kbd>/task</kbd> and choose{' '}
            <strong>Task</strong>.
          </li>
          <li>
            Type <strong>Move the photo credit away from the gutter</strong> and press{' '}
            <kbd>Enter</kbd> to finish the title. The new task appears as a row in the note body and
            is linked back to the brief from Tasks.
          </li>
        </ol>
        <a href="/guides/link-a-task-to-a-note/new-task-row.webp" className="block cursor-zoom-in">
          <img
            src="/guides/link-a-task-to-a-note/new-task-row.webp"
            width="665"
            height="249"
            alt="A new gutter-credit task appears as a row in the Winter issue brief, below the layout instructions."
          />
        </a>
        <p>
          If you already have a task for the work, use <strong>Related</strong> instead. Typing the
          same title into a new task block creates another task rather than linking the one you
          already have.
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
          <a href={`${DOCS_URL}/user-guide/tasks/capturing#linking-a-note`}>
            Link a note while capturing a task
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/capturing#from-a-note`}>
            Turn a checklist item into a task
          </a>
        </li>
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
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

export function LinkTaskToNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="linkTaskToNote" />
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
          <h1>Link a task to a note</h1>
          <p>
            In MemryNote on desktop, attach a note to a task you already track, then open the task
            from the note without creating a second one.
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
