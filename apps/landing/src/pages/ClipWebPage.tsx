import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrations = {
  'clip-preview': {
    title: 'Article ready to send',
    height: 1058,
    compactHeight: 1156,
    alt: 'The Web Clipper popup shows the North Pier ferry tickets page with Content expanded, Inbox as the destination, and Send to memrynote.'
  },
  'saved-clip': {
    title: 'Article in the desktop Inbox',
    height: 552,
    compactHeight: 848,
    alt: 'North Pier ferry tickets is selected under Links in the desktop Inbox. The detail shows the source domain and the saved ticket text.'
  }
}

function WebClipIllustration({ frame }: { frame: keyof typeof illustrations }) {
  const { title, height, compactHeight, alt } = illustrations[frame]
  const base = `/guides/clip-a-web-page-from-your-browser/${frame}`
  return (
    <figure aria-label={title} className="my-6">
      <a href={`${base}.webp`} className="block cursor-zoom-in">
        <picture className="block">
          <source
            media="(max-width: 679px)"
            srcSet={`${base}-compact.webp`}
            width="712"
            height={compactHeight}
          />
          <img src={`${base}.webp`} width="1328" height={height} alt={alt} className="!my-0" />
        </picture>
      </a>
      <figcaption className="mt-2 text-sm">Illustration · synthetic data</figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'before-you-clip',
    title: 'Before you clip',
    content: (
      <p>
        Add <strong>Memrynote Web Clipper</strong> to Chrome or Firefox (140 or later for Firefox).
        Open MemryNote on the same computer and open your vault. This guide uses a regular article
        page and saves it to the desktop Inbox.
      </p>
    )
  },
  {
    id: 'review-and-send-the-page',
    title: 'Review and send the page',
    content: (
      <>
        <ol>
          <li>
            Open the page you want to save, then open <strong>Memrynote Web Clipper</strong> from
            the browser toolbar. Maya is saving <strong>North Pier ferry tickets</strong> for her
            Harbor Beta checkout review.
          </li>
          <li>
            Check the title. If <strong>Content</strong> appears, expand it to review the extracted
            text. If the popup says{' '}
            <strong>Couldn&apos;t read the article — saving the link and title.</strong>, expect the
            title and source link, not the article body. Edit the title or choose{' '}
            <strong>Add tag…</strong> if you want. If you see the <strong>Save to</strong> picker,
            leave it on <strong>Inbox</strong>.
          </li>
          <li>
            Click <strong>Send to memrynote</strong>. If Firefox asks to let the extension connect
            to the desktop app on your computer, allow it to continue. If MemryNote shows{' '}
            <strong>Pair browser extension</strong>, choose <strong>Allow</strong> to pair. If you
            choose <strong>Deny</strong> and the popup stays open, click <strong>Try again</strong>,
            then <strong>Send to memrynote</strong> to ask again.
          </li>
        </ol>
        <WebClipIllustration frame="clip-preview" />
      </>
    )
  },
  {
    id: 'find-it-in-the-inbox',
    title: 'Find it in the desktop Inbox',
    content: (
      <>
        <ol start={4}>
          <li>
            If the popup stays open, it briefly shows <strong>Sent ✓</strong> after a successful
            send to the default destination. Open the desktop <strong>Inbox</strong> and select the
            item with the title you sent. To narrow the list, choose{' '}
            <strong>Filter by type → Links</strong>, not <strong>Clips</strong>.
          </li>
          <li>
            Check the source and the saved text. In Maya’s example, the item shows the ferry page’s
            source domain and the paragraph about day passes.
          </li>
        </ol>
        <WebClipIllustration frame="saved-clip" />
        <p>
          <strong>Saved offline</strong> means the page is queued rather than delivered. Open
          MemryNote and a vault, then check the Inbox.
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
          <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
        </li>
        <li>
          <Link to="/features/save-a-readable-copy-of-an-article">
            Save a readable copy of an article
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

export function ClipWebPageGuide() {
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
      <PageHead page="clipAWebPageFromYourBrowser" />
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
          <h1>Clip a web page from your browser</h1>
          <p>Send the readable text of a web page to the MemryNote desktop Inbox.</p>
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
