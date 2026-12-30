import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { RecoveryAccessIllustration } from '@/v2/pages/guides/RecoveryAccessIllustration'

const recoveryDocs = `${DOCS_URL}/user-guide/sync/recovery-rotation`

const sections = [
  {
    id: 'what-you-need',
    title: 'What you need',
    content: (
      <p>
        On MemryNote desktop, you’ll need access to the email address for your existing account and
        all 24 saved words in order. You can recover data that already synced, not changes that
        existed only on the missing device. Recovery restores access without changing the vault key.{' '}
        <a href={`${recoveryDocs}#known-limitation-the-vault-key-cannot-be-replaced`}>
          Vault key rotation is not supported
        </a>
        .
      </p>
    )
  },
  {
    id: 'restore-access',
    title: 'Restore access on the new computer',
    content: (
      <>
        <ol>
          <li>
            On <strong>Set up Sync</strong>, enter the <strong>Email address</strong> for your
            existing account and choose <strong>Continue</strong>.
          </li>
          <li>
            On <strong>Enter verification code</strong>, enter the code from your email.
          </li>
          <li>
            On <strong>Link this device</strong>, choose <strong>Recovery phrase</strong>.
          </li>
          <li>
            On <strong>Enter your recovery phrase</strong>, enter the 24 words in order and choose{' '}
            <strong>Restore access</strong>. Enter the phrase only in the MemryNote app, never on
            this website or in a message.
          </li>
        </ol>
        <RecoveryAccessIllustration scene="phrase" />
        <p>
          If the phrase is rejected, check the spelling and order against your backup. If the app
          asks you to sign in again, use the same account before retrying.
        </p>
      </>
    )
  },
  {
    id: 'open-a-synced-note',
    title: 'Open a previously synced note',
    content: (
      <>
        <ol>
          <li>
            Open the vault you want. If it’s listed under <strong>In your account</strong> in the
            vault switcher, select it and choose <strong>Download</strong>.
          </li>
          <li>
            Wait for sync, then open a note you know had synced before you lost access. In the
            example, Maya opens <strong>Lisbon Itinerary</strong> and finds the plan to meet at
            Rossio.
          </li>
        </ol>
        <RecoveryAccessIllustration scene="note" />
        <p>Signing in or seeing an empty vault doesn’t confirm that your notes are back.</p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${recoveryDocs}#restoring-with-recovery`}>
            Restoring with Recovery in the docs
          </a>
        </li>
        <li>
          <a href={`${recoveryDocs}#where-to-save-it`}>Where to save your recovery phrase</a>
        </li>
        <li>
          <Link to="/security">How MemryNote protects synced data</Link>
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

export function RecoverAccessWithYourRecoveryPhrasePage() {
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
      <PageHead page="recoverAccessWithYourRecoveryPhrase" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/security">Privacy</Link>
          </nav>
          <h1>Recover access with your recovery phrase</h1>
          <p>
            Use the recovery phrase you saved to open your synced vault on a replacement computer.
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
