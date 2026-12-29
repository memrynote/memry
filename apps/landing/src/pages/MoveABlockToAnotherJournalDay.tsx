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
    id: 'open-the-block-menu',
    title: 'Open the block menu',
    content: (
      <>
        <p>
          Maya used her <strong>December 16, 2026</strong> Journal entry to track the red half-page
          proof for Studio North’s <strong>Winter issue</strong>. Lea Park needs the folded sheet
          before it goes to press. Maya will have the paper proof to hand on{' '}
          <strong>December 18</strong>, so that’s when she’ll scan its square code.
        </p>
        <ol>
          <li>
            With <strong>Journal</strong> enabled in MemryNote on desktop, open it and go to the day
            that has the block. For Maya, that’s <strong>December 16, 2026</strong>.
          </li>
          <li>
            Point to the block, <strong>Scan the square code on the folded red proof</strong>. Click
            the six-dot <strong>Open block menu</strong> button beside it and choose{' '}
            <strong>Move to journal day…</strong>.
          </li>
        </ol>
        <a
          href="/guides/move-a-block-to-another-journal-day/menu.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/move-a-block-to-another-journal-day/menu.webp"
            width="740"
            height="732"
            alt="The December 16 entry shows the red proof checklist item. Its block menu lists Move to journal day… below Move to…."
          />
        </a>
        <p>
          The same menu works in a note. You can’t use it on blocks that contain an image or file.
        </p>
      </>
    )
  },
  {
    id: 'choose-the-destination',
    title: 'Choose the destination date',
    content: (
      <>
        <ol start={3}>
          <li>
            In the calendar, select <strong>December 18, 2026</strong>, then click{' '}
            <strong>Move</strong>. You can’t move a block to the day it’s already on.
          </li>
        </ol>
        <a
          href="/guides/move-a-block-to-another-journal-day/pick.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/move-a-block-to-another-journal-day/pick.webp"
            width="740"
            height="815"
            alt="The Move to journal day calendar sits below the checklist item on December 16, with December 18 selected and Move ready."
          />
        </a>
        <p>
          For a relative date, click <strong>Today</strong>, <strong>Tomorrow</strong>, or{' '}
          <strong>Next week</strong> to move the block immediately. <strong>Next week</strong> means
          seven days from today, not seven days from the source entry.
        </p>
      </>
    )
  },
  {
    id: 'check-both-days',
    title: 'Check both days',
    content: (
      <>
        <ol start={4}>
          <li>
            Wait for <strong>Moved to Fri, Dec 18</strong>. The checklist item disappears from{' '}
            <strong>December 16</strong>. The rest of that entry stays put.
          </li>
          <li>
            Open <strong>December 18</strong> in <strong>Journal</strong>. The unchecked item and
            its nested instruction, “Use the paper proof, not the monitor,” are below the existing
            entry.
          </li>
        </ol>
        <a
          href="/guides/move-a-block-to-another-journal-day/source-after.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/move-a-block-to-another-journal-day/source-after.webp"
            width="740"
            height="320"
            alt="Reopened December 16 entry shows the moodboard and gutter notes without the checklist item."
          />
        </a>
        <a
          href="/guides/move-a-block-to-another-journal-day/destination-after.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/move-a-block-to-another-journal-day/destination-after.webp"
            width="740"
            height="661"
            alt="Reopened December 18 entry shows one unchecked red proof checklist item and its indented instruction after the original entry."
          />
        </a>
        <p>
          If the destination doesn’t have an entry yet, MemryNote creates it and puts the block
          below any Journal template for that day.
        </p>
        <p>
          Keep the source open and leave the block unchanged until the move finishes. If the write
          to the destination fails, the original stays in place. If you edit the block or close its
          editor before the move can remove it, MemryNote may leave it in both places and show a
          warning.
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
          <Link to="/features/write-a-daily-journal-entry">Write a daily journal entry</Link>
        </li>
        <li>
          <Link to="/features/move-blocks-within-a-note">Move blocks within a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/journal/templates-settings`}>Set up Journal templates</a>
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

export function MoveABlockToAnotherJournalDayPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="moveABlockToAnotherJournalDay" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/journal">Journal</Link>
          </nav>
          <h1>Move a block to another journal day</h1>
          <p>
            Move an unfinished checklist item or another block to the end of a different Journal
            entry in MemryNote on desktop.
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
