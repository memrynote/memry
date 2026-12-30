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
    id: 'create-the-canvas',
    title: 'Open a blank canvas',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the desktop app. If <strong>Canvases</strong> is missing from the
            sidebar, open <strong>Settings</strong>. Under <strong>Features</strong>, select{' '}
            <strong>Modules</strong> and turn on <strong>Canvas</strong>.
          </li>
          <li>
            Expand <strong>Canvases</strong> and hover over its heading. Click the{' '}
            <strong>New canvas</strong> button (<strong>+</strong>), not{' '}
            <strong>New canvas folder</strong> beside it. A blank board opens in a tab.
          </li>
          <li>
            Right-click the new board under <strong>Canvases</strong> and choose{' '}
            <strong>Rename</strong>. Type <strong>East Quay picture order</strong> and press{' '}
            <kbd>Enter</kbd>.
          </li>
        </ol>
        <img
          src="/guides/create-a-canvas/rename.webp"
          width="270"
          height="430"
          alt="The new canvas’s sidebar menu shows Rename above Duplicate."
        />
      </>
    )
  },
  {
    id: 'sketch-the-order',
    title: 'Sketch the picture order',
    content: (
      <>
        <p>
          In her <strong>East Quay Library</strong> brief, Maya plans to show the steps full of
          schoolbags, then the ground plan with both entrances, then the empty bench. She needs to
          hold the first image until Lea confirms the release.
        </p>
        <ol start={4}>
          <li>
            Double-click an empty spot on the board and write the three pictures in order:{' '}
            <strong>Steps with schoolbags</strong>, <strong>Plan: both entrances</strong>, and{' '}
            <strong>Empty bench</strong>. Put <strong>Hold for Lea</strong> under the steps so you
            know which image is waiting for approval.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'reopen-the-canvas',
    title: 'Find and reopen the canvas',
    content: (
      <>
        <ol start={5}>
          <li>
            Close the canvas tab. Under <strong>Canvases</strong>, click{' '}
            <strong>East Quay picture order</strong>. The board reopens with the picture order and
            the hold still on it.
          </li>
        </ol>
        <a href="/guides/create-a-canvas/reopened.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-canvas/reopened.webp"
            width="1242"
            height="685"
            loading="lazy"
            alt="The reopened East Quay board shows the steps marked Hold for Lea, the plan with both entrances, and the empty bench."
          />
        </a>
        <p>
          MemryNote saves changes to the board automatically. If you created it at the top level,
          the file is <code>canvases/East Quay picture order.excalidraw</code> inside your vault.
          Boards created in a canvas folder are saved in the matching subfolder of{' '}
          <code>canvases/</code>. Look under <strong>Canvases</strong>, not{' '}
          <strong>Collections</strong>, to open them in the app.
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
          <a href={`${DOCS_URL}/user-guide/canvas/organizing`}>Organize canvases in folders</a>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-canvas">Link a task to a canvas</Link>
        </li>
        <li>
          <Link to="/features/draw-on-a-whiteboard-inside-a-note">
            Draw on a whiteboard inside a note
          </Link>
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

export function CreateACanvasPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="createACanvas" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Create a canvas</h1>
          <p>
            Start a blank board in MemryNote on desktop, sketch an idea, and reopen it from the
            sidebar.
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
