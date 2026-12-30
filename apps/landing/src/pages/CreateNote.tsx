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
    id: 'create-a-note',
    title: 'Open a blank note',
    content: (
      <>
        <ol>
          <li>Open your vault in the desktop app.</li>
          <li>
            Click <strong>New note</strong> in the sidebar. A new tab opens with the cursor in the
            title.
          </li>
        </ol>
        <a href="/guides/create-a-note/sidebar.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-note/sidebar.webp"
            width="920"
            height="656"
            alt="The New note button above the Harbor folder, with the Oak Bakery receipt open beside the sidebar."
          />
        </a>
        <p>
          Prefer the keyboard? Press <kbd>⌘</kbd> + <kbd>N</kbd> on Mac or <kbd>Ctrl</kbd> +{' '}
          <kbd>N</kbd> on Windows and Linux.
        </p>
      </>
    )
  },
  {
    id: 'start-writing',
    title: 'Name your note and write',
    content: (
      <>
        <ol start={3}>
          <li>
            Type a title, such as <strong>Oak Bakery pickup</strong>, and press <kbd>Enter</kbd>.
          </li>
          <li>Click below the title and write your first line. MemryNote saves as you type.</li>
        </ol>
        <p>
          Jo writes the pickup time on each bag at Oak Bakery. In the new note, put the time before
          the order number so she can match the receipt to the bag.
        </p>
        <a href="/guides/create-a-note/body.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-note/body.webp"
            width="778"
            height="774"
            alt="Oak Bakery pickup puts the 10:30 collection time above order K47M and links to the original Receipt copy."
          />
        </a>
        <p>
          Skipped the title? Look for <strong>New note</strong> in the sidebar. If that name is
          taken, MemryNote adds a number. Click the title in the editor to rename it anytime.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-folder',
    title: 'Start in a specific folder',
    content: (
      <div className="guide-example">
        <p>
          To keep your note with the other <strong>Harbor</strong> drafts, right-click the Harbor
          folder in the sidebar and choose <strong>New Note</strong>. The folder opens so you can
          see the new note inside it.
        </p>
        <img
          src="/guides/create-a-note/folder.webp"
          width="414"
          height="218"
          alt="The Harbor folder menu with New Note above New Folder."
        />
      </div>
    )
  },
  {
    id: 'find-the-file',
    title: 'Find the Markdown file',
    content: (
      <div className="guide-example">
        <p>
          Open <strong>More actions (⋯)</strong> at the top right of the note. Choose{' '}
          <strong>Reveal in Finder</strong> on Mac, <strong>Show in Explorer</strong> on Windows or{' '}
          <strong>Show in file manager</strong> on Linux. For this example, look for{' '}
          <strong>Oak Bakery pickup.md</strong>.
        </p>
        <img
          src="/guides/create-a-note/reveal.webp"
          width="358"
          height="182"
          alt="The Mac menu shows Reveal in Finder and Reveal in navigation. Choose the first option to see the file on disk."
        />
      </div>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/cover-image`}>Add a cover image</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/custom-icons`}>Choose a note icon</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/templates#saving-a-note-as-a-template`}>
            Save a note as a template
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

export function CreateNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="createNote" />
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
            <h1>Create a note</h1>
            <p>
              Write your first note in MemryNote on desktop, then find the Markdown file on your
              computer.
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
