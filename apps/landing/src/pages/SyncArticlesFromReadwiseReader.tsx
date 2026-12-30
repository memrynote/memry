import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { ReadwiseReaderIllustration } from '@/v2/pages/guides/ReadwiseReaderIllustration'

const sections = [
  {
    id: 'enable-reader-documents',
    title: 'Choose what to bring in',
    content: (
      <>
        <p className="mb-4">
          Use the MemryNote desktop that pulls from Readwise. Connect with your personal Readwise
          access token and{' '}
          <a href={`${DOCS_URL}/user-guide/readwise#review-and-import`}>finish the first import</a>.
          You need internet access and a document saved in Reader. This works on every MemryNote
          plan. On iPhone, notes can arrive through Memry sync, but you run the Reader import and
          change its settings on desktop.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Import</strong>. Under <strong>Reading</strong>, select{' '}
            <strong>Readwise</strong>.
          </li>
          <li>
            A large Reader library can add thousands of notes. To bring in your saved documents,
            turn on <strong>Also import saved Reader documents</strong> under{' '}
            <strong>Readwise Reader</strong>. This includes unhighlighted documents in{' '}
            <strong>New</strong>, <strong>Later</strong>, <strong>Shortlist</strong>, and{' '}
            <strong>Archive</strong>. Unsaved <strong>Feed</strong> items are excluded.
          </li>
          <li>
            To keep the article body, turn on <strong>Include full article text</strong> before the
            note is created. Both switches are off by default. Turning on full text does not add it
            to existing notes.
          </li>
        </ol>
        <ReadwiseReaderIllustration frame="settings" />
      </>
    )
  },
  {
    id: 'sync-and-open-the-note',
    title: 'Sync and open the article note',
    content: (
      <>
        <ol start={4}>
          <li>
            To match the example, under <strong>Where notes go</strong> keep <strong>Folder</strong>{' '}
            at <code>/Readwise</code> and <strong>Folder layout</strong> at{' '}
            <strong>By category</strong>. With <strong>One folder</strong>, saved documents go
            directly in the Readwise folder.
          </li>
          <li>
            Under <strong>Sync</strong>, click <strong>Sync now</strong>. With{' '}
            <strong>Frequency</strong> set to <strong>Manual</strong>, start each sync yourself.
          </li>
          <li>
            After the sync finishes, open the note for the article you saved. With the example
            settings, look in <code>Readwise/Reader</code>. Look for the Reader link and, when one
            is available, the source link in the note properties. If Reader supplied the text and
            you enabled it before creation, the article starts below{' '}
            <strong>End of Readwise section</strong>.
          </li>
        </ol>
        <p>
          In this example, Maya saved <strong>A Field Guide to Fold Tests</strong> in{' '}
          <strong>Later</strong> for a Studio North print proof without highlighting it.{' '}
          <strong>Paper Stock Dispatch</strong> stayed in <strong>Feed</strong>, so it does not get
          a note.
        </p>
        <ReadwiseReaderIllustration frame="note" />
      </>
    )
  },
  {
    id: 'what-later-syncs-change',
    title: 'What later syncs change',
    content: (
      <>
        <p className="mb-4">
          MemryNote does not create a second copy or rewrite the article body. If you highlight the
          saved article later, its highlights go into the Readwise section of the same note without
          moving it. Turning off saved documents stops new Reader notes but keeps the ones you
          already have. The integration does not write back to Reader.
        </p>
        <p>
          The first Readwise highlights import creates source notes, not journal entries. If the
          optional daily journal log is on, new highlights arriving on a later sync update the
          journal for the day you made them. An unedited Readwise section counts all highlights from
          that day, including older ones. Saving an unhighlighted Reader article does not add a
          journal entry.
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
          <a href={`${DOCS_URL}/user-guide/readwise#review-and-import`}>
            Review and import Readwise highlights
          </a>
        </li>
        <li>
          <Link to="/features/add-daily-readwise-highlights-to-your-journal">
            Add daily Readwise highlights to your journal
          </Link>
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

export function SyncArticlesFromReadwiseReaderPage() {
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
      <PageHead page="syncArticlesFromReadwiseReader" />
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
          <h1>Sync articles from Readwise Reader</h1>
          <p>
            Bring articles you saved in Reader into your vault as notes, even without highlights.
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
