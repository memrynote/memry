import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'start-a-line',
    title: 'Start a heading',
    content: (
      <>
        <ol start={1}>
          <li>
            Open a note in the desktop app. Press <kbd>Enter</kbd> at the end of a paragraph to
            start an empty line.
          </li>
          <li>
            Type <kbd>##</kbd> at the very start of the line.
          </li>
        </ol>
        <p>The two hash marks stay visible until you press Space.</p>
        <a
          href="/guides/format-text-with-markdown-shortcuts/before.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/format-text-with-markdown-shortcuts/before.webp"
            width="670"
            height="256"
            alt="The bookshop proof with two hash marks typed on a new line below the route instructions."
          />
        </a>
      </>
    )
  },
  {
    id: 'finish-the-heading',
    title: 'Write the section title',
    content: (
      <>
        <ol start={3}>
          <li>
            Press <kbd>Space</kbd>. The hash marks disappear and the line becomes a level 2 heading.
          </li>
          <li>
            Type <strong>Aisle 5</strong>, then press <kbd>Enter</kbd> to return to regular text.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'bold-a-word',
    title: 'Make the destination bold',
    content: (
      <>
        <ol start={5}>
          <li>
            Type <strong>Point the arrow left toward</strong> followed by a space.
          </li>
          <li>
            Type <kbd>**Poetry**</kbd> with no spaces between the word and the asterisks.
          </li>
        </ol>
        <p>
          The last asterisk completes the shortcut. The marks disappear, leaving only{' '}
          <strong>Poetry</strong> in bold.
        </p>
        <a
          href="/guides/format-text-with-markdown-shortcuts/saved.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/format-text-with-markdown-shortcuts/saved.webp"
            width="280"
            height="86"
            alt="Aisle 5 is a heading. Only Poetry is bold in the direction below it."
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
          <Link to="/features/notes">Explore notes</Link>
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

export function MarkdownShortcutsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="markdownShortcuts" />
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
            <h1>Format text with Markdown shortcuts</h1>
            <p>
              Give a new section a heading and make one word stand out without opening a menu. Here,
              a bookshop map needs a clearer turn at aisle 5 so readers find Poetry instead of
              Drama.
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
