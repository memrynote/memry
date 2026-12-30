import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/explore-your-notes-in-graph-view'

const sections = [
  {
    id: 'vault-graph',
    title: 'Explore the vault graph',
    content: (
      <>
        <p>
          Start in the MemryNote desktop app with a vault that has a few notes linked with{' '}
          <code>[[wiki links]]</code>. For example, Maya's <strong>Lisbon Itinerary</strong> links
          to <strong>Sintra in the rain</strong>, the route she and Sam can take if clouds hide the
          ridge.
        </p>
        <ol>
          <li>
            Choose <strong>Graph</strong> in the sidebar. A dot, or node, can represent a note. A
            line between two notes can come from a wiki link or a relation property. Notes can share
            a folder without having a line between them.
          </li>
          <li>
            Open <strong>Graph settings</strong> with the gear icon. Under <strong>Display</strong>,
            turn on <strong>Show labels</strong> to read note names without hovering over each dot.
            Hover over <strong>Lisbon Itinerary</strong> to highlight its neighbors.
          </li>
          <li>
            Right-click the itinerary node and choose <strong>Focus on this node</strong>. The vault
            graph narrows to its neighborhood without changing any links. Click{' '}
            <strong>Sintra in the rain</strong> in the graph to open the route note.
          </li>
        </ol>
        <a href={`${media}/vault-graph.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/vault-graph.webp`}
            width="1242"
            height="690"
            alt="The Graph tab is focused on Lisbon Itinerary. A visible line connects it to Sintra in the rain."
          />
        </a>
        <p>
          The route note gives the wet-weather decision: head into town and skip the high paths.
          Return to the <strong>Graph</strong> tab and use <strong>Clear focused node</strong> in
          Graph settings to remove that focus.
        </p>
        <a href={`${media}/sintra-route.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/sintra-route.webp`}
            width="800"
            height="670"
            alt="Sintra in the rain opens from the graph and recommends walking into town and skipping the high paths if the trees are dripping."
          />
        </a>
        <p>
          If the graph is crowded, use <strong>Filters</strong> in Graph settings to hide types you
          do not need, such as tags or tasks. Turn <strong>Orphans</strong> back on when you want to
          look for unconnected notes. If the graph cannot start on your device, your notes and their
          wiki links still work.
        </p>
      </>
    )
  },
  {
    id: 'local-graph',
    title: 'Keep a local graph under a note',
    content: (
      <>
        <p>
          Use the local graph when you want to see connections while you read. It opens below the
          note instead of taking over a tab, and you cannot edit links from the panel.
        </p>
        <ol>
          <li>
            Open <strong>Lisbon Itinerary</strong>. Choose <strong>More actions</strong> (⋯), then{' '}
            <strong>Show local graph</strong>. Scroll below the note body to see the itinerary and
            its linked neighbors.
          </li>
          <li>
            To return to the vault graph, choose <strong>Open full graph</strong> in the panel. The{' '}
            <strong>Graph</strong> tab opens. Your local graph was centered on the itinerary; the
            vault graph can show other groups and keeps the filters you set there.
          </li>
        </ol>
        <a href={`${media}/local-graph.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/local-graph.webp`}
            width="668"
            height="274"
            alt="The local graph centers on Lisbon Itinerary and labels nearby notes including Lisbon by tram and Sintra in the rain."
          />
        </a>
      </>
    )
  },
  {
    id: 'mind-map',
    title: 'Read one note as a mind map',
    content: (
      <>
        <p>
          Use a mind map to find a section inside one note. Its branches come from that note's
          headings and lists, not from neighboring notes across your vault.
        </p>
        <ol>
          <li>
            Open <strong>Lisbon Itinerary</strong> and choose <strong>Show mind map</strong> next to
            the bookmark. If the button is missing, enable <strong>Canvas</strong> in{' '}
            <strong>Settings → Features → Modules</strong>. Choose <strong>Fit to view</strong> to
            see the whole tree.
          </li>
          <li>
            Choose the <strong>Day two · train from Rossio</strong> heading box to jump to that
            section in the itinerary. The dashed <strong>Sintra in the rain</strong> box is a wiki
            link: choose it instead to open the route note.
          </li>
        </ol>
        <a href={`${media}/itinerary-mind-map.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/itinerary-mind-map.webp`}
            width="830"
            height="325"
            alt="Lisbon Itinerary is the root of the mind map. Its Day two heading has a dashed branch for Sintra in the rain."
          />
        </a>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes with a wiki link</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/properties-tags#relation-properties`}>
            Connect notes with a relation property
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/mind-map`}>View a note as a mind map</a>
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
    // Lenis adds the section's scroll margin to the landing offset and rounds to a pixel.
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function ExploreYourNotesInGraphViewPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="exploreYourNotesInGraphView" />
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
          <h1>Explore your notes in graph view</h1>
          <p>Find a group of linked notes in your vault and open the one you need.</p>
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
