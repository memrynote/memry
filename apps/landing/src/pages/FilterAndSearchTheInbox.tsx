import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/filter-and-search-the-inbox'

const sections = [
  {
    id: 'filter-by-type',
    title: 'Filter active captures by type',
    content: (
      <>
        <ol>
          <li>
            With your vault open in the desktop app, click <strong>Inbox</strong> in the sidebar.
            Select the <strong>Inbox</strong> tab.
          </li>
          <li>
            If the clock toggle is on, click <strong>Hide snoozed items</strong> to return to the
            regular list.
          </li>
          <li>
            Open the type filter in the toolbar. Its tooltip reads <strong>Filter by type</strong>{' '}
            if no types are selected. If any types are already checked, click{' '}
            <strong>Clear all</strong>.
          </li>
          <li>
            Select <strong>PDFs</strong> and <strong>Video</strong>.
          </li>
        </ol>
        <p>
          The list shows PDFs <em>or</em> videos. Maya can see the Winter Issue printer’s proof and
          the masthead color study together without sorting through notes or links.
        </p>
        <a href={`${mediaRoot}/type-filter.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/type-filter.webp`}
            width="908"
            height="354"
            alt="In Inbox, PDFs and Video are checked. The list shows the Winter Issue printer’s proof and the masthead color study."
          />
        </a>
        <p>
          To remove a checked type, select it again. If the type is disabled, click{' '}
          <strong>Clear all</strong> and select the types you still want.
        </p>
      </>
    )
  },
  {
    id: 'search-archived-items',
    title: 'Search archived captures by text',
    content: (
      <>
        <ol>
          <li>
            Switch to <strong>Archived</strong>.
          </li>
          <li>
            Click the magnifying glass labeled <strong>Search archived items</strong>.
          </li>
          <li>
            Type <strong>gutter</strong> and open the matching capture. For Maya, that’s{' '}
            <strong>Winter Issue: first proof notes</strong>.
          </li>
        </ol>
        <p>
          The title doesn’t have to contain your search text. Maya remembers where the photo credit
          went, not what she called the capture. The archived note comes up because its text
          mentions the gutter.
        </p>
        <a href={`${mediaRoot}/archived-search.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/archived-search.webp`}
            width="908"
            height="187"
            alt="Searching Archived for gutter finds Winter Issue: first proof notes, with the instruction to move the credit away from the gutter."
          />
        </a>
        <p>
          Click <strong>Clear search</strong> (×) to see all archived items again.
        </p>
      </>
    )
  },
  {
    id: 'which-control-to-use',
    title: 'If an item is missing',
    content: (
      <p>
        The type filter changes which formats you see in <strong>Inbox</strong>. The clock toggle
        switches to snoozed items and reminders. Text search in <strong>Archived</strong> looks only
        at archived captures. The quick capture field in <strong>Inbox</strong> adds items; it
        doesn’t search them.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/capture-an-idea-in-the-inbox">Capture an idea in the inbox</Link>
        </li>
        <li>
          <Link to="/features/process-an-inbox-item">Process an inbox item</Link>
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
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function FilterAndSearchTheInboxPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="filterAndSearchTheInbox" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/inbox">Inbox</Link>
          </nav>
          <h1>Filter and search the inbox</h1>
          <p>
            Show only the types of captures you want or find an archived capture by text in the
            desktop app.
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
  )
}
