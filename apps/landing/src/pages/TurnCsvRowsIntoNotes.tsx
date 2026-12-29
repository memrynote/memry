import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { CsvImportIllustration } from '@/v2/pages/guides/CsvImportIllustration'

const sections = [
  {
    id: 'check-the-csv-preview',
    title: 'Check the CSV preview',
    content: (
      <>
        <p>
          Open your destination vault in MemryNote desktop and save your spreadsheet as a local{' '}
          <code>.csv</code> file with column headers in the first row.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Import</strong> and click <strong>Import</strong> next to{' '}
            <strong>CSV</strong>.
          </li>
          <li>
            In <strong>Import from CSV</strong>, click <strong>Choose file…</strong> and select your
            file. Check the sample titles and counts. Expand <strong>Warnings</strong> to see the
            detected columns, the title column, and any empty-title skips.
          </li>
          <li>
            Click <strong>Import</strong> to confirm. Review <strong>Import complete</strong>, then
            click <strong>Done</strong>.
          </li>
        </ol>
        <CsvImportIllustration frame="preview" />
        <p>
          MemryNote looks for <code>Title</code>, then <code>Name</code>, then <code>Subject</code>,
          ignoring capitalization. If none is present, it uses the first column. If a row is blank
          in the chosen title column, MemryNote skips the row rather than trying another column. To
          include those rows, fill in their titles in your CSV and select the file again before
          confirming.
        </p>
      </>
    )
  },
  {
    id: 'find-the-new-notes',
    title: 'Find the new notes and properties',
    content: (
      <>
        <ol start={4}>
          <li>
            In <strong>Collections</strong>, open the <strong>CSV</strong> folder. In the Studio
            North example, open <strong>Cream uncoated</strong> to check the vendor and proof
            decision beneath the title.
          </li>
        </ol>
        <CsvImportIllustration frame="note" />
        <p>
          Non-empty cells in the other columns become text properties. Spaces in a header become
          underscores: <code>Swatch note</code> becomes <code>Swatch_note</code>. A{' '}
          <code>Tags</code> column also becomes a text property, not native note tags. The note body
          starts empty.
        </p>
        <p>
          This importer does not offer manual column mapping, a body template, or a destination
          picker.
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
          <Link to="/features/add-properties-to-a-note">Add properties to a note</Link>
        </li>
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
      </ul>
    )
  }
]

function subscribeToViewport(update: () => void) {
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update, { passive: true })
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function TurnCsvRowsIntoNotesPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  useEffect(() => {
    const section = sections.find(({ id }) => window.location.hash === `#${id}`)
    const target = section && document.getElementById(section.id)
    if (target) scrollToLandingTarget(target, { immediate: true })
  }, [])

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="turnCsvRowsIntoNotes" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Turn CSV rows into notes</h1>
          <p>
            Bring a spreadsheet into your desktop vault. Each row with a title becomes a note, and
            the other columns become note properties.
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
