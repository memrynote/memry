import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/turn-a-mind-map-into-a-canvas'

const sections = [
  {
    id: 'save-the-mind-map',
    title: 'Save the mind map',
    content: (
      <>
        <p>
          Maya is planning the East Quay Library case study for Studio North. She wants a board for
          trying a different picture order while Lea checks whether the first photo can run.
        </p>
        <ol>
          <li>
            In the desktop app, open the note you want to work from. Maya opens{' '}
            <strong>East Quay Library</strong>.
          </li>
          <li>
            Click <strong>Show mind map</strong>, the hierarchy icon in the note header. If the icon
            is missing, check that <strong>Canvas</strong> is enabled in <strong>Settings</strong> →{' '}
            <strong>Features</strong>.
          </li>
          <li>
            Click <strong>Save as canvas</strong>, the disk icon at the right end of the mind map’s
            toolbar. It’s beside <strong>Copy as vector</strong>, not in the note’s overflow menu.
          </li>
        </ol>
      </>
    ),
    image: {
      file: 'save-as-canvas.webp',
      width: 210,
      height: 95,
      alt: 'Mind map toolbar below the note header. Save as canvas is the rightmost button, shown as a disk.'
    }
  },
  {
    id: 'open-the-new-canvas',
    title: 'Open the new canvas',
    content: (
      <>
        <ol start={4}>
          <li>
            Expand <strong>Canvases</strong> in the sidebar. Click the new top-level canvas named
            after the note, <strong>East Quay Library</strong> in this example.
          </li>
        </ol>
        <p>
          The map’s boxes and labels become shapes, not live note cards. The branches become arrows
          attached to the shapes, and the root box shows the snapshot date. The picture order is on
          the board, but the case study’s full text stays in the note.
        </p>
        <p>
          The canvas is a separate document. You can edit its shapes without changing the note, and
          later edits to the note don’t update the canvas. The mind map you open from the note is
          still a view of that note.
        </p>
      </>
    ),
    image: {
      file: 'east-quay-library-canvas.webp',
      width: 1494,
      height: 690,
      alt: 'East Quay Library selected under Canvases. The dated root box connects to the case-study heading and a Picture order branch with three numbered picture descriptions.'
    }
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/view-a-note-as-a-mind-map">View a note as a mind map</Link>
        </li>
        <li>
          <Link to="/features/add-vault-items-to-a-canvas">Add vault items to a canvas</Link>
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

export function TurnAMindMapIntoACanvasPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="turnAMindMapIntoACanvas" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Turn a mind map into a canvas</h1>
          <p>Save a note’s mind map as an editable desktop canvas without changing the note.</p>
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
          {sections.map(({ id, title, content, image }) => (
            <section key={id} id={id}>
              <h2>{title}</h2>
              {content}
              {image && (
                <a href={`${media}/${image.file}`} className="block cursor-zoom-in">
                  <img
                    src={`${media}/${image.file}`}
                    width={image.width}
                    height={image.height}
                    alt={image.alt}
                  />
                </a>
              )}
            </section>
          ))}
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
