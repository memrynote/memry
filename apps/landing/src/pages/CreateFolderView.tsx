import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-the-folder',
    title: 'Open the folder in a tab',
    content: (
      <>
        <ol>
          <li>
            In the desktop app, find a folder with notes under <strong>Collections</strong>.
          </li>
          <li>
            Hover over the folder and click the grid icon labeled <strong>Open folder view</strong>.
            With a keyboard, tab to the button and press <kbd>Enter</kbd>.
          </li>
        </ol>
        <p>
          The folder opens in its own tab. In the <strong>Table</strong> layout, each note has a
          row. Maya opens <strong>Lisbon</strong> to compare her 28E tram route with the train route
          to Sintra without opening each note first.
        </p>
        <a href="/guides/create-a-folder-view/open.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-folder-view/open.webp"
            width="250"
            height="263"
            alt="The Lisbon folder row in Collections shows the Open folder view grid button."
          />
        </a>
      </>
    )
  },
  {
    id: 'create-a-saved-view',
    title: 'Create a saved view',
    content: (
      <>
        <ol start={3}>
          <li>
            Open the dropdown with the current view name, such as <strong>Default</strong>. Choose{' '}
            <strong>New view</strong>.
          </li>
          <li>
            In the <strong>Name</strong> field, type <strong>Trip routes</strong>. Press{' '}
            <kbd>Enter</kbd>, then click outside the menu.
          </li>
        </ol>
        <p>
          The new view starts with the current view’s settings. From here, change the columns in{' '}
          <strong>Trip routes</strong>. There’s no separate Save button.
        </p>
        <a href="/guides/create-a-folder-view/new-view.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-folder-view/new-view.webp"
            width="388"
            height="215"
            alt="The folder view name field contains Trip routes."
          />
        </a>
      </>
    )
  },
  {
    id: 'choose-your-columns',
    title: 'Choose your columns',
    content: (
      <>
        <ol start={5}>
          <li>
            In <strong>Trip routes</strong>, switch to <strong>Table</strong> if you’re in another
            layout. Click the sliders button labeled <strong>Properties</strong>.
          </li>
          <li>
            Search for <strong>Route</strong> in the column picker and turn it on. To make more
            room, turn off columns you don’t need in this view, such as <strong>Created</strong> or{' '}
            <strong>Modified</strong>.
          </li>
        </ol>
        <p>
          The <strong>Route</strong> column reads <strong>28E · Graça to Sé</strong> for{' '}
          <strong>Lisbon by tram</strong> and <strong>Rossio to Sintra</strong> for{' '}
          <strong>Sintra in the rain</strong>. Notes without a Route value stay in the table.
          Showing or hiding a column doesn’t change the notes.
        </p>
        <a href="/guides/create-a-folder-view/properties.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-folder-view/properties.webp"
            width="376"
            height="307"
            alt="The Properties picker shows Route checked, with values on two notes."
          />
        </a>
        <p>
          If you don’t see the property you want, add it to a note in the folder first. The column
          picker lets you show properties already on your notes.
        </p>
      </>
    )
  },
  {
    id: 'return-to-your-view',
    title: 'Return to your saved view',
    content: (
      <>
        <ol start={7}>
          <li>
            Click <strong>Sintra in the rain</strong> to open the original note and read the plan
            for wet weather.
          </li>
          <li>
            Use <strong>Open folder view</strong> on <strong>Lisbon</strong> again. If another view
            is active, select <strong>Trip routes</strong> from the view dropdown. The{' '}
            <strong>Route</strong> column is still there.
          </li>
        </ol>
        <a href="/guides/create-a-folder-view/trip-routes.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-folder-view/trip-routes.webp"
            width="1241"
            height="285"
            alt="The reopened Trip routes table shows 28E · Graça to Sé for Lisbon by tram and Rossio to Sintra for Sintra in the rain."
          />
        </a>
        <p>
          A saved folder view changes how you see the folder in its own tab. It doesn’t insert
          anything into a note. To put a live list alongside text in a note, follow{' '}
          <Link to="/features/embed-a-view-in-a-note">Embed a view in a note</Link> instead.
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
          <Link to="/features/add-properties-to-a-note">Add properties to a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/folder-view`}>Sort, filter, or group a folder view</a>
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
  const readingLine = window.innerHeight * 0.25
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function CreateFolderViewPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="createFolderView" />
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
            <h1>Create a folder view</h1>
            <p>
              Open a folder in its own desktop tab, then save a table with the note properties you
              want to compare.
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
