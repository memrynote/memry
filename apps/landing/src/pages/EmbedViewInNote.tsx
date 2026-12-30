import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'insert-a-view',
    title: 'Insert a view',
    content: (
      <>
        <ol>
          <li>
            In the desktop app, open an editable note. In <strong>Website Redesign Brief</strong>,
            start a new line below the first delivery.
          </li>
          <li>
            Type <kbd>/view</kbd>. Under <strong>Insert</strong>, choose <strong>View</strong>.
          </li>
        </ol>
        <a href="/guides/embed-a-view-in-a-note/menu.webp" className="block cursor-zoom-in">
          <img
            src="/guides/embed-a-view-in-a-note/menu.webp"
            width="680"
            height="301"
            alt="The Insert menu in Website Redesign Brief shows View and New view after typing /view."
          />
        </a>
        <p>
          Choose <strong>View</strong> when the notes already exist. <strong>New view</strong>{' '}
          creates a folder beside the note and lists the notes in that new folder.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-folder',
    title: 'Choose the source folder',
    content: (
      <>
        <ol start={3}>
          <li>
            The block starts with <strong>All notes</strong>. In the open source menu, choose{' '}
            <strong>Folder</strong>, then <strong>Studio North</strong>.
          </li>
        </ol>
        <a href="/guides/embed-a-view-in-a-note/source.webp" className="block cursor-zoom-in">
          <img
            src="/guides/embed-a-view-in-a-note/source.webp"
            width="680"
            height="475"
            alt="The view's source menu is open to Folder, with Studio North visible in the submenu."
          />
        </a>
        <p>
          The header now reads <strong>Studio North</strong> and the rows come from that folder. The
          view lists the original notes without moving them or copying their contents into the
          brief.
        </p>
      </>
    )
  },
  {
    id: 'open-a-note-from-the-view',
    title: 'Open a note from the view',
    content: (
      <>
        <ol start={4}>
          <li>
            Click the <strong>East Quay Library</strong> row to open the case-study draft. It keeps
            the photo order and the instruction to hold the first photo until Lea confirms the
            release.
          </li>
          <li>
            Close <strong>Website Redesign Brief</strong> and reopen it. Look for{' '}
            <strong>Studio North</strong> above the rows: the source is saved with the brief.
          </li>
        </ol>
        <a href="/guides/embed-a-view-in-a-note/saved.webp" className="block cursor-zoom-in">
          <img
            src="/guides/embed-a-view-in-a-note/saved.webp"
            width="680"
            height="347"
            alt="The reopened brief shows the Studio North view with East Quay Library among its note rows."
          />
        </a>
        <p>
          The brief saves which folder to show, not a snapshot of its rows. When Maya renamed her
          contact-check note in <strong>Studio North</strong>, the row updated without her editing
          the brief.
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

export function EmbedViewInNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="embedViewInNote" />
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
            <h1>Embed a view in a note</h1>
            <p>
              Put a live list of notes inside a desktop note. Maya uses one in her redesign brief to
              keep Studio North’s project notes beside the decision to deliver the East Quay Library
              case study first.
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
