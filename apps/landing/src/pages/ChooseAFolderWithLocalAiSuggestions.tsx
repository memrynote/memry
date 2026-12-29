import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const capture = 'Watch the tram from Graça'

function InboxFilingIllustration({ frame }: { frame: 'picker' | 'destination' }) {
  const picker = frame === 'picker'
  const destination = picker ? 'Studio' : 'Lisbon'
  const alt = picker
    ? 'The tram capture is still in Inbox. The File to picker lists Studio, Lisbon, and Studio North under Suggested. Studio is still selected.'
    : 'Lisbon is selected and the footer reads File to Lisbon. The tram capture is still in Inbox and has not been filed.'

  return (
    <figure className="inbox-filing-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>
          {picker
            ? 'Example folder list. Lisbon is not a verified model match.'
            : 'The destination is selected. Nothing has been filed yet.'}
        </span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="filing-window" aria-hidden="true">
        <div className="filing-bar">
          <span className="filing-muted">Maya</span>
          <b>Inbox</b>
        </div>
        <div className="filing-split">
          <div className="filing-context">
            <p className="filing-muted">Today</p>
            <p className="filing-highlight">{capture}</p>
            <p>Window bench crop</p>
            <p>Pier payment copy</p>
          </div>
          <div className="filing-detail">
            <p className="filing-muted">Note · Today</p>
            <p className="filing-title">{capture}</p>
            <p className="filing-copy">
              Ride up to Graça before the queues. Draw the 28E turn from two seats back, where the
              window frames the whole street.
            </p>
            <p className="filing-convert">
              <span className="filing-muted">Convert to</span>{' '}
              <span className="filing-label">Note</span>
            </p>
            <div className="filing-destination filing-secondary">
              <strong>{destination}</strong> <span>⌄</span>
            </div>
            {picker && (
              <div className="filing-menu">
                <p className="filing-search filing-muted">Search or create with /...</p>
                <p className="filing-muted">Suggested</p>
                <p className="filing-choice">Studio ✓</p>
                <p className="filing-choice filing-highlight">Lisbon</p>
                <p className="filing-choice">Studio North</p>
              </div>
            )}
            <div className="filing-action">
              <span className="filing-label">Archive</span>
              <span className="filing-submit">File to {destination}</span>
            </div>
          </div>
        </div>
      </div>
    </figure>
  )
}

const sections = [
  {
    id: 'open-the-folder-picker',
    title: 'Open the folder picker',
    content: (
      <>
        <p>
          On desktop, open <strong>Settings → AI &amp; Agents</strong> and turn on{' '}
          <strong>Enable AI Features</strong>. On the <strong>Models</strong> tab, find{' '}
          <strong>Search embeddings</strong>. Choose <strong>Download &amp; Load Model</strong> if
          the model isn’t on your device yet, or <strong>Load Model</strong> if it’s downloaded but
          not loaded.
        </p>
        <p className="my-4">
          Give MemryNote time to index your notes. To match by meaning, MemryNote uses the local
          model to compare the capture with notes it has already indexed. You don’t need an inline
          AI provider for this. If your existing notes remain unindexed after the model loads, use{' '}
          <strong>Rebuild Index</strong> under <strong>Search embeddings</strong>.
        </p>
        <ol>
          <li>
            Open a text capture in <strong>Inbox</strong>. Under <strong>Convert to</strong>, choose{' '}
            <strong>Note</strong>.
          </li>
          <li>
            Click the current folder to open <strong>File to</strong>. Look for{' '}
            <strong>Suggested</strong> above the folder list.
          </li>
        </ol>
        <p className="mt-4">
          <strong>Suggested</strong> can include folders from your filing history, recent
          destinations, or ordinary fallback folders. The heading does not tell you whether the
          model matched the capture to a note.
        </p>
        <InboxFilingIllustration frame="picker" />
      </>
    )
  },
  {
    id: 'choose-the-destination',
    title: 'Choose the destination and file',
    content: (
      <>
        <ol start={3}>
          <li>
            Choose a folder or use the search field to find another one. In this example, Maya
            chooses <strong>Lisbon</strong> so she can find her tram observation with her trip
            notes.
          </li>
          <li>
            Check the folder named on the footer button. Click <strong>File to Lisbon</strong> to
            file the example capture. Choosing a folder alone does not file it.
          </li>
        </ol>
        <InboxFilingIllustration frame="destination" />
        <p>
          After filing succeeds, the capture leaves the active Inbox and the note appears in the
          folder you chose. If the picker doesn’t show a useful suggestion, search for a folder and
          file there instead.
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
          <Link to="/features/process-an-inbox-item">Process an inbox item</Link>
        </li>
        <li>
          <Link to="/features/capture-an-idea-in-the-inbox">Capture an idea in the inbox</Link>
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

export function ChooseAFolderWithLocalAiSuggestionsPage() {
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
      <PageHead page="chooseAFolderWithLocalAiSuggestions" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/inbox">Inbox</Link>
          </nav>
          <h1>Choose a folder with local AI suggestions</h1>
          <p>Review the suggestions, then choose where to file an Inbox capture on desktop.</p>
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
