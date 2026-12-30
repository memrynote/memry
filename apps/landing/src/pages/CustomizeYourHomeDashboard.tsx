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
    id: 'add-a-widget',
    title: 'Add a widget to Home',
    content: (
      <>
        <p>
          Maya is preparing a half-page proof for Studio North. She wants the photo notes in{' '}
          <strong>East Quay Library</strong> and the print instructions in{' '}
          <strong>Winter issue</strong> in one place, even when neither note is in her recent edits.
        </p>
        <ol>
          <li>
            Open your vault in the desktop app and select <strong>Home</strong> in the sidebar.
          </li>
          <li>
            Click <strong>Add widget</strong> (+) at the top right of the board. Choose{' '}
            <strong>Folder</strong>.
          </li>
          <li>
            In the new widget, click <strong>Pick a folder</strong> and choose the folder you want
            to keep in view. Maya chooses <strong>Studio North</strong>.
          </li>
        </ol>
        <a
          href="/guides/customize-your-home-dashboard/add-widget.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/customize-your-home-dashboard/add-widget.webp"
            width="892"
            height="436"
            alt="The Add widget menu on Home shows Folder between Inbox and Calendar."
          />
        </a>
      </>
    )
  },
  {
    id: 'move-and-resize',
    title: 'Move and resize the widget',
    content: (
      <>
        <ol>
          <li>
            Drag the widget by an open part of its header to move it. Maya brings{' '}
            <strong>Folder</strong> above <strong>Recently edited</strong>.
          </li>
          <li>
            Drag the bottom-right grip down to show more rows, or out to make room for more columns.
            Maya makes the widget tall enough to see <strong>Winter issue</strong> without scrolling
            inside it.
          </li>
        </ol>
        <p>
          Home saves the layout automatically. When Maya returns to Home, Studio North is still at
          the top, and clicking <strong>East Quay Library</strong> opens the original note.
        </p>
        <a
          href="/guides/customize-your-home-dashboard/studio-north-widget.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/customize-your-home-dashboard/studio-north-widget.webp"
            width="808"
            height="430"
            alt="The resized Studio North Folder widget shows seven notes, including East Quay Library and Winter issue."
          />
        </a>
      </>
    )
  },
  {
    id: 'remove-a-widget',
    title: 'Remove a widget without deleting notes',
    content: (
      <>
        <p>
          Open <strong>Widget options</strong> (⋯) in a widget’s header and choose{' '}
          <strong>Remove</strong>. Maya removes <strong>Recently edited</strong> now that her
          project references are in view.
        </p>
        <p>
          This removes the card from this Home board, not the notes it showed. Moving or resizing
          the Folder widget doesn’t move the Studio North folder or change any of its notes.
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
          <Link to="/features/create-a-folder-view">Create a folder view</Link>
        </li>
        <li>
          <Link to="/features/organize-notes-in-nested-folders">
            Organize notes in nested folders
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/home-dashboard`}>Home boards and widget reference</a>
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

export function CustomizeYourHomeDashboardPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="customizeYourHomeDashboard" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
            </nav>
            <h1>Customize your home dashboard</h1>
            <p>
              Put a folder you use often on Home, give it enough room to read, and remove cards you
              don’t need without changing the notes in your vault.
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
