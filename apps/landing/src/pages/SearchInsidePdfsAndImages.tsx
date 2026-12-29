import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { FileSearchIllustration } from '@/v2/pages/guides/FileSearchIllustration'

const sections = [
  {
    id: 'search-for-a-word',
    title: 'Search for a word in the file',
    content: (
      <>
        <ol>
          <li>
            File the PDF or image in your vault. For example, drag it from your file manager onto a
            folder in the MemryNote sidebar. Give MemryNote time to index it in the background.
          </li>
          <li>
            Click <strong>Search or jump to…</strong> in the sidebar, or press <kbd>Cmd+K</kbd> on
            Mac or <kbd>Ctrl+K</kbd> on Windows or Linux. Type a word from inside the file. Maya
            searches for <code>marigold</code>, which isn’t in the name{' '}
            <strong>Signage mockup</strong>.
          </li>
        </ol>
        <FileSearchIllustration frame="result" />
      </>
    )
  },
  {
    id: 'open-the-match',
    title: 'Open the matching file',
    content: (
      <>
        <ol start={3}>
          <li>
            Select the file under <strong>Notes</strong> and press <kbd>Enter</kbd>, or choose{' '}
            <strong>Open file</strong>. The file opens in the viewer. Maya’s PNG reads{' '}
            <strong>Marigold wayfinding</strong>.
          </li>
        </ol>
        <FileSearchIllustration frame="viewer" />
        <p>
          If the PDF or image is attached inside a note instead of filed on its own, search returns
          the note. Open it to see the attachment.
        </p>
      </>
    )
  },
  {
    id: 'how-files-are-indexed',
    title: 'How PDFs and images become searchable',
    content: (
      <>
        <p className="mb-4">
          MemryNote reads a PDF page’s selectable text directly. For a scanned PDF page without a
          text layer, a photo, or a screenshot, it uses on-device optical character recognition
          (OCR) instead.
        </p>
        <p>
          English OCR works offline. To add more languages, open{' '}
          <strong>Settings → General → Text recognition</strong>. Additional languages need a
          one-time download. If a new file doesn’t appear yet, give the background index time to
          catch up, then search again.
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
          <Link to="/features/search-the-full-text-of-your-vault">
            Search the full text of your vault
          </Link>
        </li>
        <li>
          <Link to="/features/narrow-search-results-with-filters">
            Narrow search results with filters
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

export function SearchInsidePdfsAndImagesPage() {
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
      <PageHead page="searchInsidePdfsAndImages" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Search inside PDFs and images</h1>
          <p>
            Find a PDF or image in your desktop vault by a word written inside it, even when the
            filename doesn’t contain that word.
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
