import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { RecoveryPhraseIllustration } from '@/v2/pages/guides/RecoveryPhraseIllustration'

const sections = [
  {
    id: 'save-phrase',
    title: 'Save all 24 words before continuing',
    content: (
      <>
        <p className="mb-4">
          This guide starts at <strong>Save your recovery phrase</strong> when you first set up paid
          sync in the desktop app on Mac, Windows or Linux. You don’t need a recovery phrase for a
          vault you only use locally.
        </p>
        <ol>
          <li>
            Save all 24 words in the numbered order shown. Use a trusted password manager or write
            them down and store the paper somewhere safe. Pick a place you can still reach if you
            lose this computer.
          </li>
          <li>Compare each word in your copy with the screen. Check the spelling and the order.</li>
          <li>
            Choose <strong>I've saved my recovery phrase</strong>. Don’t count on finding the phrase
            again in Settings after setup.
          </li>
        </ol>
        <RecoveryPhraseIllustration frame="save" />
        <p>
          Don’t put the phrase in the vault it protects, email it to yourself or take a screenshot
          that might sync. <strong>Download</strong> saves a plain-text file, not a protected
          backup.
        </p>
      </>
    )
  },
  {
    id: 'confirm-phrase',
    title: 'Check your saved copy',
    content: (
      <>
        <ol>
          <li>
            On <strong>Confirm your recovery phrase</strong>, look up the three requested positions
            in your saved copy.
          </li>
          <li>
            Enter the word at each position and choose <strong>Verify</strong>. If you need to check
            the display again before finishing setup, choose <strong>Back</strong>.
          </li>
        </ol>
        <RecoveryPhraseIllustration frame="confirm" />
        <p>
          When the entries match, setup can continue.{' '}
          <strong>Verify doesn’t back up your phrase.</strong> It checks only those three entries,
          not where you stored the copy or whether you can reach it later.
        </p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related reading',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/security">How MemryNote protects your data</Link>
        </li>
        <li>
          <Link to="/encrypted-notes-app">How encrypted notes and sync work</Link>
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

export function BackUpYourRecoveryPhrasePage() {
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
      <PageHead page="backUpYourRecoveryPhrase" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/security">Security</Link>
          </nav>
          <h1>Back up your recovery phrase</h1>
          <p>
            Save your 24 words during desktop sync setup and keep a copy you can reach without this
            computer.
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
