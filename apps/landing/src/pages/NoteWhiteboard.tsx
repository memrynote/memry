import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'insert-whiteboard',
    title: 'Insert a whiteboard',
    content: (
      <>
        <p>
          Use the desktop app with <strong>Canvas</strong> turned on in <strong>Settings</strong> →{' '}
          <strong>Features</strong>. If <kbd>/whiteboard</kbd> doesn’t appear in the slash menu,
          check that Canvas is on.
        </p>
        <ol>
          <li>
            Open an editable note and start an empty line where you want the sketch. In the Tide
            Books brief, that’s between the bookmark description and the print checklist.
          </li>
          <li>
            Type <kbd>/whiteboard</kbd> and press <kbd>Enter</kbd> when <strong>Whiteboard</strong>{' '}
            is selected. The drawing tools open right away, and the board takes its title from the
            note: <strong>Bookshop brief whiteboard</strong>.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'draw-the-route',
    title: 'Draw the route',
    content: (
      <>
        <ol start={3}>
          <li>
            Pick <strong>Text</strong> and label the stops: Till, Aisle 2, Stairs and Poetry. Add
            “Left of aisle 5” under Poetry so the last turn is clear.
          </li>
          <li>
            Pick <strong>Arrow</strong> and drag from one stop toward the next. Start at the till,
            pass aisle 2 and turn at the stairs toward Poetry. Use <strong>Draw</strong> instead if
            you want to sketch the route freehand.
          </li>
        </ol>
        <a
          href="/guides/draw-on-a-whiteboard-inside-a-note/edit.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/draw-on-a-whiteboard-inside-a-note/edit.webp"
            width="718"
            height="780"
            alt="Bookshop brief in edit mode, with the drawing toolbar and Done above a route from Till to Aisle 2 to Stairs, then down to Poetry, left of aisle 5."
          />
        </a>
      </>
    )
  },
  {
    id: 'save-and-reopen',
    title: 'Save and reopen the sketch',
    content: (
      <>
        <ol start={5}>
          <li>
            Click <strong>Done</strong> to save and leave drawing mode. The sketch stays in the note
            so you can read it next to the checklist without moving an arrow by accident.
          </li>
          <li>
            Reopen the note to check the route. Click <strong>Edit</strong> to move a label or
            correct an arrow. For more room, click <strong>Open in tab</strong>: it opens the same
            drawing, not a copy.
          </li>
        </ol>
        <a
          href="/guides/draw-on-a-whiteboard-inside-a-note/saved.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/draw-on-a-whiteboard-inside-a-note/saved.webp"
            width="718"
            height="780"
            alt="The reopened Bookshop brief shows the saved route with Edit and Open in tab above it and no drawing toolbar."
            loading="lazy"
          />
        </a>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
          </Link>
        </li>
        <li>
          <Link to="/features/build-a-diagram">Build a diagram from Mermaid text</Link>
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function NoteWhiteboardPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="noteWhiteboard" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
              <span aria-hidden="true">/</span>
              <Link to="/features/notes">Notes</Link>
            </nav>
            <h1>Draw on a whiteboard inside a note</h1>
            <p>
              Sketch an idea without leaving the note it belongs to. In the Tide Books brief, Maya
              draws the route from the till to Poetry so she can check the arrows before printing
              the bookshop’s bookmark.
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
    </>
  )
}
