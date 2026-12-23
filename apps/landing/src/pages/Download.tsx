import { Link, useLocation, useSearchParams } from 'react-router'
import { Share } from 'lucide-react'
import { ClipboardButton } from '@/components/download/ClipboardButton'
import { PageHead } from '@/components/shared/PageHead'
import { PlatformLogo } from '@/components/shared/PlatformLogo'
import { trackLandingEvent } from '@/lib/analytics'
import {
  downloadStartedHref,
  isMobileOS,
  useDetectedOS,
  type DetectedOS,
  type DownloadPlatform
} from '@/lib/download'
import { getCanonicalUrl, PAGE_META } from '@/lib/seo'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2EyebrowBadge } from '@/v2/components/V2InnerPrimitives'
import { DownloadGlyph, MemryMark } from '@/v2/components/V2Primitives'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import {
  DownloadAlsoOnSection,
  DownloadFirstMinutesSection,
  DownloadPlatformsSection
} from '@/v2/pages/download/DownloadSections'

function trackHeroDownload(platform: DownloadPlatform) {
  trackLandingEvent('landing_download_click', `download:${platform}:download-hero`)
}

export function DownloadPage() {
  const os = useDetectedOS()
  const [searchParams] = useSearchParams()
  const { hash } = useLocation()
  const highlightClipper =
    searchParams.get('highlight') === 'web-clipper' || hash === '#web-clipper'

  return (
    <>
      <PageHead page="download" />
      <V2PageShell>
        <DownloadHero os={os} />
        <DownloadPlatformsSection os={os} />
        <DownloadFirstMinutesSection />
        <DownloadAlsoOnSection highlightClipper={highlightClipper} />
        <V2FinalCta location="download-final" secondaryAction="pricing" />
      </V2PageShell>
    </>
  )
}

function DownloadHero({ os }: { os: DetectedOS }) {
  const mobile = isMobileOS(os)

  return (
    <section className="relative overflow-hidden px-5 pb-16 pt-14 sm:px-8 sm:pb-24 sm:pt-20 lg:px-12 lg:pb-28 lg:pt-24">
      <div
        aria-hidden="true"
        className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[26rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
      />
      <div
        aria-hidden="true"
        style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
        className="pointer-events-none absolute start-1/2 top-[-14rem] h-[34rem] w-[58rem] -translate-x-1/2 rtl:translate-x-1/2"
      />

      <div className="relative z-10 mx-auto grid w-full max-w-[1030px] grid-cols-1 items-center gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-14">
        <div className="flex flex-col items-center text-center lg:items-start lg:text-start">
          <V2EyebrowBadge
            tone="warm"
            icon={<DownloadGlyph width={13} height={13} />}
            className="mb-5"
          >
            Free · No account · Open source
          </V2EyebrowBadge>

          <h1 className="flex flex-col text-[clamp(2.5rem,5vw,4.25rem)] font-semibold leading-[1.04] tracking-[-0.04em]">
            <span className="text-[var(--v2-ink)]">Get memrynote.</span>
            <span className="v2-two">It’s yours now.</span>
          </h1>

          <p className="mt-5 max-w-[28rem] text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
            The whole app, free on your computer. Pick a folder for your notes and start writing.
            Add sync later, if you ever want it.
          </p>

          <div className="mt-8 w-full lg:w-auto">
            {mobile ? <MobileHeroActions /> : <DesktopHeroActions os={os} />}
          </div>

          {!mobile && (
            <p className="mt-4.5 text-[14px] leading-5 text-[var(--v2-ink-soft)]">
              Also for{' '}
              <a
                href="#platforms"
                className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
              >
                Windows and Linux
              </a>{' '}
              ·{' '}
              <Link
                to="/changelog"
                className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
              >
                Release notes
              </Link>
            </p>
          )}
        </div>

        <DmgWindowVisual />
      </div>
    </section>
  )
}

function DesktopHeroActions({ os }: { os: DetectedOS }) {
  if (os === 'windows') {
    return (
      <div className="flex flex-wrap items-center justify-center gap-3.5 lg:justify-start">
        <Link
          to={downloadStartedHref('windows')}
          onClick={() => trackHeroDownload('windows')}
          className="inline-flex h-13 items-center justify-center gap-2.5 rounded-[13px] bg-[var(--v2-ink)] px-5.5 text-[16px] font-medium text-[var(--v2-paper)] shadow-[0_12px_28px_-12px_rgb(255_103_26/0.55)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <PlatformLogo os="windows" />
          <span>Download for Windows</span>
        </Link>
        <div className="flex flex-col text-start text-[13px] leading-4.5">
          <span className="text-[var(--v2-ink-soft)]">64-bit · .exe</span>
          <a href="#platforms" className="text-[var(--v2-accent-warm)] hover:underline">
            All platforms
          </a>
        </div>
      </div>
    )
  }

  if (os === 'linux') {
    return (
      <div className="flex flex-wrap items-center justify-center gap-3.5 lg:justify-start">
        <Link
          to={downloadStartedHref('linux')}
          onClick={() => trackHeroDownload('linux')}
          className="inline-flex h-13 items-center justify-center gap-2.5 rounded-[13px] bg-[var(--v2-ink)] px-5.5 text-[16px] font-medium text-[var(--v2-paper)] shadow-[0_12px_28px_-12px_rgb(255_103_26/0.55)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <PlatformLogo os="linux" />
          <span>Download for Linux</span>
        </Link>
        <div className="flex flex-col text-start text-[13px] leading-4.5">
          <span className="text-[var(--v2-ink-soft)]">AppImage</span>
          <Link
            to={downloadStartedHref('linux-deb')}
            onClick={() => trackHeroDownload('linux-deb')}
            className="text-[var(--v2-accent-warm)] hover:underline"
          >
            Debian / Ubuntu .deb instead
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-3.5 lg:justify-start">
      <Link
        to={downloadStartedHref('mac-arm64')}
        onClick={() => trackHeroDownload('mac-arm64')}
        className="inline-flex h-13 items-center justify-center gap-2.5 rounded-[13px] bg-[var(--v2-ink)] px-5.5 text-[16px] font-medium text-[var(--v2-paper)] shadow-[0_12px_28px_-12px_rgb(255_103_26/0.55)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
      >
        <span className="-mt-0.5">
          <PlatformLogo os="mac" />
        </span>
        <span>Download for macOS</span>
      </Link>
      <div className="flex flex-col text-start text-[13px] leading-4.5">
        <span className="text-[var(--v2-ink-soft)]">Apple Silicon · .dmg</span>
        <Link
          to={downloadStartedHref('mac-x64')}
          onClick={() => trackHeroDownload('mac-x64')}
          className="text-[var(--v2-accent-warm)] hover:underline"
        >
          Intel Mac instead
        </Link>
      </div>
    </div>
  )
}

function MobileHeroActions() {
  return (
    <div className="flex flex-col gap-2.5">
      <ClipboardButton
        intent={{
          kind: 'share',
          title: PAGE_META.download.title,
          url: getCanonicalUrl(PAGE_META.download.path)
        }}
        label="Send this page to your computer"
        icon={<Share className="size-4 shrink-0" aria-hidden="true" />}
        className="inline-flex h-13 w-full cursor-pointer items-center justify-center gap-2.5 rounded-[13px] bg-[var(--v2-ink)] px-5 text-[15px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        onSuccess={() => trackLandingEvent('landing_download_share', 'share:page:download-hero')}
      />
      <Link
        to="/ios-beta"
        className="inline-flex h-13 w-full items-center justify-center rounded-[13px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-5 text-[15px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-paper)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
      >
        On iPhone? Join the beta
      </Link>
    </div>
  )
}

function DmgWindowVisual() {
  return (
    <div
      aria-hidden="true"
      className="flex h-[260px] w-full flex-col overflow-hidden rounded-[14px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow-lift)] sm:h-[360px]"
    >
      <div className="relative flex h-10 shrink-0 items-center gap-2 border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4">
        <span className="size-3 rounded-full bg-[#FF5F57]" />
        <span className="size-3 rounded-full bg-[#FEBC2E]" />
        <span className="size-3 rounded-full bg-[#28C840]" />
        <span className="v2-font-ui pointer-events-none absolute inset-x-0 text-center text-[13px] font-semibold text-[var(--v2-ink-soft)]">
          memrynote
        </span>
      </div>

      <div
        className="flex flex-1 items-center justify-center gap-8 px-6 sm:gap-14"
        style={{
          backgroundImage:
            'radial-gradient(ellipse 70% 60% at 50% 45%, color-mix(in oklab, var(--v2-accent) 9%, transparent) 0%, transparent 72%)'
        }}
      >
        <div className="flex flex-col items-center gap-3">
          <div className="flex size-20 items-center justify-center rounded-[22px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)] sm:size-26 sm:rounded-[25px]">
            <MemryMark width={56} height={46} className="h-9 w-11 sm:h-12 sm:w-14" />
          </div>
          <span className="v2-font-ui text-[13px] text-[var(--v2-ink)]">memrynote</span>
        </div>

        <svg
          width="56"
          height="24"
          viewBox="0 0 64 24"
          className="w-10 shrink-0 text-[var(--v2-ink-faint)] sm:w-16 rtl:rotate-180"
        >
          <path
            d="M2 12h56M48 3l10 9-10 9"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="5 6"
          />
        </svg>

        <div className="flex flex-col items-center gap-3">
          <svg
            width="96"
            height="82"
            viewBox="0 0 104 88"
            className="h-16 w-20 sm:h-[82px] sm:w-[96px]"
          >
            <path
              d="M4 14a8 8 0 0 1 8-8h26l10 10h44a8 8 0 0 1 8 8v52a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z"
              fill="#5AA9E6"
            />
            <path d="M4 28h96v48a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z" fill="#74BBF0" />
            <path
              d="M38 60l14-14 14 14"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.9"
            />
          </svg>
          <span className="v2-font-ui text-[13px] text-[var(--v2-ink)]">Applications</span>
        </div>
      </div>

      <div className="flex h-10 shrink-0 items-center justify-center border-t border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)]">
        <span className="v2-font-ui text-[12px] text-[var(--v2-ink-faint)]">
          Drag memrynote into Applications
        </span>
      </div>
    </div>
  )
}
