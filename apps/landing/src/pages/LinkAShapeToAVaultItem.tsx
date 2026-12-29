import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/link-a-shape-to-a-vault-item'

const sections = [
  { id: 'link-a-shape', title: 'Link a shape' },
  { id: 'open-the-original', title: 'Open the original' },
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

export function LinkAShapeToAVaultItemPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="linkAShapeToAVaultItem" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Link a shape to a vault item</h1>
          <p>
            Make a shape on your desktop canvas open an existing item in the same vault. Keep the
            sketch simple without adding a card or copying the item’s contents onto the board.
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
          <section id="link-a-shape">
            <h2>Link a shape</h2>
            <p>
              Maya’s Lisbon route sketch has a box for the first morning in Alfama. She links it to{' '}
              <strong>Lisbon Itinerary</strong> so she can check where the 28E ride fits into the
              day without putting the full itinerary on the board.
            </p>
            <ol>
              <li>
                Open your canvas and select one drawn shape, such as the{' '}
                <strong>Day 1 · Alfama</strong> rectangle. You can’t link a card: it already opens
                its own item.
              </li>
              <li>
                In the shape properties panel, under <strong>Actions</strong>, click the chain
                button (<strong>Add link</strong>). If you don’t see Actions, scroll down in the
                panel. You can also press <kbd>⌘</kbd> + <kbd>K</kbd> on Mac or <kbd>Ctrl</kbd> +{' '}
                <kbd>K</kbd> on Windows and Linux.
              </li>
              <li>
                In <strong>Link to item</strong>, search for <strong>Lisbon Itinerary</strong> and
                choose the existing note under <strong>Notes</strong>.
              </li>
            </ol>
            <a href={`${media}/link-picker.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/link-picker.webp`}
                width="620"
                height="385"
                alt="The link picker shows Lisbon Itinerary under Notes above the selected Day 1 Alfama rectangle."
              />
            </a>
          </section>
          <section id="open-the-original">
            <h2>Open the original</h2>
            <ol start={4}>
              <li>
                Move the linked shape slightly before closing the canvas. On the desktop build used
                here, choosing the note showed <strong>Linked.</strong> but the link wasn’t saved
                until the shape moved.
              </li>
              <li>
                Reopen the board from <strong>Canvases</strong> in the sidebar. Click the link icon
                at the shape’s upper-right corner. The original <strong>Lisbon Itinerary</strong>{' '}
                note opens in its own tab.
              </li>
            </ol>
            <a href={`${media}/reopened-shape.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/reopened-shape.webp`}
                width="790"
                height="245"
                alt="The reopened Lisbon route sketch shows a link icon at the upper-right of Day 1 Alfama, beside the Day 2 Sintra shape."
              />
            </a>
            <a href={`${media}/original-note.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/original-note.webp`}
                width="930"
                height="788"
                alt="The original Lisbon Itinerary note is open next to the canvas tab, with the first days in Alfama and Sintra."
              />
            </a>
            <p>
              A vault link opens an existing item. <strong>Link to object</strong> jumps to a shape
              on the same board instead. An arrow between cards connects them on the canvas; it
              doesn’t turn a shape into a shortcut to a note.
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
