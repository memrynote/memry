import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { LensDocumentIllustration } from '@/v2/pages/guides/LensDocumentIllustration'

const sections = [
  {
    id: 'capture-and-review-the-pages',
    title: 'Capture and review the pages',
    content: (
      <>
        <p>
          Start on an iPhone or iPad with a supported document scanner and camera access. The
          desktop app can open the saved PDF but cannot start a Lens scan.
        </p>
        <ol>
          <li>
            In <strong>Notes</strong>, open the destination folder. Touch and hold{' '}
            <strong>+</strong> or the compose icon in the iPad list toolbar, then choose{' '}
            <strong>Scan document</strong>. A tap on the create control makes a blank note instead.
          </li>
          <li>
            Point the camera at the paper and scan each page. The iOS document scanner finds the
            page edges and straightens each page. Finish in the system scanner to return to
            MemryNote.
          </li>
          <li>
            In <strong>Review scan</strong>, check the pages and leave <strong>Save as</strong> set
            to <strong>Searchable PDF</strong>. Select a thumbnail to inspect a page. To add a
            missed page, choose <strong>+</strong> then <strong>Scan more</strong>. One scan holds
            up to 100 pages.
          </li>
          <li>
            Under <strong>Save to</strong>, confirm <strong>New Note</strong>. In this example, set{' '}
            <strong>Note title</strong> to <strong>Oak Bakery receipt</strong> and check that{' '}
            <strong>Folder</strong> shows <strong>Harbor</strong>. Tap <strong>Save</strong>.
          </li>
        </ol>
        <LensDocumentIllustration stage="review" />
      </>
    )
  },
  {
    id: 'open-the-saved-pdf',
    title: 'Open the saved PDF',
    content: (
      <>
        <p>
          When <strong>Saved as new note</strong> appears, tap <strong>View</strong>. Open the PDF
          attachment and search for <strong>K47M</strong> in a PDF viewer. When Lens recognizes
          text, it adds a text layer you can select or search. Pages with no recognized text still
          appear in the PDF. This mode does not add editable paragraphs to the note.
        </p>
        <LensDocumentIllustration stage="attachment" />
      </>
    )
  },
  {
    id: 'if-camera-access-is-off',
    title: 'If camera access is off',
    content: (
      <p>
        If you turned off camera access, Lens can offer <strong>Open Settings</strong> so you can
        turn it back on. If the camera is blocked or the device does not support document scanning,
        you cannot scan a paper page with this workflow.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/read-a-pdf-inside-a-note">Read a PDF inside a note</Link>
        </li>
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function ScanAPaperDocumentWithLensPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="scanAPaperDocumentWithLens" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Scan a paper document with Lens</h1>
          <p>
            Turn paper pages into a searchable PDF attached to a new note. Maya scans an Oak Bakery
            receipt so Jo can look up the pickup time for order K47M without finding the paper copy.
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
