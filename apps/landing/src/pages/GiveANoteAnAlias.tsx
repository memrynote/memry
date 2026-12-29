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
    id: 'add-an-alias',
    title: 'Give an existing note another name',
    content: (
      <>
        <p>
          Studio North’s homepage draft points to <strong>East Quay Library</strong>. Save{' '}
          <strong>EQL</strong> as shorthand for that case study.
        </p>
        <ol>
          <li>Open an unlocked note in your desktop vault.</li>
          <li>
            Open <strong>More actions (⋯)</strong> and choose <strong>Add another name…</strong>.
          </li>
          <li>
            Type <strong>EQL</strong> and press <kbd>Enter</kbd>. Look for <strong>also EQL</strong>{' '}
            below the unchanged title.
          </li>
        </ol>
        <a href="/guides/give-a-note-an-alias/saved-name.webp" className="block cursor-zoom-in">
          <img
            src="/guides/give-a-note-an-alias/saved-name.webp"
            width="880"
            height="625"
            alt="The East Quay Library case study keeps its title and shows also EQL on the line below it."
          />
        </a>
        <p>
          For the first alias, hover near the title for <strong>Add details</strong> →{' '}
          <strong>Add another name</strong>. If you change your mind while typing, press{' '}
          <kbd>Esc</kbd> to close the field without saving.
        </p>
      </>
    )
  },
  {
    id: 'link-by-alias',
    title: 'Use the alias in another note',
    content: (
      <>
        <ol start={4}>
          <li>
            In <strong>Homepage Ideas</strong>, type <code>{'[[EQL'}</code>.
          </li>
          <li>
            Choose the <strong>EQL</strong> suggestion with <strong>East Quay Library</strong>{' '}
            underneath. Click the inserted link to open the case study.
          </li>
        </ol>
        <a href="/guides/give-a-note-an-alias/link-picker.webp" className="block cursor-zoom-in">
          <img
            src="/guides/give-a-note-an-alias/link-picker.webp"
            width="800"
            height="530"
            alt="In Homepage Ideas, the wiki-link picker shows EQL with East Quay Library beneath it."
          />
        </a>
        <p>
          Choose a name that isn’t already in use. If another note is titled <strong>EQL</strong>, a
          bare <code>[[EQL]]</code> opens that note instead.
        </p>
      </>
    )
  },
  {
    id: 'name-or-link-text',
    title: 'A title, an alias, and link text do different jobs',
    content: (
      <div className="guide-example">
        <ul>
          <li>
            <strong>Note title:</strong> East Quay Library is the name at the top of the case study.
          </li>
          <li>
            <strong>Stored alias:</strong> EQL belongs to the note and helps you find it again in
            the link picker.
          </li>
          <li>
            <strong>Link display text:</strong> In{' '}
            <code>[[East Quay Library|the library case study]]</code>, the words after{' '}
            <code>|</code> label that link only. They don’t add a name to the note.
          </li>
        </ul>
        <p>
          Picking the EQL suggestion inserts <code>[[East Quay Library|EQL]]</code>: the title is
          the destination, and EQL is the text in the sentence. Use a stored alias for shorthand
          you’ll want in more than one note.
        </p>
      </div>
    )
  },
  {
    id: 'change-or-remove-an-alias',
    title: 'Add, change, or remove a name',
    content: (
      <>
        <p>
          Hover over the <strong>also</strong> line and click <strong>+</strong> to add a second
          name. To change one, click the name, replace it, and press <kbd>Enter</kbd>. To remove it,
          clear the field and press <kbd>Enter</kbd>.
        </p>
        <p>
          Removing EQL leaves <code>[[East Quay Library|EQL]]</code> intact: it points to the title.
          A bare <code>[[EQL]]</code> still needs a note with that name.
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
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links#linking-selected-text`}>
            Turn selected words into a note link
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

export function GiveANoteAnAliasPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="giveANoteAnAlias" />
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
            <h1>Give a note an alias</h1>
            <p>
              Save a nickname for an existing note in MemryNote on desktop, then link to the note
              from another note without renaming it.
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
