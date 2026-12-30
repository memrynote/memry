import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { VaultDownloadIllustration } from '@/v2/pages/guides/VaultDownloadIllustration'

const sections = [
  {
    id: 'choose-which-vault-opens',
    title: 'Choose which vault opens',
    content: (
      <>
        <p className="mb-4">
          Use MemryNote on macOS, Windows, or Linux with a sync plan and at least two vaults in your
          account. If a local vault is already open when you link this computer, look for{' '}
          <strong>Choose what to pull</strong> after the other device approves the link. An account
          with one vault skips this step.
        </p>
        <ol>
          <li>
            Under <strong>Store vaults in folder</strong>, click <strong>Choose folder</strong> and
            pick a folder MemryNote can write to.
          </li>
          <li>
            Check the vaults you want. The first checked row in list order shows{' '}
            <strong>Opens now</strong>, regardless of which row you clicked first. On this screen,
            rows show item counts and creation dates instead of vault names.
          </li>
          <li>
            Click <strong>Pull selected</strong>. MemryNote opens the first checked vault and starts
            syncing it. After sync, open a note you expect to find there.
          </li>
        </ol>
        <VaultDownloadIllustration frame="choice" />
        <p>
          Maya needs <strong>Studio North</strong> for a client review. She leaves the{' '}
          <strong>Harbor</strong> row unchecked, so Studio North is the first checked vault. After
          sync, she looks for <strong>Website Redesign Brief</strong>. The checked{' '}
          <strong>Lisbon</strong> row says <strong>Added, opens when you switch to it</strong>. That
          label does not mean Lisbon has downloaded.
        </p>
        <p className="mt-4">
          If the pull reports a folder error, choose a different folder and try{' '}
          <strong>Pull selected</strong> again.
        </p>
      </>
    )
  },
  {
    id: 'choose-one-vault-in-first-run-setup',
    title: 'Choose one vault in first-run setup',
    content: (
      <p>
        If there’s no vault open and you start with <strong>Open from Memrynote Sync</strong>, setup
        uses <strong>Choose a vault</strong> instead. Pick one vault, set{' '}
        <strong>Download to</strong> if asked, then click <strong>Open vault</strong>. The other
        vaults stay in your account.
      </p>
    )
  },
  {
    id: 'download-another-vault-later',
    title: 'Download another vault later',
    content: (
      <>
        <ol>
          <li>
            Open the vault switcher and look under <strong>In your account</strong>. Vaults you did
            not check are still in your account too.
          </li>
          <li>
            Select the vault you need. Review its <strong>Location</strong> in the dialog, then
            click <strong>Download</strong>. After sync, look for a note from that vault. Maya
            chooses <strong>Lisbon</strong> and looks for <strong>Lisbon Itinerary</strong>.
          </li>
        </ol>
        <VaultDownloadIllustration frame="switcher" />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/sync/linking-devices#choosing-what-to-pull`}>
            Linking another device: Choosing What to Pull
          </a>
        </li>
        <li>
          <Link to="/security">How MemryNote protects synced vaults</Link>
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

export function ChooseVaultsToDownloadPage() {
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
      <PageHead page="chooseVaultsToDownload" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Choose which vaults to download on a new device</h1>
          <p>
            Open the synced vault you need first on a new computer. Download the rest when you need
            them.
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
