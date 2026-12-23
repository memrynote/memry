import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { ArrowRight, Check, ChevronDown, Copy, Folder, Sparkles } from 'lucide-react'
import { ClipboardButton } from '@/components/download/ClipboardButton'
import { GOOGLE_PLAY_LOGO, PlatformLogo } from '@/components/shared/PlatformLogo'
import { trackLandingEvent } from '@/lib/analytics'
import { CHROME_WEBSTORE_URL, FIREFOX_ADDONS_URL, GITHUB_URL } from '@/lib/constants'
import { downloadStartedHref, type DetectedOS, type DownloadPlatform } from '@/lib/download'
import { ChapterHeading, DownloadGlyph, MemryMark, RailChapter } from '@/v2/components/V2Primitives'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { useV2ReducedMotion } from '@/v2/reduced-motion'

const BREW_COMMAND = 'brew install --cask memrynote/tap/memry'

const IMPORTER_APPS = [
  { name: 'Notion', logo: '/compare-logos/notion.png' },
  { name: 'Obsidian', logo: '/compare-logos/obsidian.svg' },
  { name: 'Apple Notes', logo: '/compare-logos/apple-notes.png' },
  { name: 'Evernote', logo: '/compare-logos/evernote.svg' }
] as const

function trackDownload(platform: DownloadPlatform) {
  trackLandingEvent('landing_download_click', `download:${platform}:download-card`)
}

function trackNav(target: string) {
  trackLandingEvent('landing_nav_click', `download:${target}:download-card`)
}

export function DownloadPlatformsSection({ os }: { os: DetectedOS }) {
  const isMac = os === 'mac' || os === null
  const isWin = os === 'windows'
  const isLinux = os === 'linux'

  const primaryRow =
    'flex h-13 items-center justify-between gap-3 rounded-[12px] bg-[var(--v2-ink)] px-4 text-start text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2'
  const secondaryRow =
    'flex h-13 items-center justify-between gap-3 rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-4 text-start text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-paper)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2'

  return (
    <RailChapter id="platforms" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <ChapterHeading line1="One app," line2="three computers." className="pb-12! sm:pb-16!" />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        {/* macOS */}
        <section className="flex flex-col gap-5 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <div className="flex items-center gap-3 text-[var(--v2-ink)]">
            <span className="[&_svg]:size-6">
              <PlatformLogo os="mac" />
            </span>
            <h3 className="text-[22px] font-semibold leading-7 tracking-[-0.02em]">macOS</h3>
          </div>

          <div className="flex flex-col gap-2">
            <Link
              to={downloadStartedHref('mac-arm64')}
              onClick={() => trackDownload('mac-arm64')}
              className={isMac ? primaryRow : secondaryRow}
            >
              <span className="flex flex-col">
                <span className="text-[15px] font-medium leading-4.5">Apple Silicon</span>
                <span
                  className={`text-[12.5px] leading-4 ${
                    isMac ? 'opacity-70' : 'text-[var(--v2-ink-soft)]'
                  }`}
                >
                  .dmg · M1 and later
                </span>
              </span>
              <DownloadGlyph width={16} height={16} />
            </Link>

            <Link
              to={downloadStartedHref('mac-x64')}
              onClick={() => trackDownload('mac-x64')}
              className={secondaryRow}
            >
              <span className="flex flex-col">
                <span className="text-[15px] font-medium leading-4.5">Intel</span>
                <span className="text-[12.5px] leading-4 text-[var(--v2-ink-soft)]">.dmg</span>
              </span>
              <DownloadGlyph width={16} height={16} />
            </Link>
          </div>

          <div className="mt-auto flex h-10 items-center justify-between gap-2 rounded-[10px] bg-[#141210] px-3 text-[#E8E4DD]">
            <code className="v2-font-mono truncate text-[11px] leading-3.5">{BREW_COMMAND}</code>
            <ClipboardButton
              intent={{ kind: 'copy', text: BREW_COMMAND }}
              label="Copy"
              srLabel=" Homebrew install command"
              icon={<Copy className="size-3.5 shrink-0" aria-hidden="true" />}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-[#B8B2AA] transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)]"
              onSuccess={() =>
                trackLandingEvent('landing_download_click', 'download:brew:download-card')
              }
            />
          </div>
        </section>

        {/* Windows */}
        <section className="flex flex-col gap-5 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <div className="flex items-center gap-3 text-[var(--v2-ink)]">
            <span className="[&_svg]:size-5">
              <PlatformLogo os="windows" />
            </span>
            <h3 className="text-[22px] font-semibold leading-7 tracking-[-0.02em]">Windows</h3>
          </div>

          <div className="flex flex-col gap-2">
            <Link
              to={downloadStartedHref('windows')}
              onClick={() => trackDownload('windows')}
              className={isWin || !os ? primaryRow : primaryRow}
            >
              <span className="flex flex-col">
                <span className="text-[15px] font-medium leading-4.5">Installer</span>
                <span className="text-[12.5px] leading-4 opacity-70">.exe · 64-bit</span>
              </span>
              <DownloadGlyph width={16} height={16} />
            </Link>
          </div>

          <p className="text-[14px] leading-5.5 text-[var(--v2-ink-soft)]">
            The installer lets you pick a drive. Updates install in the background.
          </p>
        </section>

        {/* Linux */}
        <section className="flex flex-col gap-5 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <div className="flex items-center gap-3 text-[var(--v2-ink)]">
            <span className="[&_svg]:size-5">
              <PlatformLogo os="linux" />
            </span>
            <h3 className="text-[22px] font-semibold leading-7 tracking-[-0.02em]">Linux</h3>
          </div>

          <div className="flex flex-col gap-2">
            <Link
              to={downloadStartedHref('linux')}
              onClick={() => trackDownload('linux')}
              className={isLinux ? primaryRow : primaryRow}
            >
              <span className="flex flex-col">
                <span className="text-[15px] font-medium leading-4.5">AppImage</span>
                <span className="text-[12.5px] leading-4 opacity-70">Runs on most distros</span>
              </span>
              <DownloadGlyph width={16} height={16} />
            </Link>

            <Link
              to={downloadStartedHref('linux-deb')}
              onClick={() => trackDownload('linux-deb')}
              className={secondaryRow}
            >
              <span className="flex flex-col">
                <span className="text-[15px] font-medium leading-4.5">Debian and Ubuntu</span>
                <span className="text-[12.5px] leading-4 text-[var(--v2-ink-soft)]">.deb</span>
              </span>
              <DownloadGlyph width={16} height={16} />
            </Link>
          </div>

          <p className="mt-auto text-[13px] leading-5 text-[var(--v2-ink-soft)]">
            Need .rpm or another package?{' '}
            <a
              href={`${GITHUB_URL}/releases`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
            >
              GitHub releases
            </a>
          </p>
        </section>
      </div>

      <p className="mt-7 text-center text-[14px] leading-5 text-[var(--v2-ink-soft)]">
        Every download comes from our latest GitHub release ·{' '}
        <Link
          to="/changelog"
          onClick={() => trackNav('changelog')}
          className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
        >
          Release notes
        </Link>{' '}
        ·{' '}
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
        >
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

export function DownloadAlsoOnSection({ highlightClipper }: { highlightClipper: boolean }) {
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
    <RailChapter id="also-on" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <ChapterHeading
        line1="Take it with you."
        line2="Browser, phone, terminal."
        className="pb-12! sm:pb-16!"
      />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Web Clipper */}
        <section
          id="web-clipper"
          ref={clipperRef}
          tabIndex={-1}
          className={`relative flex scroll-mt-24 flex-col justify-between gap-6 rounded-[28px] p-6 text-start transition-shadow focus:outline-none ${
            highlightClipper
              ? 'border-2 border-[var(--v2-accent)] bg-[var(--v2-sheet)] ring-4 ring-[color-mix(in_oklab,var(--v2-accent)_18%,transparent)] shadow-[0_24px_48px_-24px_rgb(255_103_26/0.35)]'
              : 'border border-transparent bg-[var(--v2-tile)]'
          }`}
        >
          <div className="flex flex-col gap-3">
            {highlightClipper && (
              <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-3 py-1 text-[12px] font-semibold text-[var(--v2-badge-warm-fg)]">
                <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                Install Web Clipper here
              </span>
            )}
            <h3 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
              Web Clipper.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                Save any page, selection or link to your Inbox in one click.
              </span>
            </h3>
          </div>

          <div
            aria-hidden="true"
            className="relative h-[240px] overflow-hidden rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]"
          >
            <div className="flex h-9.5 items-center gap-2 border-b border-[var(--v2-rule)] bg-[var(--v2-surface-muted)] px-3">
              <div className="flex h-6 flex-1 items-center rounded-full bg-[var(--v2-sheet)] px-2.5 text-[10.5px] text-[var(--v2-ink-faint)]">
                alfama-tasca.pt/menu
              </div>
              <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-[var(--v2-badge-peach-bg)]">
                <MemryMark width={14} height={11} />
              </span>
            </div>

            <div className="flex flex-col gap-2 p-4">
              <div className="h-2.5 w-32 rounded-[3px] bg-[var(--v2-tile)]" />
              <div className="h-2.5 w-24 rounded-[3px] bg-[var(--v2-tile)]" />
              <div className="h-2.5 w-36 rounded-[3px] bg-[var(--v2-tile)]" />
              <div className="h-2.5 w-20 rounded-[3px] bg-[var(--v2-tile)]" />
            </div>

            <div className="absolute end-3 top-11.5 flex w-[186px] flex-col gap-2 rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-3 shadow-[0_16px_32px_-10px_rgb(20_18_16/0.28)]">
              <span className="text-[12px] font-semibold leading-4 text-[var(--v2-ink)]">
                Tasca do Chico — Menu
              </span>
              <span className="text-[10.5px] text-[var(--v2-ink-faint)]">alfama-tasca.pt</span>
              <div className="flex h-7 items-center justify-between rounded-[7px] border border-[var(--v2-rule-strong)] px-2.5 text-[11px] text-[var(--v2-ink)]">
                <span>Inbox</span>
                <ChevronDown className="size-3 text-[var(--v2-ink-faint)]" />
              </div>
              <span className="flex h-7.5 items-center justify-center rounded-[7px] bg-[var(--v2-accent)] text-[11.5px] font-semibold text-[#141210]">
                Send to memrynote
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={CHROME_WEBSTORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() =>
                trackLandingEvent('landing_external_click', 'download:chrome:download-card')
              }
              className={`inline-flex h-10 items-center justify-center gap-2 rounded-[10px] px-3.5 text-[14px] font-medium transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                highlightClipper
                  ? 'bg-[var(--v2-accent)] text-[#141210] shadow-[var(--v2-cta-glow)]'
                  : 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
              }`}
            >
              <img src="/browsers/chrome.svg" alt="" width={16} height={16} className="size-4" />
              <span>Add to Chrome</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>

            <a
              href={FIREFOX_ADDONS_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() =>
                trackLandingEvent('landing_external_click', 'download:firefox:download-card')
              }
              className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3.5 text-[14px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-paper)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              <img src="/browsers/firefox.svg" alt="" width={16} height={16} className="size-4" />
              <span>Firefox</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>

            <span
              aria-disabled="true"
              className="inline-flex h-10 items-center gap-1.5 rounded-[10px] border border-dashed border-[var(--v2-rule-strong)] px-3 text-[12.5px] text-[var(--v2-ink-faint)]"
            >
              <img
                src="/browsers/edge.svg"
                alt=""
                width={14}
                height={14}
                className="size-3.5 opacity-55 grayscale"
              />
              <span>Edge · Soon</span>
            </span>
          </div>
        </section>

        {/* Mobile (iPhone beta + Android coming soon) */}
        <section className="flex flex-col justify-between gap-6 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <h3 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
            iPhone, in beta.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              Write today’s page on the go. Join the TestFlight beta.
            </span>
          </h3>

          <div aria-hidden="true" className="flex h-[240px] justify-center overflow-hidden">
            <div className="flex h-[288px] w-[170px] shrink-0 rounded-[30px] bg-[#141210] p-1.5 ring-1 ring-white/15">
              <div className="relative flex flex-1 flex-col gap-2 rounded-[24px] bg-[var(--v2-sheet)] px-3.5 pt-8">
                <span className="absolute start-1/2 top-2 h-3 w-10 -translate-x-1/2 rounded-full bg-[#141210] rtl:translate-x-1/2" />
                <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-accent-warm)]">
                  Journal
                </span>
                <span className="v2-font-heading text-[14px] font-semibold leading-5 text-[var(--v2-ink)]">
                  Friday, August 7
                </span>
                <p className="text-[10.5px] leading-4 text-[var(--v2-ink)]">
                  First morning in Lisbon. Slept badly, walked it off along the river.
                </p>
                <p className="text-[10.5px] leading-4 text-[var(--v2-ink-soft)]">
                  Ferry to Cacilhas at nine. Dinner with Mina at the sardine place.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/ios-beta"
              onClick={() => trackNav('ios-beta')}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] bg-[var(--v2-ink)] px-3.5 text-[14px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              <span className="-mt-0.5 [&_svg]:size-3.5">
                <PlatformLogo os="mac" />
              </span>
              <span>Join the iPhone beta</span>
            </Link>

            <span
              aria-disabled="true"
              className="inline-flex h-10 items-center gap-1.5 rounded-[10px] border border-dashed border-[var(--v2-rule-strong)] px-3 text-[12.5px] text-[var(--v2-ink-faint)]"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-3.5">
                <path d={GOOGLE_PLAY_LOGO} />
              </svg>
              <span>Android · Soon</span>
            </span>
          </div>
        </section>

        {/* CLI */}
        <section className="flex flex-col justify-between gap-6 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start">
          <h3 className="text-[20px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)]">
            The CLI.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              Ships with the desktop app. Nothing else to install.
            </span>
          </h3>

          <div
            aria-hidden="true"
            className="flex h-[240px] flex-col overflow-hidden rounded-[16px] bg-[#141210] shadow-[0_8px_24px_-12px_rgb(20_18_16/0.4)]"
          >
            <div className="flex h-7.5 items-center gap-1.5 border-b border-[#2A2420] px-3">
              <span className="size-2.5 rounded-full bg-[#3A332D]" />
              <span className="size-2.5 rounded-full bg-[#3A332D]" />
              <span className="size-2.5 rounded-full bg-[#3A332D]" />
            </div>
            <div className="v2-font-mono flex flex-col gap-1.5 p-3.5 text-[11px] leading-4 text-[#E8E4DD]">
              <div>
                <span className="text-[#FF8A4C]">$</span> memrynote tasks today
              </div>
              <div className="text-[#9C958D]">○ Book the sardine place Fri</div>
              <div className="text-[#9C958D]">○ Pack light layers Fri</div>
              <div className="text-[#9C958D]">◐ File the tax extension overdue</div>
              <div className="pt-2">
                <span className="text-[#FF8A4C]">$</span> memrynote sync status
              </div>
              <div className="text-[#7FC79A]">● Up to date</div>
              <div className="pt-1">
                <span className="text-[#FF8A4C]">$</span>{' '}
                <span className="v2-caret inline-block h-3 w-1.5 align-middle bg-[#E8E4DD]" />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              to="/cli"
              onClick={() => trackNav('cli')}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] bg-[var(--v2-ink)] px-3.5 text-[14px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              <span>Set up the CLI</span>
              <ArrowRight className="size-3.5 shrink-0 rtl:rotate-180" aria-hidden="true" />
            </Link>
          </div>
        </section>
      </div>
    </RailChapter>
  )
}
