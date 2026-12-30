import '@/v2/v2.css'
import { useRef, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function PhotoCredit() {
  return (
    <span className="text-sm">
      Rossio station cover:{' '}
      <a href="https://commons.wikimedia.org/wiki/File:Estaci%C3%B3n_de_Rossio%2C_Lisboa%2C_Portugal%2C_2022-07-24%2C_DD_02.jpg">
        Diego Delso
      </a>
      , <a href="https://delso.photo/">delso.photo</a>,{' '}
      <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a> (cropped).
    </span>
  )
}

function GuideCapture({
  file,
  width,
  height,
  alt
}: {
  file: string
  width: number
  height: number
  alt: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const src = `/guides/organize-notes-in-nested-folders/${file}.webp`

  return (
    <figure className="my-6" style={{ maxInlineSize: width }}>
      <button
        type="button"
        aria-label={`View full-size screenshot: ${alt}`}
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
        className="block w-full cursor-zoom-in rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        <img src={src} width={width} height={height} alt={alt} className="my-0!" />
      </button>
      <figcaption className="mt-2">
        <PhotoCredit />
      </figcaption>
      <dialog
        ref={dialog}
        aria-label="Full-size screenshot"
        className="m-auto max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] rounded-xl bg-[var(--v2-sheet)] p-4 text-[var(--v2-ink)] backdrop:bg-black/60"
      >
        <form method="dialog" className="mb-3 flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className="rounded-md px-2 py-1 underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            Close screenshot
          </button>
          <PhotoCredit />
        </form>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- This region pans the oversized image with arrow keys. */}
        <section
          aria-label="Screenshot at original size"
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Safari needs an explicit tab stop for keyboard scrolling.
          tabIndex={0}
          onKeyDown={(event) => {
            const left = event.key === 'ArrowRight' ? 40 : event.key === 'ArrowLeft' ? -40 : 0
            const top = event.key === 'ArrowDown' ? 40 : event.key === 'ArrowUp' ? -40 : 0
            if (!left && !top) return
            event.preventDefault()
            event.currentTarget.scrollBy({ left, top })
          }}
          className="mt-0! max-h-[calc(100dvh-9rem)] overflow-auto focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <img
            src={src}
            width={width}
            height={height}
            alt={alt}
            className="m-0! max-w-none p-0!"
            style={{ inlineSize: width }}
          />
        </section>
      </dialog>
    </figure>
  )
}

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
        <GuideCapture
          file="new-folder"
          width={1290}
          height={830}
          alt="The Lisbon folder’s context menu in Collections shows New Folder below New Note."
        />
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
        <GuideCapture
          file="move-picker"
          width={526}
          height={555}
          alt="The move picker for Sintra in the rain shows Lisbon/Field notes as the destination."
        />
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
        <GuideCapture
          file="new-note"
          width={1290}
          height={850}
          alt="The Field notes folder’s context menu shows New Note under the Lisbon branch."
        />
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
        <GuideCapture
          file="folder-tree"
          width={1280}
          height={640}
          alt="The Lisbon branch shows Lisbon Itinerary at the parent level and both Sintra notes inside Field notes. The open route card links to Sintra in the rain."
        />
        <p>
          Collapse <strong>Field notes</strong> when you only need the itinerary. The trip overview
          stays visible under <strong>Lisbon</strong> without the two route notes in the way.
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
