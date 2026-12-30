import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const captureTitle = 'Try shelf names on the Tide Books map'
const mediaRoot = '/guides/archive-a-capture'

const sections = [
  {
    id: 'archive-the-capture',
    title: 'Archive the capture',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the MemryNote desktop app, then click <strong>Inbox</strong> in the
            sidebar.
          </li>
          <li>
            In the <strong>Inbox</strong> tab, click the capture you want to set aside. In this
            example, open <strong>{captureTitle}</strong>.
          </li>
          <li>
            Click <strong>Archive</strong> at the bottom of the detail panel. The capture leaves the
            active list.
          </li>
        </ol>
        <p>
          Maya’s Tide Books brief uses aisle numbers because shelf names change. She can clear the
          earlier shelf-name idea from her Inbox without losing the reasoning behind it.
        </p>
        <a href={`${mediaRoot}/archive.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/archive.webp`}
            width="858"
            height="484"
            alt="The Tide Books shelf-name idea is open in Inbox, with Archive and File in the detail footer."
          />
        </a>
      </>
    )
  },
  {
    id: 'find-it-in-archived',
    title: 'Find it in Archived',
    content: (
      <>
        <ol start={4}>
          <li>
            Click the <strong>Archived</strong> tab at the top of Inbox.
          </li>
          <li>Open the same capture. Its original text is still there.</li>
        </ol>
        <a href={`${mediaRoot}/archived.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/archived.webp`}
            width="858"
            height="242"
            alt="Archived is selected, and the reopened Tide Books capture still shows the original text about the shelf labels."
          />
        </a>
        <p>
          <strong>Archive</strong> keeps the capture as an Inbox item. <strong>File</strong> a text
          capture if you want it as a note in a folder. <strong>Delete</strong> is for permanently
          removing the capture, not for clearing your active list.
        </p>
      </>
    )
  },
  {
    id: 'restore-the-capture',
    title: 'Restore the capture',
    content: (
      <ol start={6}>
        <li>
          If you need to act on it again, open the capture in <strong>Archived</strong> and click{' '}
          <strong>Restore</strong> at the bottom of the detail panel.
        </li>
        <li>
          Return to the <strong>Inbox</strong> tab. The capture is back in the active list.
        </li>
      </ol>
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
          <Link to="/features/process-an-inbox-item">Process an inbox item</Link>
        </li>
        <li>
          <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/snooze-archive#snooze`}>
            Snooze a capture until later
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

export function ArchiveACapturePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="archiveACapture" />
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
          <h1>Archive a capture</h1>
          <p>Clear a finished capture from your desktop Inbox without deleting it.</p>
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
