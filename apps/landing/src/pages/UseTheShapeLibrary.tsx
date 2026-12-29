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
    id: 'save-a-shape',
    title: 'Save a shape to the library',
    content: (
      <>
        <p>
          Maya is sketching the East Quay Library case study for Studio North. Sam needs to find the
          ground plan with one thumb. Maya saves a phone outline and a <strong>Ground plan</strong>{' '}
          button so she can compare two button colors without redrawing the layout.
        </p>
        <ol>
          <li>
            Open a board under <strong>Canvases</strong> in the desktop app. If the section is
            hidden, turn on <strong>Canvas</strong> under <strong>Settings</strong> →{' '}
            <strong>Features</strong>.
          </li>
          <li>
            Drag a selection box around the shapes you want to keep together. Right-click that
            selection and choose <strong>Add to library</strong>.
          </li>
          <li>
            Click <strong>Library</strong> in the canvas toolbar. The selection appears as one tile
            under <strong>Personal Library</strong>.
          </li>
        </ol>
        <a
          href="/guides/use-the-shape-library/add-to-library.webp"
          className="block cursor-zoom-in"
        >
          <img
            className="max-w-[420px]"
            src="/guides/use-the-shape-library/add-to-library.webp"
            width="420"
            height="606"
            alt="The selected phone sketch on the canvas has a context menu open with Add to library highlighted."
          />
        </a>
      </>
    )
  },
  {
    id: 'reuse-on-another-canvas',
    title: 'Reuse it on another canvas',
    content: (
      <>
        <ol start={4}>
          <li>
            Open another canvas in the same vault and open <strong>Library</strong>. The saved tile
            is available there too.
          </li>
          <li>
            Drag the tile onto the board. To add another copy, reopen <strong>Library</strong> if
            the panel closed, then drag the same tile again. Each copy is editable. Changes on the
            board leave the saved tile unchanged.
          </li>
        </ol>
        <p>
          On <strong>East Quay phone review</strong>, Maya changes one button’s fill to yellow. Both
          buttons have the same size and position, so Sam can compare which color he spots first.
          When Maya reopens the board, both copies are there and the saved tile is still blue.
        </p>
        <a href="/guides/use-the-shape-library/reused-shapes.webp" className="block cursor-zoom-in">
          <img
            src="/guides/use-the-shape-library/reused-shapes.webp"
            width="891"
            height="551"
            alt="Two phone outlines have Ground plan buttons in the same position, one blue and one yellow. Personal Library still shows the blue original."
          />
        </a>
      </>
    )
  },
  {
    id: 'import-a-shape-kit',
    title: 'Import a shape kit',
    content: (
      <>
        <p>
          If you already have an <code>.excalidrawlib</code> file, open it from the panel:
        </p>
        <ol>
          <li>
            Open <strong>Library</strong> on a canvas and click the panel’s <strong>⋯</strong> menu.
          </li>
          <li>
            Choose <strong>Open</strong> and select the file. The imported shapes appear as tiles
            you can drag onto the board.
          </li>
        </ol>
        <p>
          The library is shared by canvases in the same vault on this device. It does not sync. To
          use a kit on another computer, open the <code>.excalidrawlib</code> file there too.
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
          <Link to="/features/create-a-canvas">Create a canvas</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/canvas/cards-and-links#adding-cards`}>
            Add live cards to a canvas
          </a>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-canvas">Link a task to a canvas</Link>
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

export function UseTheShapeLibraryPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="useTheShapeLibrary" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Use the shape library</h1>
          <p>
            Save a drawing once and drag editable copies onto other canvases in MemryNote on
            desktop.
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
            <section key={id} id={id} className="space-y-4">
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
