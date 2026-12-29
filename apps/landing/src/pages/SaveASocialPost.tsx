import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrations = {
  'paste-post': {
    title: 'Post URL in the Inbox capture field',
    height: 650,
    compactHeight: 726,
    alt: 'The Inbox capture field contains a synthetic Studio North X status URL. Capture link is beside it.'
  },
  'saved-post': {
    title: 'Saved post link without a preview',
    height: 586,
    compactHeight: 838,
    alt: 'The Social filter shows Tweet by @studionorthdemo. Its detail reads Tweet unavailable and offers Open on x.com without showing a post body.'
  }
}

function SocialPostIllustration({ frame }: { frame: keyof typeof illustrations }) {
  const { title, height, compactHeight, alt } = illustrations[frame]
  const base = `/guides/save-a-social-post/${frame}`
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
    id: 'copy-and-capture-the-post-link',
    title: 'Copy and capture the post link',
    content: (
      <>
        <ol>
          <li>
            Copy the URL of an individual <code>x.com</code> or <code>twitter.com</code> post, not a
            profile or feed. The URL has <code>/status/</code> followed by a numeric post ID. You
            don’t need to connect a social account to MemryNote to save the link.
          </li>
          <li>
            Open a vault in MemryNote desktop and go to <strong>Inbox</strong>. Paste just the URL
            into <strong>Capture input</strong>, the field that reads{' '}
            <strong>Quick capture — paste a link, jot a thought…</strong>. Press <kbd>Enter</kbd> or
            click the button labeled <strong>Capture link</strong>.
          </li>
        </ol>
        <p className="mt-4">
          Maya is collecting references for the Studio North winter issue before Lea checks the
          paper proof. The illustrated URL ending in <code>/status/0</code> is a nonfunctional
          example.
        </p>
        <SocialPostIllustration frame="paste-post" />
      </>
    )
  },
  {
    id: 'find-it-under-social',
    title: 'Find it under Social',
    content: (
      <>
        <ol start={3}>
          <li>
            Open <strong>Filter by type</strong> and select <strong>Social</strong>. Open the saved
            item. Its title can read <strong>Tweet by @…</strong>.
          </li>
          <li>
            If the detail shows <strong>Tweet unavailable</strong>, <strong>Open on x.com</strong>{' '}
            still points to the original URL. The post itself may be private, deleted, or otherwise
            unreachable.
          </li>
        </ol>
        <SocialPostIllustration frame="saved-post" />
        <p>
          This saves the source link. It doesn’t make a permanent copy of the post or its media, and
          it doesn’t import posts from an account or support other social networks.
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
          <Link to="/features/clip-a-web-page-from-your-browser">
            Clip a web page from your browser
          </Link>
        </li>
        <li>
          <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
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

export function SaveASocialPostPage() {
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
      <PageHead page="saveASocialPost" />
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
          <h1>Save a social post</h1>
          <p>Save an individual X post in the desktop Inbox so you can find its source again.</p>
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
