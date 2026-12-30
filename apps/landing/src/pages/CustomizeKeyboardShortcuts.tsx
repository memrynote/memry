import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { KeyboardShortcutsIllustration } from '@/v2/pages/guides/KeyboardShortcutsIllustration'

const sections = [
  {
    id: 'set-a-new-shortcut',
    title: 'Set a new shortcut',
    content: (
      <>
        <p className="mb-4">
          Open the vault you want to customize in MemryNote on macOS, Windows, or Linux. In-app
          bindings are saved per vault. Maya gives <strong>Toggle Sidebar</strong> its own keys so
          she can make more room for <strong>Checkout review</strong> without changing{' '}
          <strong>Bold</strong>.
        </p>
        <ol>
          <li>
            In <strong>Settings</strong>, choose <strong>Shortcuts</strong> under{' '}
            <strong>Workspace</strong>. The page is titled <strong>Keyboard Shortcuts</strong>.
          </li>
          <li>
            Select <strong>View</strong>. In <strong>Search shortcuts...</strong>, type{' '}
            <strong>Toggle Sidebar</strong>.
          </li>
          <li>
            Click the existing key combination. When the row says <strong>Press shortcut…</strong>,
            press the new keys. Maya uses <kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd> on a Mac.
            On Windows and Linux, the example is <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd>.
            If <strong>Conflicts with:</strong> appears, try a different combination. Press{' '}
            <kbd>Esc</kbd> to cancel recording.
          </li>
        </ol>
        <KeyboardShortcutsIllustration frame="recording" />
        <ol start={4}>
          <li>
            The new keys appear on the row. There’s no separate Save button or restart. Choose{' '}
            <strong>Back to app</strong> in the Settings sidebar, move focus out of the editor, and
            press your new combination. The sidebar hides. Press it again to bring it back.
          </li>
        </ol>
        <KeyboardShortcutsIllustration frame="saved" />
      </>
    )
  },
  {
    id: 'restore-a-shortcut',
    title: 'Restore a shortcut',
    content: (
      <>
        <p>
          Use <strong>Reset to default</strong> (the undo icon next to the changed keys) to restore
          just that command. <strong>Reset all to defaults</strong> appears when an in-app shortcut
          has been changed. It also resets saved system-wide bindings, but leaves{' '}
          <strong>New note in folder</strong> shortcuts in place.
        </p>
        <p className="mt-3">
          The <strong>Editor</strong> rows, such as <strong>Bold</strong>, are listed for reference.
          You can’t reassign them here.
        </p>
      </>
    )
  },
  {
    id: 'in-app-and-system-wide',
    title: 'In-app and system-wide shortcuts',
    content: (
      <>
        <p>
          <strong>Toggle Sidebar</strong> acts inside MemryNote. Select <strong>All</strong> to see
          the separate <strong>System-wide</strong> group. <strong>Global capture</strong> opens
          quick capture from another app. <strong>Sticky</strong> opens the sticky from another app
          while MemryNote is running with a vault open.
        </p>
        <p className="mt-3">
          <strong>Click to set</strong> means there’s no custom binding on that row.{' '}
          <strong>Active</strong> means MemryNote registered the binding. If the row says the
          combination is in use or can’t be used as a global shortcut, pick another one. The
          built-in quick capture shortcut can still be available without a custom binding.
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
          <Link to="/features/run-a-command-from-the-palette">Run a command from the palette</Link>
        </li>
        <li>
          <Link to="/features/take-a-quick-note-over-another-app">
            Take a quick note over another app
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/keyboard-shortcuts`}>Keyboard shortcut reference</a>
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

export function CustomizeKeyboardShortcutsPage() {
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
      <PageHead page="customizeKeyboardShortcuts" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide keyboard-shortcuts-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Customize keyboard shortcuts</h1>
          <p>Give an in-app command its own keys without changing your editor shortcuts.</p>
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
