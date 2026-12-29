import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-today',
    title: 'Open today’s Journal',
    content: (
      <>
        <ol>
          <li>
            Open your vault in MemryNote on desktop with <strong>Journal</strong> enabled.
          </li>
          <li>
            Click <strong>Journal</strong> in the sidebar. A new Journal tab opens on your local
            date. If the tab is already open, the sidebar brings you back to the day or calendar
            view you left it on.
          </li>
          <li>
            Check the date at the top. Look for the <strong>Today</strong> badge beside it.
          </li>
        </ol>
        <p>
          To jump straight to today from another day, month or year, use the default Journal
          shortcut: <kbd>⌘</kbd> + <kbd>⌥</kbd> + <kbd>T</kbd> on Mac, <kbd>Ctrl</kbd> +{' '}
          <kbd>Alt</kbd> + <kbd>T</kbd> on Windows, or <kbd>Ctrl</kbd> + <kbd>Alt</kbd> +{' '}
          <kbd>J</kbd> on Linux.
        </p>
      </>
    )
  },
  {
    id: 'write-the-entry',
    title: 'Write under the date',
    content: (
      <>
        <p>
          At Tide Books, Eli is checking whether a bookmark can guide a first-time visitor from the
          till to poetry. The shelf names change, but the brass aisle numbers stay. Maya records
          what to keep on the next proof rather than rewriting the project brief.
        </p>
        <ol start={4}>
          <li>
            Click in the writing area below the date and type a line. The date is already the
            heading. If a Journal template applies to a new entry, write alongside the text it
            supplies.
          </li>
          <li>
            To keep the source nearby, add a wiki link. Maya types <code>[[Bookshop brief]]</code>{' '}
            to link the existing note.
          </li>
        </ol>
        <blockquote>
          <p>
            Tide Books proof: keep the brass aisle numbers and the till at the bottom of the map.
            Next: print at 2 × 6 inches and have a first-time visitor follow it to poetry. Route and
            print specs: <strong>Bookshop brief</strong>.
          </p>
        </blockquote>
        <p>MemryNote saves as you write. There’s no separate Save button or New note step.</p>
      </>
    )
  },
  {
    id: 'return-to-the-entry',
    title: 'Leave the day and return',
    content: (
      <>
        <ol start={6}>
          <li>
            Use the <strong>Previous day</strong> arrow beside the date to open a different day. Its
            editor is separate from today’s.
          </li>
          <li>
            Use the <strong>Next day</strong> arrow or the Journal shortcut to return. The proof is
            still under today’s date. Below the entry, open <strong>Bookshop brief</strong> under
            outgoing links to check the print size and the route to poetry.
          </li>
        </ol>
        <a
          href="/guides/write-a-daily-journal-entry/reopened-entry.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/write-a-daily-journal-entry/reopened-entry.webp"
            width="1144"
            height="286"
            alt="Journal is on Tuesday, December 29, marked Today. The saved Tide Books proof lists the 2 × 6 inch print size and links to Bookshop brief."
          />
        </a>
        <p>
          To write on an older date, click the month in the date breadcrumb and pick a day before
          typing. Journal keeps one entry per date. Skipping a day doesn’t fill the gap with an
          empty entry.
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
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/journal/templates-settings`}>Set a Journal template</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/journal/on-iphone`}>Write in Journal on iPhone</a>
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

export function WriteADailyJournalEntryPage() {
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
      <PageHead page="writeADailyJournalEntry" />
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
          <h1>Write a daily journal entry</h1>
          <p>
            Open today’s page in MemryNote on desktop, write under the date, and return to it later.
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
