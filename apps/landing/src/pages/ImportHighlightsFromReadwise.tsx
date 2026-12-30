import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { ReadwiseImportIllustration } from '@/v2/pages/guides/ReadwiseImportIllustration'

const sections = [
  {
    id: 'connect-readwise',
    title: 'Connect Readwise',
    content: (
      <>
        <p className="mb-4">
          Open the destination vault in MemryNote on desktop with an internet connection. You need a
          Readwise account with working API access and a personal access token for that account.
          MemryNote reads your library through the Readwise API, not from a file upload. You cannot
          connect or run the import from iPhone.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Import</strong>. Under <strong>Reading</strong>, select{' '}
            <strong>Readwise</strong>.
          </li>
          <li>
            Click <strong>Get your token</strong> and copy your personal access token from Readwise.
          </li>
          <li>
            Paste it into <strong>Access token</strong> and click <strong>Connect</strong>.
            MemryNote checks the token with Readwise before saving it to this device’s keychain for
            this vault. The token does not sync to other devices.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'review-the-preview',
    title: 'Review the preview',
    content: (
      <>
        <ol start={4}>
          <li>
            Check the counts under <strong>What to bring in</strong>. Maya’s example for the Harbor
            Beta checkout review has two highlights from a book and one from an article. The preview
            says <strong>3 highlights across 2 books are ready</strong>: the total includes the
            article. No notes are written during preview.
          </li>
          <li>
            For this example, leave <strong>Books</strong> and <strong>Articles</strong> on and{' '}
            <strong>Saved Reader documents</strong> off. Under <strong>Where notes go</strong>,
            choose <strong>/Readwise</strong> for <strong>Folder</strong> and{' '}
            <strong>By category</strong> for <strong>Folder layout</strong>. Choose{' '}
            <strong>One folder</strong> instead to put new notes directly in{' '}
            <strong>Readwise</strong>.
          </li>
        </ol>
        <ReadwiseImportIllustration scene="preview" />
      </>
    )
  },
  {
    id: 'open-the-source-notes',
    title: 'Import and open the notes',
    content: (
      <>
        <ol start={6}>
          <li>
            In Maya’s example, click <strong>Import 2 books</strong>. At{' '}
            <strong>Import complete</strong>, expect <strong>2 items imported</strong> if both notes
            are new and the import succeeds. Review any skipped or failed entries if shown, then
            click <strong>Done</strong>.
          </li>
          <li>
            In the sidebar, open <strong>Queues at the Counter</strong> in{' '}
            <code>Readwise/Books</code> and <strong>Make the Pickup Time Easy to Spot</strong> in{' '}
            <code>Readwise/Articles</code>. Each note’s <strong>Highlights</strong> section holds
            only its own excerpts. In the book note, page 10 comes before page 20, and each
            highlight has a date and a link back to Readwise.
          </li>
        </ol>
        <ReadwiseImportIllustration scene="notes" />
        <p>
          The first import does not add journal entries, even if{' '}
          <strong>List each day&apos;s highlights in the journal</strong> is on. That option applies
          to new highlights on later syncs. Importing saved Reader documents without highlights is
          also a separate option.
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
          <Link to="/features/add-daily-readwise-highlights-to-your-journal">
            Add daily Readwise highlights to your journal
          </Link>
        </li>
        <li>
          <Link to="/features/organize-notes-in-nested-folders">
            Organize notes in nested folders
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

export function ImportHighlightsFromReadwisePage() {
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
      <PageHead page="importHighlightsFromReadwise" />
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
          <h1>Import highlights from Readwise</h1>
          <p>
            Preview your Readwise library, then bring each book or article into your vault as one
            note.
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
