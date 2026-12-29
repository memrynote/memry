import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'paste-the-link',
    title: 'Paste the article link',
    content: (
      <>
        <p>
          Open a vault in the desktop app. MemryNote needs to reach the article when you first save
          it. You don’t need a browser extension for this method.
        </p>
        <ol>
          <li>Copy the article’s address from your browser.</li>
          <li>
            Open <strong>Inbox</strong> in MemryNote. Paste the address by itself into the quick
            capture field at the top and press <kbd>Enter</kbd> or click the{' '}
            <strong>Capture link</strong> button.
          </li>
        </ol>
        <p>
          In this example, a short demo article helps you choose between a lower walk and a ridge
          route on a rainy day in Sintra. Copy an address of your own to follow along.
        </p>
      </>
    )
  },
  {
    id: 'check-the-copy',
    title: 'Check that the text came through',
    content: (
      <>
        <ol start={3}>
          <li>
            Open the new Inbox item. The link can appear before its preview or article body is
            ready; MemryNote fetches the page in the background.
          </li>
          <li>
            Look for the article’s paragraphs, headings or lists. In{' '}
            <strong>A rainy day in Sintra</strong>, look for <strong>Choose the lower walk</strong>{' '}
            and scroll down to its checklist. A title and short preview alone don’t mean the article
            was saved.
          </li>
        </ol>
        <a
          href="/guides/save-a-readable-copy-of-an-article/readable-article.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/save-a-readable-copy-of-an-article/readable-article.webp"
            width="366"
            height="475"
            alt="The Inbox detail panel shows the article’s opening paragraph and its Choose the lower walk heading."
          />
        </a>
        <p>
          MemryNote extracts the main text rather than saving a picture of the page. The site’s
          menus aren’t part of the reading copy. You can edit the text in the detail panel before
          filing it.
        </p>
      </>
    )
  },
  {
    id: 'file-it-as-a-note',
    title: 'File the article as a note',
    content: (
      <>
        <ol start={5}>
          <li>
            With <strong>Note</strong> selected under <strong>Convert to</strong>, choose a folder
            under <strong>File to</strong>. For this example, choose <strong>Lisbon</strong>.
          </li>
          <li>
            Click <strong>File to Lisbon</strong>. Open the new note in that folder and check that
            the article body and its source address are both there.
          </li>
        </ol>
        <p>
          Filing moves the item out of the active Inbox. The article text becomes the note body, so
          you can reread it without loading the page again. The note keeps the original address in
          its <strong>source</strong> property.
        </p>
        <a
          href="/guides/save-a-readable-copy-of-an-article/filed-note.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/save-a-readable-copy-of-an-article/filed-note.webp"
            width="680"
            height="704"
            alt="The filed note shows the source address, the article text and its three-item checklist."
          />
        </a>
      </>
    )
  },
  {
    id: 'when-only-a-link-appears',
    title: 'When you only get a link',
    content: (
      <p>
        If the body never appears, open the source to check that the address still works. A sign-in
        wall can prevent MemryNote from fetching the text, even if you’re signed in in your browser.
        If all you have is the preview, treat it as a bookmark rather than a reading copy.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/triage#filing-as-a-note`}>
            File Inbox items as notes
          </a>
        </li>
        <li>
          <Link to="/features/web-clipper">Save from your browser with the Web Clipper</Link>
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function SaveAReadableCopyOfAnArticlePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="saveAReadableCopyOfAnArticle" />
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
          <h1>Save a readable copy of an article</h1>
          <p>
            Paste an article link into your desktop Inbox, check that the text came through, and
            file it as a note that keeps the source address.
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
