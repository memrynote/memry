import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const capture = 'Winter proof — scan the QR code on paper at print size.'

const sections = [
  {
    id: 'open-the-item',
    title: 'Open the captured item',
    content: (
      <>
        <ol>
          <li>
            With your vault open in the desktop app, click <strong>Inbox</strong> in the sidebar.
          </li>
          <li>
            Click a pending item in the <strong>Inbox</strong> view to open its detail panel.
          </li>
        </ol>
        <p>
          Read the capture before choosing what to do with it. Maya saved <q>{capture}</q> while
          working on Studio North’s half-page ad. Lea needs to review a paper proof before Maya
          sends the PDF to the printer, so Maya wants the check beside the print brief.
        </p>
        <a href="/guides/process-an-inbox-item/detail.webp" className="block cursor-zoom-in">
          <img
            src="/guides/process-an-inbox-item/detail.webp"
            width="1240"
            height="450"
            alt="The pending Winter proof capture is selected, with its text and the Convert to choices visible in the detail panel."
          />
        </a>
      </>
    )
  },
  {
    id: 'file-it',
    title: 'File it where it belongs',
    content: (
      <>
        <ol start={3}>
          <li>
            Under <strong>Convert to</strong>, leave <strong>Note</strong> selected.
          </li>
          <li>
            In <strong>File to</strong>, search for and choose <strong>Studio North</strong>. Under{' '}
            <strong>Link to note</strong>, find and select the existing{' '}
            <strong>Winter issue</strong> note.
          </li>
          <li>
            Click <strong>File to Studio North</strong> at the bottom of the panel.
          </li>
        </ol>
        <a href="/guides/process-an-inbox-item/filing.webp" className="block cursor-zoom-in">
          <img
            src="/guides/process-an-inbox-item/filing.webp"
            width="370"
            height="240"
            alt="Note is selected, the filing folder is Studio North, and Winter issue is selected under Link to note."
          />
        </a>
        <p>
          The capture leaves the active inbox and becomes its own note in{' '}
          <strong>Studio North</strong>. Open <strong>Winter issue</strong> and follow the new link
          under <strong>Inbox Captures</strong>. The link is optional: you can also open the filed
          note directly from its folder.
        </p>
        <a href="/guides/process-an-inbox-item/result.webp" className="block cursor-zoom-in">
          <img
            src="/guides/process-an-inbox-item/result.webp"
            width="688"
            height="336"
            alt="The Winter issue brief shows a link to the filed proof-check note under Inbox Captures."
          />
        </a>
      </>
    )
  },
  {
    id: 'choose-another-outcome',
    title: 'Choose another outcome',
    content: (
      <>
        <ul>
          <li>
            <strong>Convert</strong> if the capture is work to do, time to block, or something to be
            reminded about. Choose <strong>Task</strong>, <strong>Event</strong>, or{' '}
            <strong>Reminder</strong>, then use <strong>Add task</strong>,{' '}
            <strong>Add event</strong>, or <strong>Set reminder</strong>. Images, PDFs, videos, and
            clips skip that selector and go straight to filing.
          </li>
          <li>
            <strong>Archive</strong> if you want to keep the capture without filing or converting
            it. It moves to <strong>Archived</strong>; open it there and click{' '}
            <strong>Restore</strong> if you need it back in the inbox.
          </li>
          <li>
            <strong>Snooze</strong> from the inbox row if you still need to decide. Pick when the
            item should return.
          </li>
        </ul>
        <p>
          In <strong>Insights</strong>, <strong>Processed</strong> counts items filed or converted
          this week. Archiving removes an item from the active inbox, but it doesn’t create a note
          or count as processed.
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
          <a href={`${DOCS_URL}/user-guide/inbox/filters`}>Filter inbox items</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/snooze-archive`}>Snooze or archive an item</a>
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

export function ProcessInboxItemPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="processInboxItem" />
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
          <h1>Process an inbox item</h1>
          <p>Open a capture in MemryNote on desktop and file it where you’ll look for it next.</p>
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
