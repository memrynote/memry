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
    id: 'make-a-view',
    title: 'Make a separate view',
    content: (
      <>
        <p>
          Maya needs the itinerary, packing list, and Sam’s rainy-day route from her Lisbon folder.
          She wants to keep the food ideas and tram essay in the folder without paging past them
          every time she checks the trip plan.
        </p>
        <ol>
          <li>
            In the desktop app, hover over <strong>Lisbon</strong> under{' '}
            <strong>Collections</strong> and click <strong>Open folder view</strong>, the grid icon.
          </li>
          <li>
            Open the dropdown labeled with the current view’s name and choose{' '}
            <strong>New view</strong>. It starts with the current view’s settings, including any
            filters already in place.
          </li>
          <li>
            Click outside the editor, then open the dropdown again. If there’s only one entry, keep
            it as the starting view and choose <strong>New view</strong> again to make a separate
            copy, then close its editor. Maya’s unfiltered starting view is called{' '}
            <strong>All trip notes</strong>.
          </li>
          <li>
            In the dropdown, use the arrow beside the new view to open its editor. Type{' '}
            <strong>Trip essentials</strong> in the <strong>Name</strong> field, then click outside
            the menu. There’s no separate Save button.
          </li>
        </ol>
        <a
          href="/guides/filter-notes-and-save-a-view/new-view.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/filter-notes-and-save-a-view/new-view.webp"
            width="922"
            height="322"
            alt="Lisbon’s view dropdown lists All trip notes and Trip essentials above New view."
          />
        </a>
        <p>
          Start with <strong>New view</strong> if you want to keep an existing view unchanged.
          Adding a filter first changes whichever view is open; it doesn’t create a second view.
        </p>
      </>
    )
  },
  {
    id: 'apply-a-filter',
    title: 'Apply a filter to the view',
    content: (
      <>
        <ol start={5}>
          <li>
            With <strong>Trip essentials</strong> open, select <strong>Table</strong> if needed.
            Click the funnel icon labeled <strong>Filter</strong>. To follow this example, remove
            any inherited rules from this copy before choosing <strong>Add filter</strong>.
          </li>
          <li>
            Choose <strong>Tags</strong> as the property and <strong>contains</strong> as the
            operator. Type <strong>travel</strong> and pick it from the suggestions.
          </li>
        </ol>
        <p>
          The table narrows as soon as the rule is applied. <strong>Lisbon Itinerary</strong>,{' '}
          <strong>Lisbon Packing List</strong>, and <strong>Sintra in the rain</strong> stay
          visible. <strong>Lisbon Ideas</strong> and <strong>Lisbon by tram</strong> are still in
          the folder; they just don’t have the travel tag.
        </p>
        <a href="/guides/filter-notes-and-save-a-view/filter.webp" className="block cursor-zoom-in">
          <img
            src="/guides/filter-notes-and-save-a-view/filter.webp"
            width="922"
            height="322"
            alt="The Lisbon table shows three of five notes. The Filter panel shows Tags contains travel."
          />
        </a>
        <p>
          For a quick lookup, use the toolbar’s search instead. Search narrows the open tab; it
          isn’t part of the saved view. To change the saved rule, reopen <strong>Filter</strong> in
          that view.
        </p>
      </>
    )
  },
  {
    id: 'reopen-the-view',
    title: 'Switch back without rebuilding the filter',
    content: (
      <>
        <ol start={7}>
          <li>
            If you kept an unfiltered view, switch to it to see all the notes again. In Lisbon,{' '}
            <strong>All trip notes</strong> shows all five.
          </li>
          <li>
            Open the Lisbon folder again later and select <strong>Trip essentials</strong> from the
            dropdown. The table returns to three of five notes with the travel rule still in place.
          </li>
        </ol>
        <p>
          A saved view keeps the rule, not a snapshot of the results. A new note in Lisbon will
          appear in <strong>Trip essentials</strong> if you give it the travel tag. Folder views
          saved this way stay on this device.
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
          <Link to="/features/create-a-folder-view">
            Create a folder view and choose its columns
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/properties-tags`}>
            Add tags and properties to notes
          </a>
        </li>
        <li>
          <Link to="/features/group-notes-by-property">Group notes by property</Link>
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

export function FilterNotesAndSaveAViewPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="filterNotesAndSaveAView" />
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
            <h1>Filter notes and save a view</h1>
            <p>
              Show only the notes that match a rule, then return to that list from a named desktop
              folder view without filtering it again.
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
