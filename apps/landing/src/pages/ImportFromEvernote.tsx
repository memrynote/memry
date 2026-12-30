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
    id: 'prepare-your-export',
    title: 'Prepare your export',
    content: (
      <>
        <p>
          Export your notes from Evernote in <strong>ENEX</strong> format, not HTML. Use a separate{' '}
          <code>.enex</code> file for each notebook. The file name, without the extension, becomes
          the folder name in MemryNote.
        </p>
        <p className="mt-4">
          Open the destination vault in MemryNote on desktop. In the example,{' '}
          <code>Lisbon.enex</code> holds <strong>Lisbon by tram</strong> and{' '}
          <strong>Lisbon Itinerary</strong>.
        </p>
      </>
    )
  },
  {
    id: 'import-the-export',
    title: 'Import the export',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Settings → Import</strong>. Under <strong>Note apps</strong>, select{' '}
            <strong>Evernote</strong>.
          </li>
          <li>
            Click <strong>Choose file…</strong> and select one or more <code>.enex</code> files.
          </li>
          <li>
            Click <strong>Start import</strong>. In <strong>Import complete</strong>, review how
            many items were imported and how many attachments were copied, along with any skipped or
            failed items. Click <strong>Done</strong>.
          </li>
        </ol>
        <figure className="evernote-import-illustration">
          <figcaption>
            <strong>Illustration · synthetic data</strong>
            <span>
              Example export: <code>Lisbon.enex</code>
            </span>
            <span className="sr-only">
              The Import from Evernote dialog shows one file selected and the Start import action.
            </span>
          </figcaption>
          <div className="evernote-import-window" aria-hidden="true">
            <div className="evernote-import-bar">Settings › Import › Evernote</div>
            <div className="evernote-import-panel">
              <p className="evernote-import-title">Import from Evernote</p>
              <p>Import one or more Evernote .enex export files</p>
              <div className="evernote-import-actions">
                <span className="evernote-import-control">Choose file…</span>
                <span>1 file selected</span>
              </div>
              <div className="evernote-import-footer">
                <span className="evernote-import-control evernote-import-primary">
                  Start import
                </span>
              </div>
            </div>
          </div>
        </figure>
      </>
    )
  },
  {
    id: 'check-the-notes',
    title: 'Check the notes',
    content: (
      <>
        <p>
          Under <strong>Evernote</strong> in the sidebar, open the folder named for your export. In
          this example, <strong>Evernote → Lisbon</strong> holds both notes. MemryNote converts note
          content to Markdown and keeps tags and valid creation and update dates. It copies embedded
          files as attachments when their references match resources in the export.
        </p>
        <figure className="evernote-import-illustration">
          <figcaption>
            <strong>Illustration · synthetic data</strong>
            <span>Check the imported tag and sketch</span>
            <span className="sr-only">
              Evernote / Lisbon contains Lisbon by tram and Lisbon Itinerary. The first note shows
              the lisbon tag and an embedded tram sketch.
            </span>
          </figcaption>
          <div className="evernote-import-window" aria-hidden="true">
            <div className="evernote-import-bar">Evernote › Lisbon</div>
            <div className="evernote-import-workspace">
              <div className="evernote-import-tree">
                <span>Collections</span>
                <strong>Lisbon by tram</strong>
                <span>Lisbon Itinerary</span>
              </div>
              <div className="evernote-import-panel">
                <p className="evernote-import-title">Lisbon by tram</p>
                <span className="evernote-import-tag">lisbon</span>
                <p>Check the turn toward Sé against the sketch before the ride.</p>
                <div className="evernote-import-attachment">
                  <svg viewBox="0 0 68 44" fill="none" aria-hidden="true">
                    <path d="M10 10h18l14 24h16" stroke="currentColor" strokeWidth="3" />
                    <circle cx="10" cy="10" r="4" fill="currentColor" />
                    <circle cx="58" cy="34" r="4" fill="currentColor" />
                  </svg>
                  <div>
                    <strong>Graça → Sé</strong>
                    <code>tram-sketch.png</code>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </figure>
        <p>
          Open <strong>Lisbon by tram</strong> and check the <strong>lisbon</strong> tag and tram
          sketch. Open <strong>Lisbon Itinerary</strong> from the folder. The original Evernote link
          does not lead to that imported note, even when both notes are in the same export. To
          reconnect them, add a new wiki link and pick <strong>Lisbon Itinerary</strong> from the
          suggestions.
        </p>
      </>
    )
  },
  {
    id: 'what-to-watch-for',
    title: 'What to watch for',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          Internal <code>evernote:///</code> links do not resolve to imported notes. Rebuild the
          links you need, including any in a table-of-contents note.
        </li>
        <li>
          Encrypted sections do not carry over as readable text. Do not rely on ink or handwriting
          rendering inline.
        </li>
        <li>MemryNote skips embedded attachments larger than 100 MiB.</li>
        <li>
          Importing the same file again creates new notes rather than updating the first import.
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
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/import`}>Importing notes from other apps</a>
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

export function ImportFromEvernotePage() {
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
      <PageHead page="importFromEvernote" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Evernote</h1>
          <p>Bring an Evernote export into MemryNote on desktop as editable notes.</p>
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
