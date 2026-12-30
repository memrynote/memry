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
    id: 'find-the-same-date',
    title: 'Find the same date in another year',
    content: (
      <>
        <p>
          Open a vault in MemryNote on desktop with <strong>Journal</strong> enabled. For a preview
          to appear, the vault needs a non-empty journal entry for the same date in another year.
        </p>
        <p>
          Maya is checking the red half-page ad Lea chose for Studio North’s winter issue. Her
          December 16, 2026 entry says the printer’s dimensions include the gutter but not the
          bleed. She wants to see how she checked the bleed on paper last time.
        </p>
        <ol>
          <li>
            Open <strong>Journal</strong> and go to the date you want to revisit. To move within the
            open month, click its name in the breadcrumb, then click the day in the grid. Maya uses{' '}
            <strong>December</strong>, then <strong>16</strong>, in 2026.
          </li>
          <li>
            Scroll below the entry to <strong>On this day</strong>. If full entries are already
            showing, click <strong>Previews</strong>. Each row shows the year, weekday, and opening
            lines. Maya’s <strong>2024</strong> row mentions checking the bleed on a paper proof.
          </li>
        </ol>
        <a
          href="/guides/revisit-entries-from-previous-years/previews.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/revisit-entries-from-previous-years/previews.webp"
            width="690"
            height="160"
            alt="On this day shows one other year: Monday in 2024, with a short preview about checking the bleed on a paper proof."
          />
        </a>
        <ol start={3}>
          <li>
            Click that row. <strong>December 16, 2024</strong> opens as its own journal day, where
            Maya can read the full note about checking the red edge at actual size.
          </li>
        </ol>
        <a
          href="/guides/revisit-entries-from-previous-years/original.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/revisit-entries-from-previous-years/original.webp"
            width="690"
            height="345"
            alt="The original Monday, December 16, 2024 entry gives Maya the proofing steps: print at actual size, trim the proof, and check the ink at the cut edge."
          />
        </a>
        <p>
          The year button in the breadcrumb is another way to jump. From December 16, 2026, click
          the left arrow labeled <strong>2024</strong>. It skips 2025 because there’s no entry for
          that date.
        </p>
      </>
    )
  },
  {
    id: 'read-all-years',
    title: 'Read the entries without leaving the day',
    content: (
      <>
        <ol>
          <li>
            Back on December 16, 2026, click <strong>All years</strong> in{' '}
            <strong>On this day</strong>. The other years’ entries appear below the open day. For a
            long entry, click <strong>Show full entry</strong> to read the rest.
          </li>
          <li>
            Click <strong>Previews</strong> to return to the short rows. MemryNote remembers the
            layout you choose.
          </li>
        </ol>
        <p>
          The entries shown under <strong>All years</strong> are read-only. To edit one, click its
          year to open the original day.
        </p>
        <a
          href="/guides/revisit-entries-from-previous-years/all-years.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/revisit-entries-from-previous-years/all-years.webp"
            width="690"
            height="250"
            alt="All years displays the 2024 proofing entry in full under the open day, with the Previews button available to switch back."
          />
        </a>
      </>
    )
  },
  {
    id: 'when-entries-appear',
    title: 'When On this day appears',
    content: (
      <>
        <p>
          Years with no entry or an empty entry are left out. If there are no matches, the section
          doesn’t appear. If you know there’s a match, check <strong>Settings</strong> →{' '}
          <strong>Journal</strong> → <strong>Past years</strong> for{' '}
          <strong>Show On this day</strong>.
        </p>
        <p>
          February 29 matches February 28 in years without a leap day. These steps describe the
          desktop app.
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
          <a href={`${DOCS_URL}/user-guide/journal/calendar-navigation`}>
            Navigate the journal calendar
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/journal/daily-entries`}>Write a daily journal entry</a>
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

export function RevisitEntriesFromPreviousYearsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="revisitEntriesFromPreviousYears" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/journal">Journal</Link>
          </nav>
          <h1>Revisit entries from previous years</h1>
          <p>
            Use <strong>On this day</strong> in MemryNote on desktop to read what you wrote on the
            same date in other years or open the original entry.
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
