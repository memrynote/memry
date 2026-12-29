import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-separate-tabs',
    title: 'Open notes in separate tabs',
    content: (
      <>
        <p>
          Maya is reviewing what North Pier Ferry riders see after paying. She keeps the test in{' '}
          <strong>Checkout review</strong> open beside <strong>Payment states</strong> and uses the
          Oak Bakery example in <strong>Receipt copy</strong> as a wording reference.
        </p>
        <ol>
          <li>Open your vault and a note in the desktop app.</li>
          <li>
            In <strong>Collections</strong>, right-click another note and choose{' '}
            <strong>Open in New Tab</strong>. Repeat for each reference you want to keep open.
          </li>
          <li>Click a tab at the top of the window to switch to that note.</li>
        </ol>
      </>
    ),
    still: {
      file: 'open-tabs.webp',
      alt: 'Checkout review, Receipt copy, and Payment states are open in separate tabs. The North Pier Ferry test is visible in Checkout review.'
    }
  },
  {
    id: 'pin-and-unpin',
    title: 'Pin a reference, then unpin it when you’re done',
    content: (
      <ol>
        <li>
          Right-click the <strong>Receipt copy</strong> tab and choose <strong>Pin Tab</strong>. The
          tab moves to the front of the bar and shows just its receipt icon.
        </li>
        <li>Click the icon to read the original note.</li>
        <li>
          To return it to a regular tab, right-click its icon and choose <strong>Unpin Tab</strong>.
          The note stays open and the tab shows its title again.
        </li>
      </ol>
    ),
    still: {
      file: 'receipt-pinned.webp',
      alt: 'Receipt copy is an icon-only tab at the start of the bar, before Checkout review and Payment states.'
    }
  },
  {
    id: 'close-and-restore-tabs',
    title: 'Close tabs you no longer need and resume later',
    content: (
      <>
        <ol>
          <li>
            Right-click <strong>Receipt copy</strong> and choose <strong>Pin Tab</strong> again.
          </li>
          <li>
            Right-click <strong>Checkout review</strong> and choose{' '}
            <strong>Close to the Right</strong>. This closes the <strong>Payment states</strong> tab
            on its right, leaving the review and receipt open.
          </li>
          <li>
            In <strong>Settings → General</strong>, leave <strong>Restore tabs on start</strong> on
            if you want to resume where you left off.
          </li>
          <li>
            Select the pinned receipt before quitting. When Maya reopens the app, the receipt is
            still pinned and selected, <strong>Checkout review</strong> is beside it, and{' '}
            <strong>Payment states</strong> stays closed.
          </li>
        </ol>
        <p>
          Pinning, unpinning, and closing tabs change your workspace, not the notes in your vault. A
          pin doesn’t lock the note or add a sidebar bookmark.
        </p>
      </>
    ),
    still: {
      file: 'restored.webp',
      alt: 'After relaunch, the pinned Receipt copy is selected beside Checkout review. The receipt says Paid and gives a 10:30 pickup time.'
    }
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/bookmark-frequently-used-items">Bookmark frequently used items</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tabs-split-view#split-view`}>Work in split panes</a>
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function ManageAndPinTabsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="manageAndPinTabs" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
            </nav>
            <h1>Manage and pin tabs</h1>
            <p>
              Keep a reference at the front of your desktop tab bar, close tabs you’re done with,
              and pick up where you left off after quitting.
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
            {sections.map(({ id, title, content, still }) => (
              <section key={id} id={id}>
                <h2>{title}</h2>
                {content}
                {still && (
                  <a
                    href={`/guides/manage-and-pin-tabs/${still.file}`}
                    className="block cursor-zoom-in"
                  >
                    <img
                      src={`/guides/manage-and-pin-tabs/${still.file}`}
                      width="1180"
                      height="596"
                      alt={still.alt}
                    />
                  </a>
                )}
              </section>
            ))}
          </div>
        </article>
        <V2Footer />
      </div>
    </>
  )
}
