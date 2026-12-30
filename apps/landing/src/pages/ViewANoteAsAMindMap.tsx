import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/view-a-note-as-a-mind-map'

const sections = [
  {
    id: 'open-the-map',
    title: 'Open the mind map',
    content: (
      <>
        <p>
          Use MemryNote on desktop. In <strong>Settings</strong>, open <strong>Modules</strong>{' '}
          under <strong>Features</strong> and turn on <strong>Canvas</strong>. Add headings to give
          each section a branch.
        </p>
        <ol>
          <li>
            Open a note and scroll to the section you want. In{' '}
            <strong>Website Redesign Brief</strong>, Maya starts at{' '}
            <strong>What counts as an enquiry</strong>.
          </li>
          <li>
            Click <strong>Show mind map</strong>, the branching icon near the bookmark. The map
            replaces the note body. Choose <strong>Fit to view</strong> in the map toolbar to see
            the whole tree.
          </li>
        </ol>
        <a href={`${media}/open.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/open.webp`}
            width="1057"
            height="523"
            alt="Website Redesign Brief in note view, with the branching Show mind map icon next to the bookmark in the note header."
          />
        </a>
      </>
    )
  },
  {
    id: 'follow-a-branch',
    title: 'Read the branches and jump back',
    content: (
      <>
        <p>
          The title is the first box. Headings branch by level, with boxes for lists, tasks and
          checklists too. Paragraphs stay in the note, but their wiki links appear as separate
          boxes.
        </p>
        <a href={`${media}/branches.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/branches.webp`}
            width="1057"
            height="716"
            alt="The brief’s mind map nests Leave out of the estimate under What counts as an enquiry, alongside a dashed link to East Quay Library."
          />
        </a>
        <ol start={3}>
          <li>
            Select <strong>Leave out of the estimate</strong> under the enquiry heading to jump back
            to what Maya and Lea can leave out. Select the dashed <strong>East Quay Library</strong>{' '}
            box instead to open the linked case study.
          </li>
        </ol>
        <img
          src={`${media}/return.webp`}
          width="680"
          height="104"
          alt="Back in the note, Leave out of the estimate lists a press login, an interactive map, and translated biographies."
        />
        <p>
          To return without jumping, choose <strong>Hide mind map</strong> in the same spot. Opening
          the map doesn’t change the note. To navigate by keyboard, press <kbd>Tab</kbd> to enter
          the map, use <kbd>Up</kbd> and <kbd>Down</kbd> to move between boxes, and press{' '}
          <kbd>Enter</kbd> to open one.
        </p>
      </>
    )
  },
  {
    id: 'keep-a-copy',
    title: 'Copy the map or save an editable snapshot',
    content: (
      <ul>
        <li>
          <strong>Copy as image</strong> puts a PNG on the clipboard.{' '}
          <strong>Copy as vector</strong> copies SVG markup for tools that accept it. Neither
          creates a new document in your vault.
        </li>
        <li>
          <strong>Save as canvas</strong> creates a separate, editable snapshot under{' '}
          <strong>Canvases</strong>. Move boxes there without changing the brief. Later edits to the
          brief won’t update that snapshot.
        </li>
      </ul>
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
          <a href={`${DOCS_URL}/user-guide/canvas/overview`}>Work with canvases</a>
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

export function ViewANoteAsAMindMapPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="viewANoteAsAMindMap" />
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
          <h1>View a note as a mind map</h1>
          <p>See how a long note fits together, then jump straight to the section you need.</p>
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
