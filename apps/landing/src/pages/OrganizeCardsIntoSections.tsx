import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/organize-cards-into-sections'

const sections = [
  { id: 'draw-a-section', title: 'Draw a section' },
  { id: 'group-and-move-cards', title: 'Group and move cards' },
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

export function OrganizeCardsIntoSectionsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="organizeCardsIntoSections" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Organize cards into sections</h1>
          <p>
            Use named frames to group related cards on a desktop canvas so you can move a whole
            section without rearranging its cards one by one.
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
          <section id="draw-a-section">
            <h2>Draw a section</h2>
            <p>
              Maya is preparing the Harbor beta review. She keeps the market counter trials separate
              from the payment screens she wants Nina to check before the ferry pilot.
            </p>
            <ol>
              <li>
                Open a canvas in the desktop app. Add the notes you want to sort with{' '}
                <strong>Add card</strong> if they aren’t already on the board.
              </li>
              <li>
                In the drawing toolbar, open <strong>More tools</strong> and choose{' '}
                <strong>Frame tool</strong>, or press <kbd>F</kbd>.
              </li>
              <li>
                Drag a rectangle around a card or across an empty area. Double-click the frame’s
                title and type a name, such as <strong>Counter trials</strong>.
              </li>
            </ol>
            <a href={`${media}/frame-tool.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/frame-tool.webp`}
                width="246"
                height="245"
                alt="The More tools menu lists Frame tool first, with F as its shortcut."
              />
            </a>
          </section>
          <section id="group-and-move-cards">
            <h2>Group and move cards</h2>
            <ol start={4}>
              <li>
                Drag <strong>Receipt copy</strong> into <strong>Counter trials</strong> beside{' '}
                <strong>Counter interviews</strong>. Draw a second frame called{' '}
                <strong>Payment review</strong> for <strong>Payment states</strong> and{' '}
                <strong>Checkout review</strong>.
              </li>
              <li>
                Drag the <strong>Payment review</strong> title. Both cards move with the frame,
                while <strong>Counter trials</strong> stays where it was.
              </li>
              <li>
                Close the canvas tab and reopen the board from <strong>Canvases</strong> in the
                sidebar. The two named sections still contain their cards.
              </li>
            </ol>
            <a href={`${media}/sections.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/sections.webp`}
                width="1550"
                height="900"
                alt="The reopened Harbor beta review canvas shows Counter interviews and Receipt copy in Counter trials, and Payment states and Checkout review in Payment review."
              />
            </a>
            <p>
              Leave <strong>Categorize</strong> unused if you only want to group the cards visually,
              without assigning tags or property values.
            </p>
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
                <Link to="/features/connect-cards-on-a-canvas">Connect cards on a canvas</Link>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
