import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/link-a-task-to-a-canvas'

const sections = [
  { id: 'link-the-canvas', title: 'Link the canvas from the task' },
  { id: 'open-the-canvas', title: 'Open the linked canvas' },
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

export function LinkATaskToACanvasPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="linkATaskToACanvas" />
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
          <h1>Link a task to a canvas</h1>
          <p>
            Open a canvas straight from the task it informs. Start with a task and a canvas in the
            same vault in the desktop app.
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
          <section id="link-the-canvas">
            <h2>Link the canvas from the task</h2>
            <p>
              Maya wants the red layout comparison at hand before Lea reviews the winter issue
              proof.
            </p>
            <ol>
              <li>
                In <strong>Tasks</strong>, expand <strong>Design the print ad</strong> and open its
                subtask, <strong>Review proof with Lea</strong>.
              </li>
              <li>
                Under <strong>Related</strong>, click <strong>Add related item</strong>.
              </li>
              <li>
                Type <strong>Art direction</strong> and select the canvas result.
              </li>
            </ol>
            <a href={`${media}/picker.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/picker.webp`}
                width="267"
                height="591"
                alt="The Related picker in Review proof with Lea shows Art direction beneath the linked Winter issue note."
              />
            </a>
          </section>
          <section id="open-the-canvas">
            <h2>Open the linked canvas</h2>
            <ol start={4}>
              <li>
                Click <strong>Art direction</strong> under <strong>Related</strong>. The canvas
                opens in its own tab.
              </li>
            </ol>
            <p>
              The link belongs to the existing task. The <strong>Winter issue</strong> note stays
              linked. This creates neither a task nor a canvas card. To place a card for an existing
              task, open the canvas and click <strong>Add card</strong>.
            </p>
            <a href={`${media}/linked.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/linked.webp`}
                width="267"
                height="591"
                alt="Review proof with Lea lists both Winter issue and Art direction under Related."
              />
            </a>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <a href={`${DOCS_URL}/user-guide/tasks/capturing#related-items`}>
                  Link related items to tasks
                </a>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/canvas/cards-and-links#adding-cards`}>
                  Add cards to a canvas
                </a>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
