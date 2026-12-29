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
    id: 'find-the-note',
    title: 'Find the note ID',
    content: (
      <>
        <p>
          You need the <code>memrynote</code> terminal command that ships with the desktop app.
          Follow the <a href={`${DOCS_URL}/user-guide/cli`}>Command Line setup guide</a> to install
          it and select a default vault. Run the export in a terminal on your computer, not in the
          mobile app. The command does not open a desktop window.
        </p>
        <ol>
          <li>
            Look up the note by title. Maya looks up <strong>Lisbon by tram</strong> so she can
            review the draft outside her vault.
            <pre className="my-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <code>{'memrynote --json notes resolve "Lisbon by tram"'}</code>
            </pre>
          </li>
          <li>
            Check that the returned <code>path</code> names the note you want and that{' '}
            <code>fileType</code> is <code>"markdown"</code>. Then copy its <code>id</code>. If the
            result is <code>null</code>, check the title and vault before continuing.
          </li>
        </ol>
        <p>
          If the note is in a different vault, put <code>--vault "path/to/your vault"</code> before{' '}
          <code>notes</code> in both commands. Use the same vault for lookup and export.
        </p>
        <figure>
          <a
            href="/guides/export-a-note-as-markdown-with-the-cli/resolve.webp"
            className="block cursor-zoom-in"
          >
            <img
              src="/guides/export-a-note-as-markdown-with-the-cli/resolve.webp"
              width="816"
              height="200"
              alt="The CLI returns the ID and path for Lisbon by tram in the Lisbon folder."
            />
          </a>
          <figcaption>
            Recorded CLI output. The example selects the Maya vault explicitly.
          </figcaption>
        </figure>
      </>
    )
  },
  {
    id: 'export-the-copy',
    title: 'Export to a new file',
    content: (
      <>
        <ol start={3}>
          <li>
            Start in a directory outside your vault. Choose a new <code>.md</code> filename. Export
            replaces an existing file at the destination.
          </li>
          <li>
            Run the export. Replace <code>note_abc123</code> with the ID from step 2.
            <pre className="my-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <code>
                {'memrynote --json notes export-markdown note_abc123 "exports/lisbon-by-tram.md"'}
              </code>
            </pre>
          </li>
        </ol>
        <p>
          After <code>export-markdown</code>, give the note ID first and the destination filename
          second. A relative destination starts in your terminal’s current directory. The CLI
          creates the <code>exports</code> folder if it does not exist.
        </p>
      </>
    )
  },
  {
    id: 'check-the-file',
    title: 'Open the exported file',
    content: (
      <>
        <ol start={5}>
          <li>
            Look for <code>"success": true</code> in the response. Open{' '}
            <code>exports/lisbon-by-tram.md</code> in a text editor and look for{' '}
            <strong>First light in Alfama</strong>.
          </li>
        </ol>
        <p>
          The CLI copies the note’s Markdown file as saved. The headings, frontmatter at the top of
          the file, and the <code>[[Lisbon Itinerary]]</code> link stay in the copy. The original
          note stays in the vault. Edits to the copy do not update the original.
        </p>
        <p>
          Export copies one file. It does not bring along linked notes or attachments. If you share
          the copy, open it outside the vault first to see what a reader can access.
        </p>
        <a
          href="/guides/export-a-note-as-markdown-with-the-cli/export.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/export-a-note-as-markdown-with-the-cli/export.webp"
            width="816"
            height="365"
            alt="The CLI confirms the export. The exported file contains tags, the First light in Alfama heading, and the Lisbon Itinerary link text."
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
          <a href={`${DOCS_URL}/user-guide/cli-reference#export-markdown`}>
            Read the export command reference
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes</a>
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

export function ExportANoteAsMarkdownWithTheCliPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="exportANoteAsMarkdownWithTheCli" />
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
            <h1>Export a note as Markdown with the CLI</h1>
            <p>
              Save a separate copy of an existing Markdown note to read or share outside your
              MemryNote vault.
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
