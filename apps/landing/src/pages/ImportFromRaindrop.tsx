import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { RaindropImportIllustration } from '@/v2/pages/guides/RaindropImportIllustration'

const sections = [
  {
    id: 'preview-the-export',
    title: 'Export and preview your bookmarks',
    content: (
      <>
        <ol>
          <li>
            In Raindrop, open <strong>Settings → Export</strong> and export your collections as
            <strong> CSV</strong>. Keep the header row intact.
          </li>
          <li>
            Open the destination vault in MemryNote on desktop. Go to{' '}
            <strong>Settings → Import</strong> and click <strong>Import</strong> next to{' '}
            <strong>Raindrop</strong>. The generic <strong>CSV</strong> importer creates notes, not
            Inbox links.
          </li>
          <li>
            Click <strong>Choose file…</strong> and select one or more Raindrop CSV files. Check the
            bookmark count and expand <strong>Warnings</strong> if rows were skipped. A row without
            a URL won’t create an item.
          </li>
          <li>
            Click <strong>Import</strong>. When <strong>Import complete</strong> appears, check the
            counts and click <strong>Done</strong>. MemryNote reads the export file without asking
            you to sign in to Raindrop.
          </li>
        </ol>
        <RaindropImportIllustration frame="preview" />
      </>
    )
  },
  {
    id: 'review-inbox-links',
    title: 'Review the links in your Inbox',
    content: (
      <>
        <p>
          Open <strong>Inbox</strong> and select an imported link. In this example, Maya opens{' '}
          <strong>Pickup label examples</strong> to show Jo a label with the pickup time above the
          order number. The bookmark keeps its original URL, and its <strong>Harbor Beta</strong>{' '}
          collection becomes a tag, not a folder.
        </p>
        <RaindropImportIllustration frame="inbox" />
        <p className="mb-4">
          Raindrop tags carry over. <strong>Unsorted</strong> doesn’t add a collection tag. If a
          bookmark has no title, MemryNote uses its URL. If you don’t see an import at the top of
          the Inbox, search for its title: bookmarks keep valid creation dates from the export.
        </p>
        <p className="mb-4">
          The exported note and excerpt are the initial text. For HTTP and HTTPS links, MemryNote
          may fetch readable article text in the background. If it can’t fetch or extract a page,
          the imported text stays. The link appears in Inbox without waiting for the fetch.
        </p>
        <p>Importing the same file again can create duplicate Inbox items.</p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/process-an-inbox-item">Process an Inbox item</Link>
        </li>
        <li>
          <Link to="/features/filter-and-search-the-inbox">Filter and search the Inbox</Link>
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

export function ImportFromRaindropPage() {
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
      <PageHead page="importFromRaindrop" />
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
          <h1>Import from Raindrop</h1>
          <p>
            Bring your Raindrop bookmarks into MemryNote on desktop as Inbox links you can tag,
            search and file.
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
