import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'find-the-block-handle',
    title: 'Find the block handle',
    content: (
      <>
        <p>
          A paragraph, heading, or list item is a block. You can pick it up by its handle instead of
          selecting the words, cutting them, and pasting them somewhere else.
        </p>
        <ol>
          <li>
            Open an editable note in the desktop app. In <strong>East Quay Library</strong>, Maya
            has a photo order for the case study and a reminder to hold the first photo until Lea
            confirms it can be published. The reminder sits below the list, where it is easy to
            miss.
          </li>
          <li>
            Point to the gutter to the left of the paragraph that starts with{' '}
            <strong>Hold the first picture</strong>. Look for the six-dot handle beside that
            paragraph. The handle follows the block you point at, so check which line it sits beside
            before you grab it.
          </li>
        </ol>
        <a href="/guides/move-blocks-within-a-note/handle.webp" className="block cursor-zoom-in">
          <img
            src="/guides/move-blocks-within-a-note/handle.webp"
            width="734"
            height="590"
            alt="In East Quay Library, the six-dot handle is beside the release reminder below the numbered list."
          />
        </a>
      </>
    )
  },
  {
    id: 'drag-the-block',
    title: 'Drag the block into place',
    content: (
      <>
        <ol start={3}>
          <li>
            Press and hold the six-dot handle, then drag it up toward the space just above{' '}
            <strong>Picture order</strong>. Start on the dots rather than on the words, which would
            select text.
          </li>
          <li>
            Wait for the insertion line to appear above the heading, then release. The line marks
            where the block will land, so keep holding if it is still below the heading.
          </li>
        </ol>
        <p>
          Keep the drop in the note body. You are changing the order of the blocks, not moving the
          paragraph to a different note.
        </p>
      </>
    )
  },
  {
    id: 'check-the-new-order',
    title: 'Check the new order',
    content: (
      <>
        <p>
          The reminder now sits above <strong>Picture order</strong>, so the release condition comes
          before the list of photos. The three list items stay in the same order, and the link to
          Lea moves with the paragraph. Close and reopen the note to check that the new order is
          still there.
        </p>
        <a href="/guides/move-blocks-within-a-note/reopened.webp" className="block cursor-zoom-in">
          <img
            src="/guides/move-blocks-within-a-note/reopened.webp"
            width="734"
            height="590"
            alt="The reopened East Quay Library note shows the release reminder above the heading and all three numbered shots."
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
          <a href={`${DOCS_URL}/user-guide/notes/editing#block-menu`}>Use the block menu</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes</a>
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

export function MoveBlocksWithinANotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="moveBlocksWithinANote" />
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
          <h1>Move blocks within a note</h1>
          <p>
            Rearrange a note in MemryNote on desktop by dragging a whole block above or below
            another one. The order changes without rewriting the content.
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
