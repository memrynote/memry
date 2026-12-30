import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { DeviceLinkIllustration } from '@/v2/pages/guides/DeviceLinkIllustration'

const sections = [
  {
    id: 'what-you-need',
    title: 'What you need',
    content: (
      <p>
        You need a sync plan, an internet connection on both devices, and a computer where MemryNote
        is already unlocked and syncing the vault. Use an iPhone that can give MemryNote camera
        access. Sign in on the iPhone with the same email address you use on the computer.
      </p>
    )
  },
  {
    id: 'show-and-scan',
    title: 'Show and scan the QR code',
    content: (
      <>
        <ol>
          <li>
            On the computer, open <strong>Settings → Account</strong>. Under{' '}
            <strong>Devices</strong>, choose <strong>Link new device</strong>. Keep the QR code
            open.
          </li>
          <li>
            On the iPhone, choose <strong>Scan another device</strong> on{' '}
            <strong>Unlock your vault</strong>.
          </li>
          <li>
            On <strong>Unlock with a nearby device</strong>, tap <strong>Scan the code</strong>.
            Allow camera access if prompted, then point the camera at the QR code on the computer.
          </li>
        </ol>
        <DeviceLinkIllustration frame="scan" />
      </>
    )
  },
  {
    id: 'compare-and-approve',
    title: 'Compare the codes and approve',
    content: (
      <>
        <ol start={4}>
          <li>
            On the iPhone, look for <strong>Check these match</strong>. Compare the six digits with
            the <strong>Verification code</strong> in <strong>New device wants to link</strong> on
            your computer.
          </li>
          <li>
            If you started the request and both codes match, click <strong>Approve</strong> on the
            computer. If the codes differ or you didn’t start the request, click{' '}
            <strong>Reject</strong>.
          </li>
          <li>
            After approval, the iPhone looks up your vaults. If you see{' '}
            <strong>Choose a vault</strong>, tap the synced vault you want. If there’s only one
            vault, it opens automatically. Let it sync, then open a note you already know. For
            example, Maya opens <strong>Receipt copy</strong> in <strong>Harbor</strong> before
            visiting Oak Bakery. You can also check that the iPhone appears under{' '}
            <strong>Devices</strong> on the computer.
          </li>
        </ol>
        <DeviceLinkIllustration frame="approve" />
      </>
    )
  },
  {
    id: 'if-you-cant-scan',
    title: 'If you can’t scan',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          <strong>Camera unavailable:</strong> Copy the computer’s <strong>Linking code</strong> and
          paste it on the iPhone instead. Still compare the six digits before approving.
        </li>
        <li>
          <strong>Linking a new computer:</strong> <strong>Link via QR code</strong> opens{' '}
          <strong>Enter linking code</strong>, not a camera view. Paste the linking code there.
        </li>
        <li>
          <strong>Code expired:</strong> On <strong>That code has expired</strong> on the iPhone,
          tap <strong>Start again</strong>. On the unlocked computer, choose{' '}
          <strong>Generate new code</strong>, then tap <strong>Scan the code</strong> on the iPhone
          and scan the new QR code. Keep the QR code, linking code, and verification digits out of
          screenshots and messages.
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
          <Link to="/ios-beta">MemryNote for iPhone</Link>
        </li>
        <li>
          <Link to="/security">How encrypted sync works</Link>
        </li>
        <li>
          <Link to="/pricing">Compare sync plans</Link>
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

export function LinkANewDeviceWithAQRCodePage() {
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
      <PageHead page="linkNewDeviceWithQrCode" />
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
          <h1>Link a new device with a QR code</h1>
          <p>Scan a code from your unlocked computer to open your synced vault on an iPhone.</p>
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
