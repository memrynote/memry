import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function GuideShot({
  file,
  width,
  height,
  alt
}: {
  file: 'find-bar' | 'next-match' | 'vault-search'
  width: number
  height: number
  alt: string
}) {
  const src = `/guides/find-text-in-the-current-note/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width={width} height={height} alt={alt} />
    </a>
  )
}

const sections = [
  {
    id: 'open-the-find-bar',
    title: 'Open the find bar',
    content: (
      <>
        <ol>
          <li>Open the note you want to search in the MemryNote desktop app.</li>
          <li>
            Click in the note, then press <kbd>⌘</kbd> + <kbd>F</kbd> on Mac or <kbd>Ctrl</kbd> +{' '}
            <kbd>F</kbd> on Windows and Linux. Look for <strong>Find, replace, ask...</strong> at
            the top right of the note. The cursor is already in the field.
          </li>
          <li>
            Type a word or short phrase. In <strong>Brand workshop with Lea</strong>, Maya types{' '}
            <strong>licence</strong> to find what she needs in writing before Sam starts the build.
          </li>
        </ol>
        <p>
          The count <strong>1/2</strong> means you’re on the first of two matches. Find ignores case
          and can match part of a word: <strong>licence</strong> also matches{' '}
          <strong>Licences</strong>.
        </p>
        <GuideShot
          file="find-bar"
          width={880}
          height={412}
          alt="Brand workshop with Lea shows 1/2 in the find bar, with the first match highlighted inside Licences."
        />
      </>
    )
  },
  {
    id: 'move-between-matches',
    title: 'Move between matches',
    content: (
      <>
        <ol start={4}>
          <li>
            Keep the cursor in the find bar. Press <kbd>Enter</kbd> for the next match or{' '}
            <kbd>Shift</kbd> + <kbd>Enter</kbd> for the previous one. The note scrolls to bring the
            active highlight into view.
          </li>
          <li>
            Press <kbd>Esc</kbd> in the field or click the close button (×). The highlight clears
            and the note stays at the passage you found.
          </li>
        </ol>
        <p>
          Maya’s second match is the line about getting the font licence in writing. If you see{' '}
          <strong>0</strong>, try a shorter word or check that you’ve opened the right note.
        </p>
        <GuideShot
          file="next-match"
          width={880}
          height={316}
          alt="The find bar shows 2/2 and highlights licence in the line about getting written approval before Sam starts the build."
        />
      </>
    )
  },
  {
    id: 'when-to-search-the-vault',
    title: 'When to search the whole vault',
    content: (
      <>
        <p>
          Use <strong>Find</strong> when you know which note to read. It takes you to text inside
          that note. Use <strong>Search</strong> when you don’t know which item holds what you need.
          It lists matches across notes, journal entries, tasks, and inbox items.
        </p>
        <p>
          For example, Lea’s separate note about web and print rights won’t add to the workshop’s
          find count. To locate it, click the <strong>Search or jump to…</strong> magnifier or press{' '}
          <kbd>⌘</kbd> + <kbd>K</kbd> on Mac or <kbd>Ctrl</kbd> + <kbd>K</kbd> on Windows and Linux.
          Search for <strong>licence</strong> and open <strong>Lea Park</strong> from the results.
        </p>
        <GuideShot
          file="vault-search"
          width={830}
          height={518}
          alt="Vault Search for licence lists the workshop and Lea Park separately. Lea’s preview says the licence must cover web and print."
        />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/search`}>Search across your vault</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/find-in-page`}>
            Find in Page: large files and PDFs
          </a>
        </li>
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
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

export function FindTextInTheCurrentNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="findTextInTheCurrentNote" />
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
          <h1>Find text in the current note</h1>
          <p>
            Jump to a passage in the note you already have open, without searching the whole vault.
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
