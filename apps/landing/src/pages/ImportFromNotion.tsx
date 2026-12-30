import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { NotionImportIllustration } from '@/v2/pages/guides/NotionImportIllustration'

const sections = [
  {
    id: 'prepare-the-html-zip',
    title: 'Prepare the HTML ZIP',
    content: (
      <>
        <p className="mb-4">
          You’ll need an open vault in MemryNote desktop and a Notion <strong>HTML</strong> export
          in a <code>.zip</code> file. A Markdown or CSV export won’t work in the Notion importer.
        </p>
        <p>
          If you don’t have the ZIP yet, choose <strong>Export</strong> on the Notion page or
          workspace you want to move. Set <strong>Export format</strong> to <strong>HTML</strong>,
          set <strong>Include content</strong> to <strong>Everything</strong>, and turn on{' '}
          <strong>Include subpages</strong>.
        </p>
      </>
    )
  },
  {
    id: 'import-the-zip',
    title: 'Import the ZIP',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Settings → Import</strong> in MemryNote desktop and select the{' '}
            <strong>Notion</strong> row.
          </li>
          <li>
            In <strong>Import from Notion</strong>, click <strong>Choose file…</strong> and select
            your HTML ZIP. MemryNote can read the part ZIPs inside a multipart export. To select the
            parts directly, extract only the outer ZIP. Leave the part ZIPs compressed, then select
            them all together in <strong>Choose file…</strong>.
          </li>
          <li>
            Click <strong>Start import</strong>. When you see <strong>Import complete</strong>,
            check for skipped or failed items before clicking <strong>Done</strong>.
          </li>
        </ol>
        <NotionImportIllustration frame="archive" />
      </>
    )
  },
  {
    id: 'where-to-look',
    title: 'Find the pages, links, and attachments',
    content: (
      <>
        <p className="mb-4">
          Open the <strong>Notion</strong> folder in the sidebar. Open a nested page to check its
          text and an attachment, then follow a link to another page included in the same export.
        </p>
        <p>
          In Maya’s Harbor Beta example, you’d look for <strong>Receipt copy</strong> under{' '}
          <code>Notion/Harbor Beta/</code>. Its link to the exported <strong>Payment states</strong>{' '}
          page would become a wikilink, and <code>counter-slip.png</code> would be a copied
          attachment.
        </p>
        <NotionImportIllustration frame="destination" />
        <p>
          The importer skips database CSV files and the export’s <code>index.html</code> summary.
          Importing again creates new notes instead of updating the previous ones.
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
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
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

export function ImportFromNotionPage() {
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
      <PageHead page="importFromNotion" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Notion</h1>
          <p>
            Bring a Notion HTML export into your desktop vault, then find its subpages, links
            between imported pages, and supported attachments.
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
