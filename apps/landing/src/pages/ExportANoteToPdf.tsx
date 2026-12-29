import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-the-export-dialog',
    title: 'Open the export dialog',
    content: (
      <>
        <ol>
          <li>
            Open the note you want to export in MemryNote on desktop. Maya opens{' '}
            <strong>Winter issue</strong> to give Lea a copy of the print notes she can mark up on
            paper.
          </li>
          <li>
            From the app menu, choose <strong>File</strong>, then <strong>Export to PDF…</strong>.
            On Windows and Linux, press and release <kbd>Alt</kbd> on its own to show the menu.
          </li>
        </ol>
        <p>
          Check the note title in <strong>Export Note</strong> before continuing. The command
          exports the open note, not the other notes in its folder.
        </p>
        <p className="mt-3">
          You can also open the command palette with <kbd>⌘</kbd> + <kbd>P</kbd> on Mac or{' '}
          <kbd>Ctrl</kbd> + <kbd>P</kbd> on Windows and Linux. Search for{' '}
          <strong>Export to PDF…</strong> and select it.
        </p>
      </>
    )
  },
  {
    id: 'choose-what-to-include',
    title: 'Choose what to include',
    content: (
      <>
        <ol start={3}>
          <li>
            Leave <strong>PDF</strong> selected. Match <strong>Page Size</strong> to the paper
            you’ll print on: <strong>A4</strong>, <strong>Letter</strong>, or <strong>Legal</strong>
            . This sets the size of the review sheet, not the trim size written in the note.
          </li>
          <li>
            Under <strong>Options</strong>, choose which details to add. MemryNote includes tags and
            dates by default. To send just the title and body, clear{' '}
            <strong>Include metadata (tags, dates)</strong> and leave{' '}
            <strong>Include properties</strong> and <strong>Include comments</strong> off.
          </li>
        </ol>
        <a href="/guides/export-a-note-to-pdf/options.webp" className="block cursor-zoom-in">
          <img
            src="/guides/export-a-note-to-pdf/options.webp"
            width="445"
            height="534"
            alt="Export Note dialog for Winter issue, with PDF and A4 selected and the three detail options unchecked."
          />
        </a>
      </>
    )
  },
  {
    id: 'save-and-check-the-pdf',
    title: 'Save and check the PDF',
    content: (
      <>
        <ol start={5}>
          <li>
            Click <strong>Export</strong>. In the save dialog, choose a folder and file name, then
            click <strong>Save</strong>. MemryNote suggests a name based on the note’s title.
          </li>
          <li>
            Open the saved PDF in a PDF viewer before sharing it. Maya checks that the{' '}
            <strong>180 × 118 mm</strong> trim and <strong>3 mm</strong> bleed are legible in{' '}
            <strong>Winter issue.pdf</strong>. This is a review copy of the note, not the finished
            artwork for the printer.
          </li>
        </ol>
        <a href="/guides/export-a-note-to-pdf/result.webp" className="block cursor-zoom-in">
          <img
            src="/guides/export-a-note-to-pdf/result.webp"
            width="1010"
            height="620"
            loading="lazy"
            alt="Detail from the exported Winter issue PDF showing the trim size, bleed, and checks for the paper proof."
          />
        </a>
        <p>
          The PDF is a separate file. If you change the note after exporting, export it again before
          sharing the updated copy. The built-in PDF export is a desktop feature.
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
          <Link to="/features/create-a-note">Create a note and find its Markdown file</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/command-palette`}>Run a command from the palette</a>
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
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1) {
    return sections[sections.length - 1].id
  }
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function ExportANoteToPdfPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="exportANoteToPdf" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/notes">Notes</Link>
          </nav>
          <h1>Export a note to PDF</h1>
          <p>
            Save a copy of one MemryNote note as a PDF to share or print. Your note stays in the
            vault.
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
