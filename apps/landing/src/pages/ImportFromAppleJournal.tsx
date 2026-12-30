import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { AppleJournalIllustration } from '@/v2/pages/guides/AppleJournalIllustration'

const sections = [
  {
    id: 'select-the-exported-entries',
    title: 'Select the exported entries',
    content: (
      <>
        <p className="mb-4">
          Start in the MemryNote desktop vault where you want the notes. Have the Apple Journal
          export folder available locally. You don’t need to connect Apple Journal or sign in to an
          Apple account to import these files.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Import</strong>. Under{' '}
            <strong>Tasks, journal &amp; bookmarks</strong>, select <strong>Apple Journal</strong>.
          </li>
          <li>
            In <strong>Import from Apple Journal</strong>, click <strong>Choose file…</strong>.
            Select the entry files (<code>.html</code> or <code>.htm</code>) inside the export
            folder, not the folder itself. Leave out <code>index.html</code> or{' '}
            <code>index.htm</code>: MemryNote skips the index because it lists entries rather than
            containing one.
          </li>
          <li>
            Click <strong>Start import</strong>. There’s no preview. When{' '}
            <strong>Import complete</strong> appears, check the counts, then click{' '}
            <strong>Done</strong>.
          </li>
        </ol>
        <AppleJournalIllustration frame="selection" />
      </>
    )
  },
  {
    id: 'open-a-dated-note',
    title: 'Open a dated note',
    content: (
      <>
        <p className="mb-4">
          In <strong>Collections</strong>, open the <strong>Apple Journal</strong> folder and select
          an imported note. The example <strong>2024-11-03</strong> is an ordinary note, not an
          entry in MemryNote’s <strong>Journal</strong>.
        </p>
        <AppleJournalIllustration frame="note" />
        <p className="mb-4">
          A readable entry date becomes both the note title (<code>YYYY-MM-DD</code>) and the{' '}
          <code>date</code> property. If the date can’t be read, the filename without its extension
          becomes the title and no <code>date</code> property is imported.
        </p>
        <p>
          Entry paragraphs become note text, and a reflection prompt becomes a quote. A recognized
          map marker sets the <code>location</code> property without copying the map. Photos, Live
          Photos, and videos aren’t copied.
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
          <a href="https://docs.memrynote.com/user-guide/notes/properties-tags">
            Work with note properties and tags
          </a>
        </li>
        <li>
          <a href="https://docs.memrynote.com/user-guide/import">Import from other sources</a>
        </li>
        <li>
          <Link to="/features/write-a-daily-journal-entry">
            Write a daily journal entry in MemryNote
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

export function ImportFromAppleJournalPage() {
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
      <PageHead page="importFromAppleJournal" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Apple Journal</h1>
          <p>
            Bring the text from an Apple Journal HTML export into MemryNote on desktop as dated
            notes.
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
