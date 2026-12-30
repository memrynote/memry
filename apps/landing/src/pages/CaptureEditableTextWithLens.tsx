import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { LensTextIllustration } from '@/v2/pages/guides/LensTextIllustration'

const sections = [
  {
    id: 'insert-text-into-a-note',
    title: 'Insert text into a note',
    content: (
      <>
        <p className="mb-4">
          You need an iPhone or iPad that supports Live Text camera input, with camera access
          available. <strong>Scan text</strong> isn’t available on desktop.
        </p>
        <ol>
          <li>
            Open a note and tap where you want the words. In <strong>Lisbon Itinerary</strong>, Maya
            places the cursor on an empty line below the day’s plan. Leave no text selected.
          </li>
          <li>
            Tap the paperclip in the keyboard toolbar and choose <strong>Scan text</strong>. The iOS
            camera text input opens over the keyboard.
          </li>
          <li>
            Point the camera at the words. Check the preview at the cursor, then tap{' '}
            <strong>Insert</strong> to keep it. Close the camera without tapping{' '}
            <strong>Insert</strong> to discard the preview.
          </li>
        </ol>
        <LensTextIllustration frame="preview" />
      </>
    )
  },
  {
    id: 'edit-the-inserted-text',
    title: 'Edit the inserted text',
    content: (
      <>
        <ol start={4}>
          <li>
            Edit the words like any other paragraph. Maya changes “Meet by the clock” to “Meet by
            the clock at Rossio.”
          </li>
        </ol>
        <LensTextIllustration frame="result" />
        <p>
          A single line goes at the cursor. With several lines, the first fills an empty paragraph
          and the rest follow below. If the current paragraph already contains text, all scanned
          lines go below it. One undo removes the scan without removing what you typed earlier.
        </p>
      </>
    )
  },
  {
    id: 'if-scan-text-is-missing',
    title: 'If Scan text is missing',
    content: (
      <>
        <p className="mb-4">
          Clear the text selection and check camera access. <strong>Scan text</strong> only appears
          with a cursor on a supported device when camera access isn’t denied or restricted.
        </p>
        <p className="mb-4">
          Use <strong>Scan document</strong> to keep a copy of the page itself. A document scan
          defaults to <strong>Searchable PDF</strong> in <strong>Review scan</strong>. Saving in
          that mode creates a PDF, not editable paragraphs at the cursor.
        </p>
        <p>
          If <strong>Scan document</strong> offers <strong>Choose from Photos</strong>, you can
          select an existing photo instead. In <strong>Review scan</strong>, select{' '}
          <strong>Text only (OCR)</strong>, edit <strong>Recognized text</strong>, then tap{' '}
          <strong>Save</strong>. This reads a photo rather than inserting live camera text.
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
          <a href={`${DOCS_URL}/user-guide/lens#scan-document`}>
            Scan and save a paper document on iPhone or iPad
          </a>
        </li>
        <li>
          <Link to="/features/read-a-pdf-inside-a-note">Read a PDF inside a note on desktop</Link>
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

export function CaptureEditableTextWithLensPage() {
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
      <PageHead page="captureEditableTextWithLens" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/ios-beta">iPhone &amp; iPad</Link>
          </nav>
          <h1>Capture editable text with Lens</h1>
          <p>
            Use Scan text on iPhone or iPad to put words from paper directly into a note, where you
            can edit them. No photo or PDF is attached.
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
