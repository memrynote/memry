import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'insert-diagram',
    title: 'Insert a diagram',
    content: (
      <>
        <ol start={1}>
          <li>
            Open an editable note in the desktop app and start an empty line where the diagram
            should go. If you need a blank note,{' '}
            <Link to="/features/create-a-note">create one</Link> first.
          </li>
          <li>
            Type <kbd>/mermaid</kbd>, then press <kbd>Enter</kbd> when <strong>Diagram</strong> is
            selected.
          </li>
        </ol>
        <p>
          The note shows a starter flowchart with a <strong>Start</strong> box and a{' '}
          <strong>Stop</strong> box.
        </p>
      </>
    )
  },
  {
    id: 'write-source',
    title: 'Draw two routes',
    content: (
      <>
        <ol start={3}>
          <li>Click the flowchart to open its Mermaid source.</li>
          <li>Replace the starter source with these three lines:</li>
        </ol>
        <pre className="overflow-x-auto">
          <code>
            {
              'graph LR\n  A{Weather in Sintra?} -->|Rain| B[Palace and covered lunch]\n  A -->|Clear| C[One garden before the train]'
            }
          </code>
        </pre>
        <p>
          <code>graph LR</code> lays out the chart from left to right. The labels on the arrows tell
          Sam which route to follow, so he can read the decision without opening the source.
        </p>
        <a href="/guides/build-a-diagram/edit.webp" className="block cursor-zoom-in">
          <img
            src="/guides/build-a-diagram/edit.webp"
            width="667"
            height="380"
            alt="The source popup shows the three Mermaid lines and OK below the live Sintra flowchart."
          />
        </a>
      </>
    )
  },
  {
    id: 'save-the-diagram',
    title: 'Keep the drawing in the note',
    content: (
      <>
        <ol start={5}>
          <li>
            Check that the two branches match the plan: palace and covered lunch in rain, one garden
            before the train if it clears.
          </li>
          <li>
            Click <strong>OK</strong> to dismiss the source.
          </li>
        </ol>
        <p>
          If the drawing does not render, reopen the source and check all three lines against the
          example. The note stores Mermaid source in a Markdown code block, so you can edit it again
          when the plan changes.
        </p>
        <a href="/guides/build-a-diagram/saved.webp" className="block cursor-zoom-in">
          <img
            src="/guides/build-a-diagram/saved.webp"
            width="540"
            height="207"
            alt="The saved diagram branches from Weather in Sintra to Palace and covered lunch if it rains, or One garden before the train if it clears."
          />
        </a>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function BuildDiagramPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="buildDiagram" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
              <span aria-hidden="true">/</span>
              <Link to="/features/notes">Notes</Link>
            </nav>
            <h1>Build a diagram</h1>
            <p>
              Turn a plan with two possible outcomes into a flowchart. Sam and Maya can use this one
              to choose a route when they get to Sintra.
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
    </>
  )
}
