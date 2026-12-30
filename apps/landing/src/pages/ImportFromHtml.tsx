import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import {
  HtmlImportPickerIllustration,
  HtmlImportResultIllustration
} from '@/v2/pages/guides/HtmlImportIllustration'

const sections = [
  {
    id: 'prepare-the-files',
    title: 'Prepare the files',
    content: (
      <>
        <p>
          Open the destination vault in the MemryNote desktop app. Gather the local{' '}
          <code>.html</code> or <code>.htm</code> pages. Keep each page’s images beside it or in a
          subfolder. You’ll select the pages, not the images.
        </p>
        <p>
          In this example, Maya imports the receipt draft with Jo’s reason for showing the pickup
          time before the order number. The HTML below is sample text; this guide doesn’t run an
          import.
        </p>
        <div className="my-4 space-y-3 rounded-xl border border-[var(--v2-tile)] bg-[var(--v2-sheet)] p-3 text-sm sm:p-4">
          <div>
            <strong>receipt.html</strong>
            <pre className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <code>{`<title>Receipt copy</title>
<p><strong>Paid · Collect at 10:30</strong></p>
<p>Pickup order K47M.</p>
<img src="pickup-stamp.png" alt="Pickup stamp · 10:30">
<a href="counter-interviews.htm">Why the time goes first</a>`}</code>
            </pre>
          </div>
          <div>
            <strong>counter-interviews.htm</strong>
            <pre className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <code>{'<p>Jo checks the pickup time before the order number.</p>'}</code>
            </pre>
          </div>
        </div>
      </>
    )
  },
  {
    id: 'import-the-pages',
    title: 'Import the pages',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Settings → Import</strong> and select <strong>HTML</strong> under{' '}
            <strong>Files</strong>.
          </li>
          <li>
            Click <strong>Choose file…</strong> and select both pages together so the link between
            them can become a note link.
          </li>
          <li>
            Click <strong>Start import</strong>. In <strong>Import complete</strong>, review the
            imported count, any copied attachments, and anything skipped or failed. Click{' '}
            <strong>Done</strong>.
          </li>
        </ol>
        <HtmlImportPickerIllustration />
      </>
    )
  },
  {
    id: 'check-the-notes',
    title: 'Check the notes',
    content: (
      <>
        <p>
          Open the <strong>HTML</strong> folder in your vault. A page with a nonempty HTML title
          uses that title; otherwise MemryNote uses the filename without its extension. The page
          body becomes editable Markdown, not a copy of the web layout.
        </p>
        <p>
          Open <strong>Receipt copy</strong> and check that the pickup stamp appears. The local
          image is copied into the vault as a note attachment. Follow the link to{' '}
          <strong>counter-interviews</strong>. It now targets the imported note, not the source file
          or a heading inside it.
        </p>
        <HtmlImportResultIllustration />
      </>
    )
  },
  {
    id: 'what-to-watch-for',
    title: 'What to watch for',
    content: (
      <ul>
        <li>Include linked pages in the same import if you want the links to point to notes.</li>
        <li>
          Relative image paths that go above the HTML file’s folder are skipped. Local images can be
          up to 10 MiB each. Images already embedded as data URIs stay inline.
        </li>
        <li>
          Use <strong>Notion</strong> instead of <strong>HTML</strong> for a Notion HTML export ZIP.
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
          <a href={`${DOCS_URL}/user-guide/import`}>Importing notes in other formats</a>
        </li>
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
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

export function ImportFromHtmlPage() {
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
      <PageHead page="importFromHtml" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from HTML</h1>
          <p>
            Turn saved HTML pages into editable notes, with local images and links between them.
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
