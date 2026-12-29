import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { OcrLanguageIllustration } from '@/v2/pages/guides/OcrLanguageIllustration'

const sections = [
  {
    id: 'choose-a-language',
    title: 'Choose a text recognition language',
    content: (
      <>
        <p>
          English comes with MemryNote on desktop. For the first download of another language, you
          need a connection to Memry’s server. Afterward, recognition runs on this device and works
          offline.
        </p>
        <ol>
          <li>
            Open <strong>Settings → General</strong>.
          </li>
          <li>
            Under <strong>Language &amp; region</strong>, open the picker next to{' '}
            <strong>Text recognition</strong>. Leave <strong>Language</strong>, which changes the
            app interface, as it is.
          </li>
          <li>
            Tick the language of your scan. For Maya’s East Quay Library plan, choose{' '}
            <strong>Deutsch</strong>. English stays selected.
          </li>
        </ol>
        <OcrLanguageIllustration frame="picker" />
      </>
    )
  },
  {
    id: 'check-the-download',
    title: 'Check the download',
    content: (
      <>
        <ol start={4}>
          <li>
            Look below <strong>Text recognition</strong> for the download percentage. A language
            name in the picker means you selected it, not that the download finished. Once the pack
            is verified, the progress message disappears. There’s no separate completion badge, and
            a pack already on this device can be reused without a new download.
          </li>
          <li>
            If Memry’s server could not be reached, reconnect and click <strong>Retry</strong>. The
            languages already on the device keep working.
          </li>
        </ol>
        <OcrLanguageIllustration frame="retry" />
      </>
    )
  },
  {
    id: 'search-your-scan',
    title: 'Search your scan',
    content: (
      <>
        <p>
          Once the pack is available, give MemryNote time to read scanned PDFs and images again in
          the background. Search your vault for a distinctive word from the scan, such as{' '}
          <strong>Seiteneingang</strong>. If MemryNote recognized it, a filed scan opens in the file
          viewer; a scan embedded in a note brings up that note.
        </p>
        <p className="mt-4">
          Language packs and recognized text don’t sync. Repeat the setup on each desktop where you
          want to search those scans.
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
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/search#text-in-pdfs-and-images`}>
            Find text in PDFs and images
          </a>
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

export function DownloadAdditionalOcrLanguagesPage() {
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
      <PageHead page="downloadAdditionalOcrLanguages" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Download additional OCR languages</h1>
          <p>
            Add a language so desktop vault search can find its words in scanned PDFs and images.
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
