import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { SyncVaultIllustration } from '@/v2/pages/guides/SyncVaultIllustration'

const sections = [
  {
    id: 'before-you-start',
    title: 'Before you start',
    content: (
      <>
        <p className="mb-4">
          Use two computers running MemryNote on macOS, Windows, or Linux. Keep both online for
          setup. You need the same MemryNote account, an active paid sync plan, and the vault
          already syncing on the signed-in computer. Signing in alone does not turn on vault sync.
        </p>
        <p>The illustrations use synthetic data. They do not show a recorded sync session.</p>
      </>
    )
  },
  {
    id: 'link-the-second-computer',
    title: 'Link the second computer',
    content: (
      <>
        <ol>
          <li>
            On the signed-in computer, open <strong>Settings → Account → Devices</strong> and choose{' '}
            <strong>Link new device</strong>.
          </li>
          <li>
            Under <strong>Linking code</strong>, choose <strong>Copy</strong>. Keep the linking
            screen open and keep the code out of messages and screenshots.
          </li>
          <li>
            On the second computer, choose <strong>Sign in</strong> and use the same account. When{' '}
            <strong>Link this device</strong> appears, choose <strong>Link via QR code</strong>. On
            desktop this opens <strong>Enter linking code</strong>.
          </li>
          <li>
            Paste the code into <strong>Linking code</strong> and choose{' '}
            <strong>Link device</strong>. Leave <strong>Waiting for approval</strong> open.
          </li>
          <li>
            On the first computer, look for <strong>New device wants to link</strong>. Compare the{' '}
            <strong>Verification code</strong> on both screens. Choose <strong>Approve</strong> only
            if you started the request and the codes match. Otherwise, choose{' '}
            <strong>Reject</strong>.
          </li>
        </ol>
        <SyncVaultIllustration frame="approval" />
      </>
    )
  },
  {
    id: 'check-a-note-edit',
    title: 'Check that a note edit arrives',
    content: (
      <>
        <ol>
          <li>
            If <strong>Choose what to pull</strong> appears, choose a parent folder and select the
            vault you want to sync, then choose <strong>Pull selected</strong>. Accounts with one
            vault skip this picker.
          </li>
          <li>
            Wait for the initial download to bring in your notes. Open the same account vault on
            both computers, not a new vault with a similar name.
          </li>
          <li>
            On the first computer, add a distinctive line to an existing note. After sync runs, open
            the same note on the second computer and look for the exact line.
          </li>
        </ol>
        <p>
          In <strong>Winter issue</strong>, Maya adds “Move the credit 6 mm away from the gutter.”
          She looks for that line on the travel laptop before Lea reviews the folded proof, without
          copying the file or retyping the line.
        </p>
        <SyncVaultIllustration frame="delivery" />
        <p>
          If the line is missing, check that both computers are online and have the same account
          vault open. Click the cloud in the sidebar footer for sync details, then choose{' '}
          <strong>Sync Now</strong> if it is available. The <strong>Devices</strong> list confirms
          the link, not whether a particular edit arrived.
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
          <a href={`${DOCS_URL}/user-guide/sync/linking-devices`}>Linking another device</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/sync/how-sync-works`}>How sync works</a>
        </li>
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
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

export function SyncAVaultAcrossDevicesPage() {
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
      <PageHead page="syncAVaultAcrossDevices" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Sync a vault across devices</h1>
          <p>Link a second computer to your synced vault, then check that a new edit reaches it.</p>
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
