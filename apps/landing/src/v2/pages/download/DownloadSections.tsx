import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import {
  AppWindow,
  ArrowRight,
  Check,
  Copy,
  Folder,
  Monitor,
  Smartphone,
  Sparkles,
  SquareTerminal
} from 'lucide-react'
import { ClipboardButton } from '@/components/download/ClipboardButton'
import { GOOGLE_PLAY_LOGO, PlatformLogo } from '@/components/shared/PlatformLogo'
import { trackLandingEvent } from '@/lib/analytics'
import { CHROME_WEBSTORE_URL, FIREFOX_ADDONS_URL, GITHUB_URL } from '@/lib/constants'
import {
  DESKTOP_PLATFORM,
  downloadStartedHref,
  osLabel,
  type DesktopOS,
  type DetectedOS,
  type DownloadPlatform
} from '@/lib/download'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { useV2ReducedMotion } from '@/v2/reduced-motion'

const BREW_COMMAND = 'brew install --cask memrynote/tap/memry'

const DESKTOPS: readonly DesktopOS[] = ['mac', 'windows', 'linux']

const BROWSERS: readonly {
  readonly name: string
  readonly logo: string
  readonly href?: string
}[] = [
  { name: 'Chrome', logo: '/browsers/chrome.svg', href: CHROME_WEBSTORE_URL },
  { name: 'Firefox', logo: '/browsers/firefox.svg', href: FIREFOX_ADDONS_URL },
  { name: 'Edge', logo: '/browsers/edge.svg' }
]

const IMPORTER_APPS = [
  { name: 'Notion', logo: '/compare-logos/notion.png' },
  { name: 'Obsidian', logo: '/compare-logos/obsidian.svg' },
  { name: 'Apple Notes', logo: '/compare-logos/apple-notes.png' },
  { name: 'Evernote', logo: '/compare-logos/evernote.svg' }
] as const

const CARD_BUTTON_BASE =
  'inline-flex h-11 w-full items-center justify-center gap-2 rounded-[11px] px-3 text-[13.5px] font-medium leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2'

const CARD_BUTTON_PRIMARY = `${CARD_BUTTON_BASE} bg-[var(--v2-ink)] text-[var(--v2-paper)] shadow-[0_6px_16px_-6px_rgb(20_18_16/0.28)] hover:opacity-90`

const CARD_BUTTON_OUTLINE = `${CARD_BUTTON_BASE} border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[var(--v2-ink)] hover:bg-[var(--v2-paper)]`

const CARD_BUTTON_SOON = `${CARD_BUTTON_BASE} cursor-default border border-dashed border-[var(--v2-rule-strong)] bg-transparent text-[var(--v2-ink-faint)]`

const META_LINK =
  'rounded-sm text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-[3px] transition-colors hover:decoration-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]'

function trackDownload(platform: DownloadPlatform) {
  trackLandingEvent('landing_download_click', `download:${platform}:download-card`)
}

function trackNav(target: string) {
  trackLandingEvent('landing_nav_click', `download:${target}:download-card`)
}

function PlatformCard({
  id,
  cardRef,
  icon,
  title,
  description,
  highlighted = false,
  badge,
  children
}: {
  id?: string
  cardRef?: React.RefObject<HTMLElement | null>
  icon: ReactNode
  title: string
  description: string
  highlighted?: boolean
  badge?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      id={id}
      ref={cardRef}
      tabIndex={id ? -1 : undefined}
      className={`relative flex scroll-mt-24 flex-col rounded-[24px] p-5 text-start transition-shadow focus:outline-none sm:p-5.5 ${
        highlighted
          ? 'border-2 border-[var(--v2-accent)] bg-[var(--v2-sheet)] ring-4 ring-[color-mix(in_oklab,var(--v2-accent)_18%,transparent)] shadow-[0_24px_48px_-24px_rgb(255_103_26/0.35)]'
          : 'border border-[var(--v2-rule)] bg-[var(--v2-tile)]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          aria-hidden="true"
          className="inline-flex size-10 items-center justify-center rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[var(--v2-accent)] shadow-[0_1px_2px_rgb(27_27_25/0.04)]"
        >
          {icon}
        </span>
        {badge}
      </div>

      <h3 className="mt-4 text-[19px] font-semibold leading-6 tracking-[-0.015em] text-[var(--v2-ink)]">
        {title}
      </h3>
      <p className="mt-1.5 text-[13.5px] leading-[1.55] text-[var(--v2-ink-soft)]">{description}</p>

      <div className="mt-auto flex flex-col gap-2 pt-6">{children}</div>
    </section>
  )
}

export function DownloadPlatformsSection({
  os,
  highlightClipper
}: {
  os: DetectedOS
  highlightClipper: boolean
}) {
  const clipperRef = useRef<HTMLElement>(null)
  const reducedMotion = useV2ReducedMotion()

  useEffect(() => {
    if (!highlightClipper) return undefined
    const timer = window.setTimeout(() => {
      const el = clipperRef.current
      if (!el) return
      scrollToLandingTarget(el, { offset: -112, immediate: reducedMotion })
    }, 140)
    return () => window.clearTimeout(timer)
  }, [highlightClipper, reducedMotion])

  return (
    <RailChapter id="platforms" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <ChapterHeading
        line1="Everywhere you work."
        line2="Pick your platform."
        className="pb-12! sm:pb-16!"
      />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Desktop: macOS, Windows, Linux in one card */}
        <PlatformCard
          icon={<Monitor className="size-5" strokeWidth={1.85} />}
          title="Desktop"
          description="The full app, offline first. Your vault lives on your computer."
        >
          {DESKTOPS.map((desktop) => {
            const platform = DESKTOP_PLATFORM[desktop]
            const isMatch = desktop === os
            return (
              <Link
                key={desktop}
                to={downloadStartedHref(platform)}
                onClick={() => trackDownload(platform)}
                className={isMatch ? CARD_BUTTON_PRIMARY : CARD_BUTTON_OUTLINE}
              >
                <PlatformLogo os={desktop} />
                <span className="truncate">Download for {osLabel(desktop)}</span>
                {isMatch && <span className="sr-only">, matches this device</span>}
              </Link>
            )
          })}

          <p className="v2-font-mono mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
            <Link
              to={downloadStartedHref('mac-x64')}
              onClick={() => trackDownload('mac-x64')}
              className={META_LINK}
            >
              Intel Mac
            </Link>
            <span aria-hidden="true">·</span>
            <Link
              to={downloadStartedHref('windows-arm64')}
              onClick={() => trackDownload('windows-arm64')}
              className={META_LINK}
            >
              Windows ARM64
            </Link>
            <span aria-hidden="true">·</span>
            <Link
              to={downloadStartedHref('linux-deb')}
              onClick={() => trackDownload('linux-deb')}
              className={META_LINK}
            >
              .deb
            </Link>
            <span aria-hidden="true">·</span>
            <ClipboardButton
              intent={{ kind: 'copy', text: BREW_COMMAND }}
              label="Homebrew"
              srLabel=": copy the install command"
              icon={<Copy className="size-3 shrink-0" aria-hidden="true" />}
              className={`${META_LINK} inline-flex cursor-pointer items-center gap-1`}
              onSuccess={() =>
                trackLandingEvent('landing_download_click', 'download:brew:download-card')
              }
            />
            <span aria-hidden="true">·</span>
            <Link to="/changelog" onClick={() => trackNav('changelog')} className={META_LINK}>
              Release notes
            </Link>
          </p>
          <p className="v2-font-mono text-[11px] leading-4 text-[var(--v2-ink-faint)]">
            <span className="sr-only">System requirements: </span>
            <span className="whitespace-nowrap">macOS 13+</span> ·{' '}
            <span className="whitespace-nowrap">Windows 10 1809+</span> ·{' '}
            <span className="whitespace-nowrap">Linux x64 · glibc 2.35+</span>
          </p>
        </PlatformCard>

        {/* Mobile */}
        <PlatformCard
          icon={<Smartphone className="size-5" strokeWidth={1.85} />}
          title="Mobile"
          description="Capture and read on the go. The iPhone app is in beta on TestFlight."
        >
          <Link to="/ios-beta" onClick={() => trackNav('ios-beta')} className={CARD_BUTTON_OUTLINE}>
            <PlatformLogo os="mac" />
            <span className="flex flex-col items-start leading-none">
              <span className="text-[10px] font-medium uppercase tracking-[0.04em] text-[var(--v2-ink-faint)]">
                TestFlight beta
              </span>
              <span className="mt-0.5 text-[13.5px] font-medium text-[var(--v2-ink)]">iPhone</span>
            </span>
          </Link>

          <span aria-disabled="true" className={CARD_BUTTON_SOON}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-4">
              <path d={GOOGLE_PLAY_LOGO} />
            </svg>
            <span className="flex flex-col items-start leading-none">
              <span className="text-[10px] font-medium uppercase tracking-[0.04em]">
                Coming soon
              </span>
              <span className="mt-0.5 text-[13.5px] font-medium">Google Play</span>
            </span>
          </span>
        </PlatformCard>

        {/* Web Clipper */}
        <PlatformCard
          id="web-clipper"
          cardRef={clipperRef}
          icon={<AppWindow className="size-5" strokeWidth={1.85} />}
          title="Web Clipper"
          description="Save any page, selection or link to your Inbox in one click."
          highlighted={highlightClipper}
          badge={
            highlightClipper ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--v2-badge-warm-fg)]">
                <Sparkles className="size-3 shrink-0" aria-hidden="true" />
                Install here
              </span>
            ) : undefined
          }
        >
          <div className="grid grid-cols-3 gap-1.5">
            {BROWSERS.map((browser) =>
              browser.href ? (
                <a
                  key={browser.name}
                  href={browser.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    trackLandingEvent(
                      'landing_external_click',
                      `download:${browser.name.toLowerCase()}:download-card`
                    )
                  }
                  className={`flex h-[76px] flex-col items-center justify-center gap-1.5 rounded-[12px] border text-[12px] font-medium leading-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                    highlightClipper
                      ? 'border-[var(--v2-accent)]/40 bg-[var(--v2-badge-warm-bg)] text-[var(--v2-ink)] hover:border-[var(--v2-accent)]'
                      : 'border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[var(--v2-ink)] hover:bg-[var(--v2-paper)]'
                  }`}
                >
                  <img
                    src={browser.logo}
                    alt=""
                    width={22}
                    height={22}
                    className="size-[22px] shrink-0"
                  />
                  <span>{browser.name}</span>
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <span
                  key={browser.name}
                  aria-disabled="true"
                  className="flex h-[76px] flex-col items-center justify-center gap-1.5 rounded-[12px] border border-dashed border-[var(--v2-rule-strong)] text-center text-[11px] font-medium leading-3.5 text-[var(--v2-ink-faint)]"
                >
                  <img
                    src={browser.logo}
                    alt=""
                    width={22}
                    height={22}
                    className="size-[22px] shrink-0 opacity-50 grayscale"
                  />
                  <span>{browser.name} · Soon</span>
                </span>
              )
            )}
          </div>
        </PlatformCard>

        {/* CLI */}
        <PlatformCard
          icon={<SquareTerminal className="size-5" strokeWidth={1.85} />}
          title="CLI"
          description="Your vault from the terminal. Ships with the desktop app, nothing extra to install."
        >
          <Link to="/cli" onClick={() => trackNav('cli')} className={CARD_BUTTON_OUTLINE}>
            <span>Set up the CLI</span>
            <ArrowRight className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
          </Link>
        </PlatformCard>
      </div>

      <p className="mt-7 text-center text-[14px] leading-5 text-[var(--v2-ink-soft)]">
        Every download comes from our latest GitHub release ·{' '}
        <Link to="/changelog" onClick={() => trackNav('changelog')} className={META_LINK}>
          Release notes
        </Link>{' '}
        ·{' '}
        <a
          href={`${GITHUB_URL}/releases`}
          target="_blank"
          rel="noopener noreferrer"
          className={META_LINK}
        >
          All releases (.rpm, tarballs)
        </a>{' '}
        ·{' '}
        <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className={META_LINK}>
          Source code
        </a>
      </p>
    </RailChapter>
  )
}

export function DownloadFirstMinutesSection() {
  return (
    <RailChapter id="first-minutes" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <ChapterHeading line1="Open it," line2="then just write." className="pb-12! sm:pb-16!" />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Step 1: Pick a folder */}
        <article className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <div className="flex flex-col gap-3.5">
            <span className="flex size-7.5 items-center justify-center rounded-full border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[14px] font-semibold text-[var(--v2-ink)]">
              1
            </span>
            <h3 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
              Pick a folder.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                Your vault is a normal folder on your disk. No account, no email.
              </span>
            </h3>
          </div>

          <div
            aria-hidden="true"
            className="flex min-h-[200px] flex-col justify-between gap-2.5 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4.5 shadow-[var(--v2-obj-shadow)]"
          >
            <span className="text-[12px] text-[var(--v2-ink-faint)]">
              Choose a folder for your vault
            </span>
            <div className="flex h-10 items-center gap-2 rounded-[9px] border-[1.5px] border-[var(--v2-accent)] bg-[var(--v2-badge-warm-bg)] px-3">
              <Folder className="size-4 shrink-0 text-[#5AA9E6]" fill="#5AA9E6" />
              <span className="v2-font-ui flex-1 truncate text-[12.5px] text-[var(--v2-ink)]">
                ~/Documents/My Vault
              </span>
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
                <Check className="size-2.5" strokeWidth={3} />
              </span>
            </div>
            <p className="text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
              Notes are Markdown files in this folder. Back it up, open it in any editor, or put it
              on your NAS.
            </p>
            <div className="flex justify-end pt-1">
              <span className="inline-flex h-7.5 items-center rounded-[8px] bg-[var(--v2-ink)] px-3.5 text-[12px] font-medium text-[var(--v2-paper)]">
                Create vault
              </span>
            </div>
          </div>
        </article>

        {/* Step 2: Bring your notes */}
        <article className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <div className="flex flex-col gap-3.5">
            <span className="flex size-7.5 items-center justify-center rounded-full border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[14px] font-semibold text-[var(--v2-ink)]">
              2
            </span>
            <h3 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
              Bring your notes.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                Import from Notion, Obsidian, Apple Notes, Evernote and 13 more.
              </span>
            </h3>
          </div>

          <div
            aria-hidden="true"
            className="flex min-h-[200px] flex-col justify-center rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-4.5 py-2 shadow-[var(--v2-obj-shadow)]"
          >
            <ul className="divide-y divide-[var(--v2-rule)]">
              {IMPORTER_APPS.map((app) => (
                <li key={app.name} className="flex h-10.5 items-center justify-between gap-3">
                  <span className="flex items-center gap-2.5">
                    <img
                      src={app.logo}
                      alt=""
                      width={20}
                      height={20}
                      className="size-5 rounded-[4px] object-contain"
                    />
                    <span className="text-[13px] font-medium text-[var(--v2-ink)]">{app.name}</span>
                  </span>
                  <span className="text-[11.5px] font-medium text-[var(--v2-green)]">Imported</span>
                </li>
              ))}
            </ul>
          </div>
        </article>

        {/* Step 3: Add sync, or don't */}
        <article className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <div className="flex flex-col gap-3.5">
            <span className="flex size-7.5 items-center justify-center rounded-full border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[14px] font-semibold text-[var(--v2-ink)]">
              3
            </span>
            <h3 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
              Add sync, or don’t.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                Turn it on the day you want your notes on a second computer.
              </span>
            </h3>
          </div>

          <div className="flex min-h-[200px] flex-col justify-between gap-3 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4.5 shadow-[var(--v2-obj-shadow)]">
            <div className="flex items-center justify-between">
              <span className="text-[14px] font-semibold text-[var(--v2-ink)]">Sync</span>
              <span className="inline-flex h-5.5 items-center gap-1.5 rounded-full bg-[var(--v2-tile)] px-2.5 text-[11px] text-[var(--v2-ink-soft)]">
                <span className="size-1.5 rounded-full bg-[var(--v2-ink-faint)]" />
                Off
              </span>
            </div>
            <p className="text-[12px] leading-4.5 text-[var(--v2-ink-soft)]">
              Everything works without it. Turn it on to keep the vault on your other computers,
              encrypted on this device first.
            </p>
            <div className="flex flex-col gap-1.5">
              <Link
                to="/pricing"
                onClick={() => trackNav('pricing')}
                className="inline-flex h-8 w-full items-center justify-center rounded-[8px] bg-[var(--v2-ink)] text-[12px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Unlock Sync
              </Link>
              <span className="text-center text-[11px] text-[var(--v2-ink-faint)]">
                From $4/mo · 14-day refund
              </span>
            </div>
          </div>
        </article>
      </div>
    </RailChapter>
  )
}
