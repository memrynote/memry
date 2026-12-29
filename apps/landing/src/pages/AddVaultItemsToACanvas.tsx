import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/add-vault-items-to-a-canvas'

const sections = [
  { id: 'add-existing-items', title: 'Add existing items' },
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

export function AddVaultItemsToACanvasPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="addVaultItemsToACanvas" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Add vault items to a canvas</h1>
          <p>
            Put existing vault items side by side as cards without copying their contents. Start
            with a canvas and the items you want to add in the same vault in the desktop app.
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
          <section id="add-existing-items">
            <h2>Add existing items</h2>
            <p>
              Before sending June the Night Bus mix, Maya wants the take 4 notes beside her final
              listening check. She puts the <strong>Mix</strong> note and{' '}
              <strong>Check on earbuds</strong> task on the same canvas.
            </p>
            <ol>
              <li>
                Open your board from <strong>Canvases</strong> in the sidebar. Click{' '}
                <strong>Add card</strong> at the bottom of the canvas.
              </li>
              <li>
                Search for <strong>Mix</strong> and choose the existing result under{' '}
                <strong>Notes</strong>, not <strong>Create note &quot;Mix&quot;</strong>.
              </li>
              <li>
                Click <strong>Add card</strong> again. Search for <strong>Check on earbuds</strong>{' '}
                and choose it under <strong>Tasks</strong>. Both cards are now on the board.
              </li>
            </ol>
            <a href={`${media}/task-picker.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/task-picker.webp`}
                width="542"
                height="264"
                alt="The Add card search shows Check on earbuds under Tasks in the Night Bus EP project."
              />
            </a>
            <p>
              If a search result says <strong>On canvas</strong>, selecting it takes you to the card
              you already added instead of making another one. Close and reopen the canvas to see
              both saved cards.
            </p>
            <a href={`${media}/cards.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/cards.webp`}
                width="1026"
                height="476"
                alt="On the reopened canvas, the Mix note and Check on earbuds task are separate cards."
              />
            </a>
          </section>
          <section id="open-the-original">
            <h2>Open the original</h2>
            <ol start={4}>
              <li>
                On the <strong>Mix</strong> card, click the diagonal arrow in the top-right corner (
                <strong>Open in tab</strong>) to open the original note.
              </li>
            </ol>
            <p>
              The original <strong>Mix</strong> note opens in its own tab. The cards reference
              existing items; they don’t make separate copies of their contents.
            </p>
            <a href={`${media}/original-note.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/original-note.webp`}
                width="940"
                height="680"
                alt="The original Mix note is open in its own tab beside the Night Bus listening check canvas tab."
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
                <a href={`${DOCS_URL}/user-guide/canvas/cards-and-links#adding-cards`}>
                  Drag items onto a canvas or add a whole tag or folder
                </a>
              </li>
              <li>
                <Link to="/features/link-a-task-to-a-canvas">Link a task to a canvas</Link>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
