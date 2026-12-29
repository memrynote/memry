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
    id: 'make-a-subfolder',
    title: 'Make a subfolder',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the desktop app. In <strong>Collections</strong>, find the folder
            that should contain the new one. Maya starts with <strong>Lisbon</strong>.
          </li>
          <li>
            Right-click <strong>Lisbon</strong> and choose <strong>New Folder</strong>. Replace the
            name in the new row with <strong>Field notes</strong> and press <kbd>Enter</kbd>.
          </li>
        </ol>
        <a
          href="/guides/organize-notes-in-nested-folders/new-folder.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/organize-notes-in-nested-folders/new-folder.webp"
            width="1290"
            height="830"
            alt="The Lisbon folder’s context menu in Collections shows New Folder below New Note."
          />
        </a>
        <p>
          Look for <strong>Field notes</strong> indented under <strong>Lisbon</strong>. Use the
          parent folder’s menu, not the Collections header, to choose exactly where the subfolder
          goes.
        </p>
      </>
    )
  },
  {
    id: 'move-an-existing-note',
    title: 'Move an existing note',
    content: (
      <>
        <ol start={3}>
          <li>
            Open <strong>Sintra in the rain</strong>. At the top right of the note, open{' '}
            <strong>More actions (⋯)</strong> and choose <strong>Move to folder…</strong>.
          </li>
          <li>
            In <strong>Search folders...</strong>, type <strong>Lisbon/Field notes</strong>. Click
            the matching folder row to move the note.
          </li>
        </ol>
        <a
          href="/guides/organize-notes-in-nested-folders/move-picker.webp"
          className="block max-w-[526px] cursor-zoom-in"
        >
          <img
            src="/guides/organize-notes-in-nested-folders/move-picker.webp"
            width="526"
            height="555"
            alt="The move picker for Sintra in the rain shows Lisbon/Field notes as the destination."
          />
        </a>
        <p>
          Use the full path when several folders share a name. Check <strong>Field notes</strong> in
          the sidebar, expanding it if needed. <strong>Sintra in the rain</strong> is now inside it.{' '}
          <strong>Lisbon Itinerary</strong> stays directly under <strong>Lisbon</strong>.
        </p>
      </>
    )
  },
  {
    id: 'start-a-note-inside',
    title: 'Start a note inside the subfolder',
    content: (
      <>
        <ol start={5}>
          <li>
            Right-click <strong>Field notes</strong> and choose <strong>New Note</strong>. Name it{' '}
            <strong>Sintra route card</strong> and press <kbd>Enter</kbd>.
          </li>
          <li>
            Write the decision you need at Rossio: if the ridge is hidden, take the inland route.
            Link to <strong>Sintra in the rain</strong> for the longer plan.
          </li>
        </ol>
        <a
          href="/guides/organize-notes-in-nested-folders/new-note.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/organize-notes-in-nested-folders/new-note.webp"
            width="1290"
            height="850"
            alt="The Field notes folder’s context menu shows New Note under the Lisbon branch."
          />
        </a>
        <p>
          Starting from the folder’s menu files the note there from the start. There’s no separate
          move.
        </p>
      </>
    )
  },
  {
    id: 'find-the-note-again',
    title: 'Find the note again',
    content: (
      <>
        <p>
          If you have a note open but can’t see it in the sidebar, choose{' '}
          <strong>More actions (⋯)</strong>, then <strong>Reveal in navigation</strong>. The sidebar
          opens the folder path and highlights the note.
        </p>
        <a
          href="/guides/organize-notes-in-nested-folders/folder-tree.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/organize-notes-in-nested-folders/folder-tree.webp"
            width="1280"
            height="640"
            alt="The Lisbon branch shows Lisbon Itinerary at the parent level and both Sintra notes inside Field notes. The open route card links to Sintra in the rain."
          />
        </a>
        <p>
          Collapse <strong>Field notes</strong> when you only need the itinerary. The trip overview
          stays visible under <strong>Lisbon</strong> without the two route notes in the way.
        </p>
        <p className="mt-3 text-sm">
          Cover photo in the screenshots:{' '}
          <a href="https://commons.wikimedia.org/wiki/File:Estaci%C3%B3n_de_Rossio%2C_Lisboa%2C_Portugal%2C_2022-07-24%2C_DD_02.jpg">
            Rossio station by Diego Delso
          </a>
          , <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a> (cropped).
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
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/editing#several-notes-and-folders-at-once`}>
            Move several notes and folders at once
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

export function OrganizeNotesInNestedFoldersPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="organizeNotesInNestedFolders" />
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
            <h1>Organize notes in nested folders</h1>
            <p>
              Create a subfolder, move an existing note into it, and start a new note in the same
              place. Maya keeps her Lisbon itinerary in view and files the Sintra route details one
              level down.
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
