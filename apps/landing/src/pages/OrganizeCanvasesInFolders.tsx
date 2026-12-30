import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/organize-canvases-in-folders'

const sections = [
  { id: 'create-a-folder', title: 'Create a canvas folder' },
  { id: 'move-a-canvas', title: 'Move a canvas into the folder' },
  { id: 'related-guides', title: 'Related guides' }
]

const relatedGuides = [
  ['/features/create-a-canvas', 'Create a canvas'],
  ['/features/add-vault-items-to-a-canvas', 'Add vault items to a canvas'],
  ['/features/organize-cards-into-sections', 'Organize cards into sections']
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

export function OrganizeCanvasesInFoldersPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="organizeCanvasesInFolders" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Organize canvases in folders</h1>
          <p>Create a project folder in the desktop sidebar and move an existing canvas into it.</p>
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
          <section id="create-a-folder">
            <h2>Create a canvas folder</h2>
            <p>
              Maya is preparing a review with Lea. She files <strong>Art direction</strong> under{' '}
              <strong>Studio North</strong> so she can find the board with the print and phone
              checks when they sit down together.
            </p>
            <ol>
              <li>
                Open your vault in the desktop app. In the sidebar, expand <strong>Canvases</strong>
                .
              </li>
              <li>
                Hover over the <strong>Canvases</strong> heading and click{' '}
                <strong>New canvas folder</strong>, the folder button beside the plus sign.
              </li>
              <li>
                Type <strong>Studio North</strong> in the new folder row and press <kbd>Enter</kbd>.
              </li>
            </ol>
          </section>
          <section id="move-a-canvas">
            <h2>Move a canvas into the folder</h2>
            <ol start={4}>
              <li>
                Open the <strong>Canvas actions (⋯)</strong> menu on the{' '}
                <strong>Art direction</strong> row.
              </li>
              <li>
                Choose <strong>Move to folder</strong>, then <strong>Studio North</strong>.
              </li>
            </ol>
            <a href={`${media}/move-to-folder.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/move-to-folder.webp`}
                width="398"
                height="522"
                alt="The Art direction row’s Move to folder submenu lists Studio North as a destination."
              />
            </a>
            <p>
              Expand <strong>Studio North</strong> in the sidebar. <strong>Art direction</strong>{' '}
              now appears indented under the folder instead of at the top level.
            </p>
            <a href={`${media}/canvas-in-folder.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/canvas-in-folder.webp`}
                width="912"
                height="330"
                alt="Art direction is indented under the expanded Studio North folder, beside the board for Lea’s review."
              />
            </a>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              {relatedGuides.map(([url, title]) => (
                <li key={url}>
                  <Link to={url}>{title}</Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
