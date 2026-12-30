import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-the-folder',
    title: 'Open the folder view',
    content: (
      <>
        <p>
          Before Studio North’s website review, Maya checks the stages of recently edited notes. The
          library case study is still waiting for Lea’s photo approval.
        </p>
        <ol>
          <li>
            In the desktop sidebar, find the folder under <strong>Collections</strong>. Hover over
            its name and click <strong>Open folder view</strong>. If the folder shares a row with a
            note, right-click the row and choose <strong>Open Folder View</strong>.
          </li>
          <li>
            The chart uses the current view’s filters. For this example, give the review notes a{' '}
            <strong>Review stage</strong> Select property with <strong>Draft</strong> and{' '}
            <strong>In review</strong> options.
          </li>
        </ol>
        <a
          href="/guides/visualize-a-folder-as-a-chart/folder-stage.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/visualize-a-folder-as-a-chart/folder-stage.webp"
            width="1550"
            height="610"
            alt="In the Studio North folder table, East Quay Library and Homepage Ideas are Draft, and Website Redesign Brief is In review."
          />
          <span className="mt-2 block text-sm underline">Open full-size table screenshot</span>
        </a>
      </>
    )
  },
  {
    id: 'choose-what-to-plot',
    title: 'Choose what to plot',
    content: (
      <ol start={3}>
        <li>
          In the folder toolbar, select <strong>Chart</strong>, the last layout button. In the chart
          settings, select <strong>Review stage</strong>.
        </li>
        <li>
          Choose <strong>Bar</strong> to see how many days each stage appears on.
        </li>
        <li>
          Set <strong>Date from</strong> to <strong>Modified</strong> and <strong>Range</strong> to{' '}
          <strong>Last 30 days</strong> to look at recently edited notes. Choose{' '}
          <strong>Created</strong> to plot each note by its creation date instead. A recent edit can
          bring an older note into the range when you use <strong>Modified</strong>.
        </li>
      </ol>
    )
  },
  {
    id: 'read-the-result',
    title: 'Read the bars and check missing notes',
    content: (
      <>
        <p>
          Both bars show <strong>1</strong>. Homepage Ideas and East Quay Library are both Draft and
          were edited on the same day, so they count as one day for Draft. Website Redesign Brief
          counts as one day for In review. The bars show current values, not a history of stage
          changes.
        </p>
        <a
          href="/guides/visualize-a-folder-as-a-chart/stage-bars.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/visualize-a-folder-as-a-chart/stage-bars.webp"
            width="1242"
            height="316"
            alt="The Studio North chart for the last 30 days shows one day for Draft and one day for In review."
          />
          <span className="mt-2 block text-sm underline">Open full-size chart screenshot</span>
        </a>
        <p>
          Missing a note? Check the filters, property value, and date range. If{' '}
          <strong>Date from</strong> uses a date property, notes without that date are excluded.
        </p>
      </>
    )
  },
  {
    id: 'return-to-your-notes',
    title: 'Return to the table',
    content: (
      <>
        <p>
          Click <strong>Table</strong> to see the rows again. Chart settings belong to this tab, not
          to the folder’s saved views. Switching to Chart does not add anything to a note.
        </p>
        <p>
          Want a chart inside a note instead? Insert a <strong>Chart</strong> block in the editor.
          Its default source is Journal, so it uses each entry’s journal date.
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
          <Link to="/features/filter-notes-and-save-a-view">Filter a folder view</Link>
        </li>
        <li>
          <Link to="/features/add-properties-to-a-note">Add properties to notes</Link>
        </li>
        <li>
          <Link to="/features/chart-a-property-over-time">Insert a chart inside a note</Link>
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

export function VisualizeAFolderAsAChartPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="visualizeAFolderAsAChart" />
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
          <h1>Visualize a folder as a chart</h1>
          <p>Plot a property across a folder’s notes in the MemryNote desktop app.</p>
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
