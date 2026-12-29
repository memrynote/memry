import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { SplitPanesIllustration } from '@/v2/pages/guides/SplitPanesIllustration'

const sections = [
  {
    id: 'open-to-the-side',
    title: 'Open a note beside the one you’re reading',
    content: (
      <>
        <p className="mb-4">
          Open a vault in MemryNote for macOS, Windows, or Linux. In this Studio North example, Maya
          keeps <strong>Design Principles</strong> visible while she checks the homepage draft
          against Sam’s one-thumb test.
        </p>
        <ol>
          <li>
            Open <strong>Design Principles</strong> in a single pane.
          </li>
          <li>
            In <strong>Collections</strong>, right-click <strong>Homepage Ideas</strong> and choose{' '}
            <strong>Open to the Side</strong>.
          </li>
          <li>
            <strong>Homepage Ideas</strong> opens in the right pane and takes focus.{' '}
            <strong>Design Principles</strong> stays open on the left. If there’s already a pane
            beside the one you’re in, MemryNote uses it instead of adding another split.
          </li>
        </ol>
        <SplitPanesIllustration frame="menu" />
      </>
    )
  },
  {
    id: 'resize-the-panes',
    title: 'Give the draft more room',
    content: (
      <>
        <p>
          Drag the divider toward <strong>Design Principles</strong>. The right pane gets wider, so
          Maya can edit <strong>Homepage Ideas</strong> without losing sight of the test.
        </p>
        <SplitPanesIllustration frame="resized" />
        <p>
          To put an open tab below your work instead, right-click its tab and choose{' '}
          <strong>Split Down</strong>.
        </p>
      </>
    )
  },
  {
    id: 'close-or-restore-the-split',
    title: 'Close or restore the split',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          Close the <strong>Homepage Ideas</strong> tab. If it’s the pane’s only tab, the right pane
          closes and <strong>Design Principles</strong> stays open. To close the focused split pane
          from inside MemryNote, the default shortcut is <kbd>⌘</kbd> + <kbd>⌥</kbd> + <kbd>W</kbd>{' '}
          on macOS or <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>W</kbd> on Windows and Linux.
        </li>
        <li>
          To keep the split, leave both notes open. In{' '}
          <strong>Settings → General → Startup &amp; windows</strong>, turn on{' '}
          <strong>Restore tabs on start</strong>. When you reopen MemryNote, both tabs come back in
          their panes at the saved widths.
        </li>
      </ul>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/manage-and-pin-tabs">Manage and pin tabs</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tabs-split-view#split-view`}>Tabs &amp; Split View</a>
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

export function WorkInSplitPanesPage() {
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
      <PageHead page="workInSplitPanes" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Work in split panes</h1>
          <p>Keep a reference visible while you work on another note in the desktop app.</p>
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
