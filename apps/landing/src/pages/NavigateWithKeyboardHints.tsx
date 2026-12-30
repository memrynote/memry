import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { KeyboardHintsIllustration } from '@/v2/pages/guides/KeyboardHintsIllustration'

const sections = [
  {
    id: 'turn-on-hints',
    title: 'Turn on hints',
    content: (
      <>
        <p className="mb-4">
          In the MemryNote desktop app, open two notes as tabs. For this example, open{' '}
          <strong>Lisbon by tram</strong>. In <strong>Collections</strong>, right-click{' '}
          <strong>Lisbon Itinerary</strong> and choose <strong>Open in New Tab</strong>. Return to{' '}
          <strong>Lisbon by tram</strong>.
        </p>
        <p>
          Press <kbd>F</kbd> while focus is outside the editor and other text fields. If focus is
          still in a text field, press <kbd>Option</kbd> + <kbd>F</kbd> on macOS or <kbd>Alt</kbd> +{' '}
          <kbd>F</kbd> on Windows or Linux. Look for amber letter badges and the{' '}
          <strong>HINT</strong> indicator.
        </p>
        <KeyboardHintsIllustration hintsVisible />
      </>
    )
  },
  {
    id: 'pick-a-target',
    title: 'Pick a target',
    content: (
      <>
        <ol>
          <li>
            Find the badge on the <strong>Lisbon Itinerary</strong> tab and type the letters it
            shows, one at a time. Use the code on your screen: the letters depend on which controls
            are visible. A partial code dims badges that don’t match.
          </li>
          <li>
            Finish the code. The itinerary tab opens and the hints disappear. You don’t need to
            press <kbd>Enter</kbd>.
          </li>
        </ol>
        <KeyboardHintsIllustration hintsVisible={false} />
      </>
    )
  },
  {
    id: 'back-up-or-exit',
    title: 'Back up or exit',
    content: (
      <ul className="space-y-2">
        <li>
          Press <kbd>Backspace</kbd> to erase the last letter you typed. Hint Mode ignores letters
          that match none of the remaining badges.
        </li>
        <li>
          Press <kbd>Esc</kbd> to dismiss the hints without opening a target.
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
          <Link to="/features/run-a-command-from-the-palette">Run a command from the palette</Link>
        </li>
        <li>
          <a href="https://docs.memrynote.com/user-guide/keyboard-shortcuts#hint-mode">
            Hint Mode shortcuts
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

export function NavigateWithKeyboardHintsPage() {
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
      <PageHead page="navigateWithKeyboardHints" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Navigate with keyboard hints</h1>
          <p>
            Use the letter badges in MemryNote on desktop to switch tabs without reaching for the
            mouse.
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
