import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { SearchByMeaningIllustration } from '@/v2/pages/guides/SearchByMeaningIllustration'

const sections = [
  {
    id: 'set-up-search-by-meaning',
    title: 'Set up search by meaning',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the desktop app. In <strong>Settings → AI Assistant</strong>, turn on{' '}
            <strong>Enable AI Features</strong>.
          </li>
          <li>
            Open <strong>Models</strong> in desktop v2026-12-17. If your build uses the{' '}
            <strong>On-device</strong> tab instead, open that. Find{' '}
            <strong>Search embeddings</strong>.
          </li>
          <li>
            If the status is <strong>Not downloaded</strong>, choose{' '}
            <strong>Download &amp; Load Model</strong> while online. If it says{' '}
            <strong>Downloaded</strong>, choose <strong>Load Model</strong> to start it from disk.
          </li>
        </ol>
        <p>
          <strong>Loaded</strong> means the model is ready, not that your whole vault is indexed.
          Keep the vault open while MemryNote indexes notes in the background. The count under{' '}
          <strong>Search embeddings</strong> shows how many notes have been embedded on this device.
        </p>
      </>
    )
  },
  {
    id: 'describe-what-you-remember',
    title: 'Describe what you remember',
    content: (
      <>
        <ol>
          <li>
            Click <strong>Search or jump to…</strong> in the sidebar, or press <kbd>⌘</kbd> +{' '}
            <kbd>K</kbd> on Mac or <kbd>Ctrl</kbd> + <kbd>K</kbd> on Windows and Linux.
          </li>
          <li>
            Type a plain description without quotes. Maya remembers planning for bad weather in
            Lisbon, but not the title she used. She searches for <code>bad weather plan</code>.
          </li>
        </ol>
        <SearchByMeaningIllustration frame="search" />
        <ol start={3}>
          <li>
            Look under <strong>Notes</strong>. In this example the result is{' '}
            <strong>Sintra in the rain</strong>. Click the result, or select it and press{' '}
            <kbd>Enter</kbd> to open the note.
          </li>
        </ol>
        <SearchByMeaningIllustration frame="note" />
      </>
    )
  },
  {
    id: 'when-a-note-does-not-appear',
    title: 'When a note does not appear',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          Meaning matches appear alongside keyword results, not in a separate mode. A result that
          matches only by meaning doesn’t highlight any query words. The example above is
          illustrative; your results will depend on your vault and query.
        </li>
        <li>
          Quoted phrases, uppercase <code>AND</code>, <code>OR</code> or <code>NOT</code>, and
          queries shorter than three characters use keyword search instead.
        </li>
        <li>
          Search can return keyword results while the model loads or if it takes too long to process
          a query. Try again after the model loads. If your note hasn’t been embedded yet, try an
          exact word from it while indexing continues.
        </li>
        <li>
          Once the model is on disk, search by meaning works offline. Your query and note index stay
          on this device.
        </li>
      </ul>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/narrow-search-results-with-filters">
            Narrow search results with filters
          </Link>
        </li>
        <li>
          <Link to="/features/search-the-full-text-of-your-vault">
            Search the full text of your vault
          </Link>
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function SearchByMeaningPage() {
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
      <PageHead page="searchByMeaning" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Search by meaning</h1>
          <p>Find a note on desktop when you remember the idea but not the words you wrote.</p>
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
