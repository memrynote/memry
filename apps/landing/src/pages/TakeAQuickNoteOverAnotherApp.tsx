import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrations = {
  'sticky-draft': {
    title: 'Sticky draft over a Lisbon itinerary',
    alt: 'Over the Lisbon Itinerary, Sticky has Note selected and shows the draft Sintra rain route, with Saved at the top and Send below the text.'
  },
  'sticky-saved': {
    title: 'Sticky note send confirmation',
    alt: 'Over the same itinerary, Sticky says Saved to the Sticky folder and shows Sintra rain route with Open and Undo.'
  }
}

function StickyIllustration({ frame }: { frame: keyof typeof illustrations }) {
  const { title, alt } = illustrations[frame]
  const base = `/guides/take-a-quick-note-over-another-app/${frame}`
  return (
    <figure aria-label={title} className="my-6">
      <a href={`${base}.webp`} className="block cursor-zoom-in">
        <picture className="block">
          <source
            media="(max-width: 679px)"
            srcSet={`${base}-compact.webp`}
            width="712"
            height="614"
          />
          <img src={`${base}.webp`} width="1328" height="670" alt={alt} className="!my-0" />
        </picture>
      </a>
      <figcaption className="mt-2 text-sm">Illustration · synthetic data</figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'open-sticky',
    title: 'Open Sticky and write a draft',
    content: (
      <>
        <ol>
          <li>Open the destination vault in MemryNote and leave the desktop app running.</li>
          <li>
            While another app is in front, press{' '}
            <span className="whitespace-nowrap">
              <kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd>
            </span>{' '}
            on Mac or{' '}
            <span className="whitespace-nowrap">
              <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd>
            </span>{' '}
            on Windows or Linux. Sticky opens near your pointer. It shows your latest unsent draft
            if you have one.
          </li>
          <li>
            Choose <strong>Note</strong>. Type a short title on the first line and the note text
            below it.
          </li>
        </ol>
        <p className="mt-4">
          Maya writes <strong>Sintra rain route</strong> while reading her Lisbon itinerary. On the
          next line she writes: “Meet by the Rossio clock. If the ridge disappears, take the inland
          loop.”
        </p>
        <StickyIllustration frame="sticky-draft" />
        <p>
          <strong>Saved</strong> means Sticky saved a draft, not a note. To tuck it away without
          sending, press <kbd>Esc</kbd> while Sticky is focused. To start a fresh draft, choose{' '}
          <strong>New sticky</strong> from the edge tab.
        </p>
        <p className="mt-3">
          Sticky has its own system-wide shortcut, separate from Quick Capture. If the shortcut
          doesn’t open Sticky, find <strong>Sticky</strong> under <strong>System-wide</strong> in
          the <strong>Shortcuts</strong> section of <strong>Settings</strong>. On Windows and Linux,
          closing the last window quits the app unless <strong>Minimize to Tray</strong> is on and a
          system tray is available.
        </p>
      </>
    )
  },
  {
    id: 'send-the-note',
    title: 'Send the note to your vault',
    content: (
      <>
        <ol start={4}>
          <li>
            Click <strong>Send</strong>. While Sticky is focused, you can also press{' '}
            <span className="whitespace-nowrap">
              <kbd>Cmd</kbd> + <kbd>Enter</kbd>
            </span>{' '}
            on Mac or{' '}
            <span className="whitespace-nowrap">
              <kbd>Ctrl</kbd> + <kbd>Enter</kbd>
            </span>{' '}
            on Windows or Linux.
          </li>
          <li>
            Look for <strong>Saved to the Sticky folder</strong>. Choose <strong>Open</strong> in
            the confirmation to see the note in the main window. You can also find it later in the
            vault’s <strong>Sticky</strong> folder.
          </li>
        </ol>
        <StickyIllustration frame="sticky-saved" />
        <p>
          Sticky saves text. To save a link with a preview, a file, or a voice memo to the Inbox,
          use Quick Capture instead.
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
          <Link to="/features/capture-an-idea-in-the-inbox">Capture an idea in the inbox</Link>
        </li>
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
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

export function TakeAQuickNoteOverAnotherAppPage() {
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
      <PageHead page="takeAQuickNoteOverAnotherApp" />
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
          <h1>Take a quick note over another app</h1>
          <p>
            Open Sticky while another app is in front, then send a plain-text note to your vault.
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
