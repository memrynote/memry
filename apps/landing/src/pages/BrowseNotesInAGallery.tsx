import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const description =
  'Browse a folder as cards in MemryNote on desktop. Find a note by its cover, title, or tags, then open it from the grid.'

const sections = [
  {
    id: 'open-gallery',
    title: 'Open a folder in Gallery',
    content: (
      <>
        <ol>
          <li>Open a vault with notes in a folder in the desktop app.</li>
          <li>
            In <strong>Collections</strong>, hover over the folder and click{' '}
            <strong>Open folder view</strong>, the grid button at the end of the row.
          </li>
          <li>
            In the folder tab toolbar, select <strong>Gallery</strong>. The notes appear as cards
            instead of rows.
          </li>
        </ol>
        <p>
          The sidebar button opens the folder tab. <strong>Gallery</strong> changes its layout.
        </p>
        <a href="/guides/browse-notes-in-a-gallery/gallery.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/browse-notes-in-a-gallery/gallery-mobile.webp"
              width={590}
              height={420}
            />
            <img
              src="/guides/browse-notes-in-a-gallery/gallery.webp"
              width={1012}
              height={520}
              alt="Lisbon by tram shows the 28E cover in Gallery, beside travel notes with icons."
            />
          </picture>
        </a>
      </>
    )
  },
  {
    id: 'recognize-and-open-a-note',
    title: 'Recognize a card and open the note',
    content: (
      <>
        <p>
          In <strong>Lisbon</strong>, Maya looks for the 28E illustration to tell her tram draft
          apart from the itinerary and packing list.
        </p>
        <ol start={4}>
          <li>
            Look for a cover or an icon on a colored background. Below it, check the title, any
            tags, the folder, and when the note was last modified.
          </li>
          <li>
            Open the <strong>Lisbon by tram</strong> card. Follow the draft’s{' '}
            <strong>Lisbon Itinerary</strong> link to check the ride against the day-one plan.
          </li>
        </ol>
        <p>The short card banner shows the middle of a tall cover image, not the whole picture.</p>
      </>
    )
  },
  {
    id: 'narrow-and-sort-cards',
    title: 'Narrow or sort the cards',
    content: (
      <>
        <p>
          Click the toolbar magnifier and type <kbd>tram</kbd>. Gallery searches titles and tags,
          not note text. Click <strong>Clear search</strong> (×) to restore the other cards.
        </p>
        <a
          href="/guides/browse-notes-in-a-gallery/gallery-search.webp"
          className="block max-w-[460px] cursor-zoom-in"
        >
          <img
            src="/guides/browse-notes-in-a-gallery/gallery-search.webp"
            width={460}
            height={266}
            alt="Searching for tram in the Lisbon folder leaves only the Lisbon by tram card visible."
            loading="lazy"
          />
        </a>
        <p>
          Open <strong>Sort</strong> and choose <strong>Title</strong> to browse alphabetically. Use{' '}
          <strong>Sort direction</strong> to reverse the order. To narrow the view by a rule, such
          as a tag or a property value, use <strong>Filter</strong> instead of search.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-folder-layout',
    title: 'When to switch layouts',
    content: (
      <ul>
        <li>
          <strong>Gallery:</strong> Recognize notes by covers and icons.
        </li>
        <li>
          <strong>List:</strong> Scan compact rows without cover banners.
        </li>
        <li>
          <strong>Table:</strong> Compare and edit properties in columns, or group notes by a
          property.
        </li>
        <li>
          <strong>Chart:</strong> Plot a property from the notes in the view.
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
          <Link to="/features/add-a-cover-image">Add a cover image</Link>
        </li>
        <li>
          <Link to="/features/use-a-custom-icon">Use a custom icon</Link>
        </li>
        <li>
          <Link to="/features/create-a-folder-view">Create a folder view</Link>
        </li>
        <li>
          <Link to="/features/filter-notes-and-save-a-view">Filter notes and save a view</Link>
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

export function BrowseNotesInAGalleryPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="browseNotesInAGallery" />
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
            <h1>Browse notes in a gallery</h1>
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
