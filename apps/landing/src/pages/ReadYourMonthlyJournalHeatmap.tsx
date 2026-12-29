import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/read-your-monthly-journal-heatmap'

const sections = [
  {
    id: 'open-a-journal-month',
    title: 'Open a journal month',
    content: (
      <ol>
        <li>
          Open your vault in the desktop app with <strong>Journal</strong> enabled. Click{' '}
          <strong>Journal</strong> in the sidebar.
        </li>
        <li>
          Click the month name in the date breadcrumb at the top left of the Journal. The month view
          lists every date in that calendar month and year, newest first.
        </li>
        <li>
          Use the arrows at the top right, <strong>Previous month</strong> and{' '}
          <strong>Next month</strong>, to browse to the month you want.
        </li>
      </ol>
    )
  },
  {
    id: 'read-the-activity-dots',
    title: 'Read the activity dots',
    content: (
      <>
        <p>
          A filled green dot means an entry exists. Its shade reflects the character count of that
          day’s entry body, not the number of edits or how long you spent writing. The cutoffs are
          the same in every month:
        </p>
        <ul className="list-disc space-y-1 ps-5">
          <li>Lightest green: 0–100 characters.</li>
          <li>Next shade: 101–500 characters.</li>
          <li>Next darker shade: 501–1,000 characters.</li>
          <li>Darkest green: more than 1,000 characters.</li>
        </ul>
        <p className="mt-4">
          A hollow dot means there’s no entry for that date. A saved empty entry, or one whose
          characters haven’t been counted yet, gets the lightest filled dot instead.
        </p>
        <a href={`${mediaRoot}/month-dots.webp`} className="block w-fit cursor-zoom-in">
          <img
            src={`${mediaRoot}/month-dots.webp`}
            width="820"
            height="389"
            alt="December 2026 journal rows: the 23rd, 22nd, 16th and 21st show the four green shades, from darkest to lightest. The 20th has an empty entry; the 19th says No entry."
          />
        </a>
      </>
    )
  },
  {
    id: 'reopen-an-entry',
    title: 'Reopen a day from the list',
    content: (
      <>
        <p>
          Maya is checking what she wrote down about the Studio North print proof. In{' '}
          <strong>December 2026</strong>, she finds the <strong>December 16</strong> row by its
          preview about sending the moodboard to Lea. Click the row to open that day’s full entry:
          the printer’s dimensions include the gutter but not the bleed, and the entry links to{' '}
          <strong>Winter issue</strong> for the proof details.
        </p>
        <a href={`${mediaRoot}/december-16-entry.webp`} className="block w-fit cursor-zoom-in">
          <img
            src={`${mediaRoot}/december-16-entry.webp`}
            width="710"
            height="415"
            alt="The opened December 16 journal entry says the printer’s dimensions include the gutter but not the bleed, and links to Winter issue."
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
          <Link to="/features/journal">Keep a daily journal</Link>
        </li>
        <li>
          <Link to="/features/chart-a-property-over-time">Chart a property over time</Link>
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

export function ReadYourMonthlyJournalHeatmapPage() {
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
      <PageHead page="readYourMonthlyJournalHeatmap" />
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
          <h1>Read your monthly journal heatmap</h1>
          <p>See which days have journal entries on desktop, then open one to read it in full.</p>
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
