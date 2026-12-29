import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'find-a-command',
    title: 'Open the palette and find a command',
    content: (
      <>
        <p>
          The Oak Bakery sourdough brief specifies a 400-bag print run. Use the palette to give its
          packaging instructions more room while you review them.
        </p>
        <ol>
          <li>Open a note in your vault in the Mac desktop app.</li>
          <li>
            Press <kbd>⌘</kbd> + <kbd>P</kbd> to open the command palette.
          </li>
          <li>
            Type <code>full width</code>. The <strong>Full width</strong> command is highlighted.
          </li>
        </ol>
      </>
    ),
    still: {
      file: 'palette.webp',
      alt: 'The palette is open over Sourdough brief, with Full width highlighted and Run shown beside the Return key.'
    }
  },
  {
    id: 'run-the-command',
    title: 'Run the command and check the result',
    content: (
      <ol start={4}>
        <li>
          Press <kbd>Return</kbd>. The palette closes and the note’s text column widens.
        </li>
        <li>
          To restore the original width, press <kbd>⌘</kbd> + <kbd>P</kbd> and run{' '}
          <strong>Full width</strong> again.
        </li>
      </ol>
    ),
    still: {
      file: 'result.webp',
      alt: 'The palette is closed and the Oak Bakery sourdough brief stays open, with its packaging instructions in a wider text column.'
    }
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/find-text-in-the-current-note">Find text in the current note</Link>
        </li>
        <li>
          <Link to="/features/manage-and-pin-tabs">Manage and pin tabs</Link>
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

export function RunACommandFromThePalettePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="runACommandFromThePalette" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
            </nav>
            <h1>Run a command from the palette</h1>
            <p>Find an action by name and run it from your keyboard without leaving your note.</p>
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
            {sections.map(({ id, title, content, still }) => (
              <section key={id} id={id}>
                <h2>{title}</h2>
                {content}
                {still && (
                  <a
                    href={`/guides/run-a-command-from-the-palette/${still.file}`}
                    className="block cursor-zoom-in"
                  >
                    <img
                      src={`/guides/run-a-command-from-the-palette/${still.file}`}
                      width="1400"
                      height="840"
                      alt={still.alt}
                    />
                  </a>
                )}
              </section>
            ))}
          </div>
        </article>
        <V2Footer />
      </div>
    </>
  )
}
