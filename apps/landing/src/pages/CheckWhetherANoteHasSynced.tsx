import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { NoteSyncIllustration } from '@/v2/pages/guides/NoteSyncIllustration'

const syncStates = [
  [
    'Waiting since … / Waiting to send',
    'This device still has changes waiting: note text, details such as tags, or file text that has not been merged yet.'
  ],
  ['Sending', 'A push is in flight. The server has not confirmed it.'],
  [
    'Nothing waiting to send',
    'Nothing is queued, but this device has no recorded confirmation that the server stored the note’s text.'
  ],
  [
    'The server refused the last change',
    'The server rejected a text push. A later edit sent on its own does not repair the refused text.'
  ],
  ['Local only', 'The note is marked local only.'],
  ['Not syncing', 'This device is not syncing the vault.']
]

const sections = [
  {
    id: 'read-the-sync-line',
    title: 'Read the note’s Sync line',
    content: (
      <>
        <p className="mb-4">
          Use a vault with sync set up in MemryNote on desktop. The outline rail appears at medium
          window width or wider. Widen the window if you don’t see it.
        </p>
        <ol>
          <li>Open the note on the desktop where you made the edit.</li>
          <li>
            Hover over the outline rail at the right edge of the note. If the note has no headings,
            hover over the small dot in its place.
          </li>
          <li>
            Read <strong>Sync</strong> below <strong>Created</strong> and <strong>Modified</strong>.{' '}
            <strong>On the server</strong> means no changes are waiting for this note and this
            desktop has a recorded acknowledgement for a push of its text. The time shows when this
            desktop recorded the acknowledgement, not when the server first stored the text. A
            successful resend can update the time even if the server already had the text.
          </li>
        </ol>
        <p>
          Maya edits <strong>Receipt copy</strong> in Harbor Beta so customers know where to find
          Jo. The illustrations show the same edit in two states, not a real transfer.
        </p>
        <NoteSyncIllustration state="waiting" />
        <NoteSyncIllustration state="confirmed" />
      </>
    )
  },
  {
    id: 'read-the-other-states',
    title: 'Read the other states',
    content: (
      <>
        <dl className="space-y-3">
          {syncStates.map(([label, description]) => (
            <div key={label}>
              <dt className="font-semibold">{label}</dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4">
          Note details, such as the title and tags, sync separately. A sync timestamp for those
          details doesn’t confirm a text push.
        </p>
      </>
    )
  },
  {
    id: 'check-another-device',
    title: 'Check another device',
    content: (
      <>
        <ol>
          <li>Open the same vault and note on the receiving device.</li>
          <li>
            Look for the exact new text. In Maya’s example, that’s “Show this to Jo beside the blue
            pickup sign.”
          </li>
        </ol>
        <p>
          The title, an older copy, and <strong>On the server</strong> on the sending device don’t
          tell you whether the receiving device has the edit.
        </p>
      </>
    )
  },
  {
    id: 'find-unsent-changes',
    title: 'Find notes with unsent changes',
    content: (
      <>
        <p className="mb-4">
          The sidebar sync menu and <strong>Settings → Account → Sync</strong> show overall sync
          status. <strong>Last synced</strong> and the pending count don’t confirm a specific note.
        </p>
        <p>
          In <strong>Settings → Account → Sync</strong>, expand{' '}
          <strong>Notes with unsent changes</strong> if it appears. Look for <strong>Text</strong>,{' '}
          <strong>Details</strong>, <strong>File not merged yet</strong>, or{' '}
          <strong>Refused by the server</strong>. The list is hidden when it’s empty. A note missing
          from the list isn’t proof that the server stored its text or another device received it.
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
          <Link to="/features/find-text-in-the-current-note">Find text in the current note</Link>
        </li>
        <li>
          <Link to="/features/restore-an-earlier-version-of-a-note">
            Restore an earlier version of a note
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

export function CheckWhetherANoteHasSyncedPage() {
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
      <PageHead page="checkWhetherANoteHasSynced" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Check whether a note has synced</h1>
          <p>
            Check whether the server stored a note’s text from MemryNote on desktop, then confirm
            the exact edit on the receiving device.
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
