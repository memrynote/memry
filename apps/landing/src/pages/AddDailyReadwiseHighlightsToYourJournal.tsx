import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { ReadwiseJournalIllustration } from '@/v2/pages/guides/ReadwiseJournalIllustration'

const sections = [
  {
    id: 'turn-on-journal',
    title: 'Turn on the journal option',
    content: (
      <>
        <p className="mb-4">
          Use the MemryNote desktop app that syncs your Readwise highlights. The connection needs
          internet access to the Readwise API and a personal Readwise access token. If Readwise is
          not connected, open <strong>Settings → Import</strong>, select <strong>Readwise</strong>{' '}
          under <strong>Reading</strong>, and click <strong>Get your token</strong>. Paste it into{' '}
          <strong>Access token</strong> and click <strong>Connect</strong>. Finish the first import
          to create your source notes.
        </p>
        <ol>
          <li>
            In <strong>Settings → Modules</strong>, check that <strong>Journal</strong> is on.
          </li>
          <li>
            Open <strong>Settings → Import</strong> and select <strong>Readwise</strong> under{' '}
            <strong>Reading</strong>.
          </li>
          <li>
            Under <strong>Journal</strong>, turn on{' '}
            <strong>List each day&apos;s highlights in the journal</strong>. The switch is off by
            default.
          </li>
        </ol>
        <ReadwiseJournalIllustration frame="settings" />
        <p>
          You can also turn it on in the first-import preview. That import creates source notes, not
          journal sections. Set up the connection and run syncs from desktop, not iPhone.
        </p>
      </>
    )
  },
  {
    id: 'find-reading-log',
    title: 'Find highlights on the day you read',
    content: (
      <>
        <ol>
          <li>
            After the first import, make a new highlight in a title you import. Close the journal
            entry for that date if it’s open.
          </li>
          <li>
            In the Readwise dialog, click <strong>Sync now</strong> or wait for an automatic sync.
            For a daily schedule, set <strong>Frequency</strong> to <strong>Daily</strong> under{' '}
            <strong>Sync</strong>.
          </li>
          <li>
            After the sync, open <strong>Journal</strong> and use the date shown at the top to find
            the day you highlighted. In the <strong>Readwise</strong> section, click a title to read
            the highlights in its source note.
          </li>
        </ol>
        <p className="mt-4">
          In this example, Maya’s November 9 entry lists <strong>Shape Up: 2 highlights</strong>{' '}
          below her reading note. Even if the highlights don’t reach Readwise until November 10,
          they belong to November 9 in the desktop’s local time zone.
        </p>
        <ReadwiseJournalIllustration frame="entry" />
      </>
    )
  },
  {
    id: 'what-gets-listed',
    title: 'Know what goes into the journal',
    content: (
      <>
        <p className="mb-4">
          The log counts highlights by title and links to the source notes. It doesn’t copy the
          highlight text. Saving an unhighlighted document in Readwise Reader is a separate workflow
          and doesn’t add a journal line.
        </p>
        <p className="mb-4">
          The first import, a new desktop taking over Readwise, and turning on another category
          don’t backfill the journal. A highlight that arrives on a later sync can add a section to
          a past date. If the entry was open during the sync, close it and sync again.
        </p>
        <p>Turning the journal option off leaves the sections already in your journal.</p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/write-a-daily-journal-entry">Write a daily journal entry</Link>
        </li>
        <li>
          <Link to="/features/read-your-monthly-journal-heatmap">
            Read your monthly journal heatmap
          </Link>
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

export function AddDailyReadwiseHighlightsToYourJournalPage() {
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
      <PageHead page="addDailyReadwiseHighlightsToYourJournal" />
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
          <h1>Add daily Readwise highlights to your journal</h1>
          <p>
            See a count of new Readwise highlights on the day you made them, with a link to each
            source note.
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
