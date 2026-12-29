import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/connect-cards-on-a-canvas'

const sections = [
  { id: 'draw-an-arrow', title: 'Draw an arrow between cards' },
  { id: 'check-the-connection', title: 'Check that both ends are attached' },
  { id: 'related-guides', title: 'Related guides' }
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

export function ConnectCardsOnACanvasPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="connectCardsOnACanvas" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Connect cards on a canvas</h1>
          <p>
            Draw an arrow that stays attached when you rearrange the board. Start with two cards on
            the same canvas in the MemryNote desktop app.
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
          <section id="draw-an-arrow">
            <h2>Draw an arrow between cards</h2>
            <p>
              Studio North’s brief calls for testing the East Quay Library case study on a phone
              before reusing the layout for two schools. Maya draws an arrow from{' '}
              <strong>Website Redesign Brief</strong> to <strong>East Quay Library</strong> so the
              first delivery is easy to spot on the launch board.
            </p>
            <ol>
              <li>
                Open the board from <strong>Canvases</strong> in the sidebar. If the items aren’t
                there yet, use <strong>Add card</strong> to put both on the board.
              </li>
              <li>
                Choose <strong>Arrow</strong> in the canvas toolbar, or press <kbd>A</kbd> or{' '}
                <kbd>5</kbd> with the canvas focused.
              </li>
              <li>
                Start the drag inside the source card. Drag onto the destination card and release
                over it so the arrow attaches to both cards, not to the space between them.
              </li>
            </ol>
            <img
              src={`${media}/arrow-tool.webp`}
              width="650"
              height="99"
              alt="The Arrow tool is selected in the canvas toolbar, between Ellipse and Line."
            />
          </section>
          <section id="check-the-connection">
            <h2>Check that both ends are attached</h2>
            <ol start={4}>
              <li>
                Switch to <strong>Selection</strong> and drag one of the cards. The arrow should
                follow it. If an end stays behind, redraw the arrow with that end on the card.
              </li>
              <li>
                Reopen the board from <strong>Canvases</strong>. The arrow is saved with the board;
                it does not insert a wiki link into either note.
              </li>
            </ol>
            <a href={`${media}/connected-cards.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/connected-cards.webp`}
                width="1260"
                height="442"
                alt="On the reopened board, an arrow points from Website Redesign Brief to East Quay Library."
              />
            </a>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <Link to="/features/create-a-canvas">Create a canvas</Link>
              </li>
              <li>
                <Link to="/features/add-vault-items-to-a-canvas">Add vault items to a canvas</Link>
              </li>
              <li>
                <Link to="/features/link-two-notes">Link two notes</Link>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
