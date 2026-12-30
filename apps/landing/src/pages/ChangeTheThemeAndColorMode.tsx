import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { ThemeColorModeIllustration } from '@/v2/pages/guides/ThemeColorModeIllustration'

const sections = [
  {
    id: 'open-appearance',
    title: 'Open Appearance',
    content: (
      <ol>
        <li>
          In your desktop vault, click <strong>Settings</strong> in the app rail.
        </li>
        <li>
          Under <strong>Workspace</strong>, select <strong>Appearance</strong>. The{' '}
          <strong>Theme</strong> section contains the <strong>Color mode</strong> previews and the{' '}
          <strong>Theme</strong> picker.
        </li>
      </ol>
    )
  },
  {
    id: 'choose-a-palette-and-a-mode',
    title: 'Choose a palette and a mode',
    content: (
      <>
        <ol>
          <li>
            Open the <strong>Theme</strong> picker and select <strong>Warm</strong> at the bottom of
            the menu. Choose <strong>Memrynote</strong> for the default palette or open{' '}
            <strong>Memrynote themes</strong> for more palettes.
          </li>
          <li>
            In <strong>Color mode</strong>, choose <strong>Light</strong>, the middle preview.{' '}
            <strong>System</strong> follows your computer’s appearance. <strong>Light</strong> and{' '}
            <strong>Dark</strong> stay in the mode you pick.
          </li>
        </ol>
        <ThemeColorModeIllustration frame="picker" />
        <p>
          Choosing a theme clears custom <strong>Background</strong> and <strong>Foreground</strong>{' '}
          colors. If you only want to switch between light and dark, change{' '}
          <strong>Color mode</strong> and leave <strong>Theme</strong> alone.
        </p>
      </>
    )
  },
  {
    id: 'return-to-your-note',
    title: 'Return to your note',
    content: (
      <>
        <p>
          Open your note again. In Maya’s <strong>Winter issue</strong> note, the proof instructions
          are unchanged, but the canvas is now paper-toned. <strong>Warm</strong> and{' '}
          <strong>Memrynote</strong> share the same dark palette, so choose <strong>Light</strong>{' '}
          to see the difference.
        </p>
        <ThemeColorModeIllustration frame="note" />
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
          <a href="https://docs.memrynote.com/user-guide/settings#appearance">
            Settings reference: Appearance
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

export function ChangeTheThemeAndColorModePage() {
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
      <PageHead page="changeTheThemeAndColorMode" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Change the theme and color mode</h1>
          <p>
            Give MemryNote a paper-toned canvas or keep it dark on desktop. <strong>Theme</strong>{' '}
            sets the palette. <strong>Color mode</strong> decides which version of that palette you
            see.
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
