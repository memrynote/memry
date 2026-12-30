import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const guideTitle = 'Find notes that link to this note'
const description =
  'Open a note in MemryNote on desktop, find the notes that point to it, and follow a link back to the decision or discussion it came from.'

const sections = [
  {
    id: 'find-backlinks',
    title: 'Start with the note people linked to',
    content: (
      <>
        <ol>
          <li>
            Open the regular note that other notes point to. In Studio North’s redesign, that’s{' '}
            <strong>Homepage Ideas</strong>.
          </li>
          <li>
            Scroll past the note body to its backlinks. Look for a header with a note count and a
            reference count. If the list is collapsed, click the header to expand it.
          </li>
        </ol>
        <p>
          A backlink is an incoming link: <strong>Weekly sync with Sam</strong> links to{' '}
          <strong>Homepage Ideas</strong>, so the sync note appears here. You don’t have to add a
          second link in the homepage note.
        </p>
        <a
          href="/guides/find-notes-that-link-to-this-note/backlinks.webp"
          className="block cursor-zoom-in"
          aria-label="Enlarge the incoming links, outgoing links, and unlinked mentions screenshot"
        >
          <img
            src="/guides/find-notes-that-link-to-this-note/backlinks.webp"
            width="680"
            height="535"
            alt="In Homepage Ideas, Weekly sync with Sam appears among the backlinks, Website Redesign Brief is an unlinked mention, and East Quay Library is an outgoing link."
          />
        </a>
      </>
    )
  },
  {
    id: 'open-a-source-note',
    title: 'Follow a backlink to the decision',
    content: (
      <>
        <ol start={3}>
          <li>
            Find <strong>Weekly sync with Sam</strong>. If its excerpt is collapsed, click the
            chevron beside the title.
          </li>
          <li>
            Click the source title to open the meeting note. The line “Homepage Ideas approved for
            build” records the decision; farther down, Maya owes Sam a narrower library crop.
          </li>
        </ol>
        <p>
          Read the excerpt first. A workshop can link to the same draft to discuss it; the sync note
          links to it to record approval. The two links don’t tell you the same thing.
        </p>
        <a
          href="/guides/find-notes-that-link-to-this-note/source.webp"
          className="block cursor-zoom-in"
          aria-label="Enlarge the Weekly sync with Sam screenshot"
        >
          <img
            src="/guides/find-notes-that-link-to-this-note/source.webp"
            width="680"
            height="770"
            alt="Weekly sync with Sam links to Homepage Ideas in the build approval and says Maya owes Sam a narrower East Quay Library crop."
          />
        </a>
      </>
    )
  },
  {
    id: 'tell-the-lists-apart',
    title: 'Tell incoming links from outgoing links and mentions',
    content: (
      <ul className="space-y-2">
        <li>
          <strong>Backlinks:</strong> other notes point here.
        </li>
        <li>
          <strong>Outgoing links:</strong> this note points elsewhere.{' '}
          <strong>East Quay Library</strong> is outgoing from <strong>Homepage Ideas</strong>{' '}
          because it’s where the draft sends a visitor on their first tap.
        </li>
        <li>
          <strong>Unlinked mentions:</strong> another note names the current note in plain text but
          doesn’t link to it. Here, <strong>Website Redesign Brief</strong> names the homepage draft
          in its crop instructions without linking to it.
        </li>
      </ul>
    )
  },
  {
    id: 'when-a-backlink-is-missing',
    title: 'Check a missing backlink',
    content: (
      <div className="guide-example">
        <p>
          If the backlinks filter is narrowed, switch it to <strong>All</strong>. Still missing?
          Open the source and check that its link opens this exact note. If it only spells out the
          title, check <strong>Unlinked mentions</strong> instead. If nothing links here, a regular
          note may not show a backlinks section.
        </p>
        <p>
          If the note represents a person, company, or another type of object, look for{' '}
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links#linked-here`}>Linked here</a> instead.
        </p>
      </div>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links#unlinked-mentions`}>
            Turn an unlinked mention into a link
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links#outgoing-links`}>
            See where a note links
          </a>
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

export function FindNotesThatLinkToThisNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="findNotesThatLinkToThisNote" />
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
            <h1>{guideTitle}</h1>
            <p>{description}</p>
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
            {sections.map(({ id, title: sectionTitle, content }) => (
              <section key={id} id={id}>
                <h2>{sectionTitle}</h2>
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
