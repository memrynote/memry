import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const idea = 'Try the empty bench photo for East Quay Library while Lea checks the release.'

const sections = [
  {
    id: 'capture-the-idea',
    title: 'Capture the idea',
    content: (
      <>
        <ol>
          <li>
            With your vault open, click <strong>Inbox</strong> in the sidebar.
          </li>
          <li>
            Click the quick capture field at the top and type your idea. For example: <q>{idea}</q>
          </li>
          <li>
            Press <kbd>Enter</kbd> to save it.
          </li>
        </ol>
        <a
          href="/guides/capture-an-idea-in-the-inbox/capture.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/capture-an-idea-in-the-inbox/capture.webp"
            width="872"
            height="248"
            alt="Maya’s idea for the East Quay Library case study is typed into the Inbox capture field."
          />
        </a>
      </>
    )
  },
  {
    id: 'find-the-idea',
    title: 'Find the saved idea',
    content: (
      <>
        <ol start={4}>
          <li>
            Look under <strong>Today</strong> and click the new item to read it.
          </li>
        </ol>
        <a href="/guides/capture-an-idea-in-the-inbox/saved.webp" className="block cursor-zoom-in">
          <img
            src="/guides/capture-an-idea-in-the-inbox/saved.webp"
            width="872"
            height="248"
            alt="The saved idea is selected under Today, and its full text is open in the detail panel."
          />
        </a>
        <p>
          The idea is an inbox item, not a note in a folder. Maya can leave the photo idea here
          while Lea checks permission for the first photo. There’s no need to pick a folder or turn
          the idea into a task just to keep it.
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
          <a href={`${DOCS_URL}/user-guide/inbox/triage`}>Process your inbox</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/filters`}>Filter inbox items</a>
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
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function CaptureIdeaInInboxPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="captureIdeaInInbox" />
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
          <h1>Capture an idea in the inbox</h1>
          <p>Save a quick thought in MemryNote on desktop before deciding where it belongs.</p>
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
