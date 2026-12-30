import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/narrow-search-results-with-filters'

const sections = [
  { id: 'choose-a-filter', title: 'Choose a filter' },
  { id: 'combine-filters', title: 'Combine filters' },
  { id: 'clear-filters', title: 'Recover from no results' },
  { id: 'related-guides', title: 'Related guides' }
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

function SearchStill({ file, alt }: { file: string; alt: string }) {
  const src = `${media}/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width="820" height="552" alt={alt} />
    </a>
  )
}

export function NarrowSearchResultsWithFiltersPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="narrowSearchResultsWithFilters" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Narrow search results with filters</h1>
          <p>Keep the words you remember and limit where MemryNote looks in your open vault.</p>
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
          <section id="choose-a-filter">
            <h2>Choose a filter</h2>
            <p>
              Maya needs to confirm what the Oak Bakery receipt tells Jo about pickup. Searching{' '}
              <strong>Harbor</strong> brings up notes and journal entries, but she only needs the
              notes.
            </p>
            <ol>
              <li>
                Open a vault in the desktop app. Click <strong>Search or jump to…</strong> in the
                sidebar, or press <kbd>⌘</kbd> + <kbd>K</kbd> on Mac. Type <strong>Harbor</strong>.
              </li>
              <li>
                Click <strong>Filter</strong> at the bottom of search and choose{' '}
                <strong>Notes</strong> under <strong>Type</strong>. Click <strong>Back</strong> to
                return to the results. The Notes chip stays beside the query; the Journal group
                disappears.
              </li>
            </ol>
            <SearchStill
              file="filter-menu"
              alt="The Filter menu lists Notes, Journal, Tasks, and Inbox under Type; Today, This week, and This month under Modified; and Choose a tag under Tag."
            />
            <p>
              From an empty search field, you can also type <kbd>/</kbd> to open the filter menu.
            </p>
          </section>
          <section id="combine-filters">
            <h2>Combine filters</h2>
            <ol start={3}>
              <li>
                Leave <strong>Notes</strong> on. Open <strong>Filter</strong>, choose{' '}
                <strong>Today</strong> under <strong>Modified</strong>, and click{' '}
                <strong>Back</strong>. This looks for notes edited today, not notes with today’s
                date in the title. Other available ranges are <strong>This week</strong> and{' '}
                <strong>This month</strong>.
              </li>
              <li>
                Replace <strong>Harbor</strong> with <strong>Oak Bakery</strong>. In Maya’s vault,
                the <strong>Receipt copy</strong> result highlights those words from the body. If
                you know the title, type <strong>Receipt copy</strong> instead. The same note
                appears with both filters still applied.
              </li>
            </ol>
            <SearchStill
              file="body-with-date"
              alt="Oak Bakery with Notes and Today applied finds three notes. Receipt copy is selected, with Oak Bakery highlighted in its body snippet and Matches preview."
            />
            <p>
              Use a date range that fits when you edited your note. To add a tag instead, open{' '}
              <strong>Filter</strong>, select <strong>Choose a tag…</strong>, and pick a tag from
              the list. Click the × on any chip to remove just that filter.
            </p>
          </section>
          <section id="clear-filters">
            <h2>Recover from no results</h2>
            <p>
              In this vault, <strong>Harbor</strong> with <strong>Notes</strong> alone found six
              results. Adding <strong>payments</strong> left none. If a search comes back empty, try
              removing a chip before changing your words.
            </p>
            <SearchStill
              file="no-match"
              alt="Harbor with the Notes and payments chips has no matches. Search everywhere and Clear filters are offered below the message."
            />
            <p>
              <strong>Search everywhere</strong> removed <strong>Notes</strong> but kept{' '}
              <strong>payments</strong>. To remove every chip at once, choose{' '}
              <strong>Clear filters</strong>. In this example it brought the unfiltered results back
              without changing <strong>Harbor</strong>.
            </p>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <Link to="/features/search-the-full-text-of-your-vault">
                  Search the full text of your vault
                </Link>
              </li>
              <li>
                <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/search#on-iphone`}>Search on iPhone</a>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
