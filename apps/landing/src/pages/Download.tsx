import type { ReactNode } from 'react'
import { Link } from 'react-router'
import {
  AppWindow,
  ArrowRight,
  Copy,
  Monitor,
  Share,
  Smartphone,
  SquareTerminal
} from 'lucide-react'
import { Container } from '@/components/layout/Container'
import { ClipboardButton } from '@/components/download/ClipboardButton'
import { PageHead } from '@/components/shared/PageHead'
import { GOOGLE_PLAY_LOGO, PlatformLogo } from '@/components/shared/PlatformLogo'
import { NewsletterSignup } from '@/components/site/NewsletterSignup'
import { trackLandingEvent } from '@/lib/analytics'
import { CHROME_WEBSTORE_URL, FIREFOX_ADDONS_URL } from '@/lib/constants'
import {
  DESKTOP_PLATFORM,
  downloadStartedHref,
  isMobileOS,
  osLabel,
  useDetectedOS,
  type DesktopOS,
  type DetectedOS,
  type DownloadPlatform
} from '@/lib/download'
import { getCanonicalUrl, PAGE_META } from '@/lib/seo'
import { cn } from '@/lib/utils'

// Same cask the install guide documents (apps/docs/src/guide/install.md).
const BREW_COMMAND = 'brew install --cask memrynote/tap/memry'

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus-visible:ring-offset-2 focus-visible:ring-offset-paper'

const BUTTON_BASE =
  'inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-xl px-4 text-[14px] font-semibold leading-5 transition-colors duration-200'

const OUTLINE_BUTTON = cn(
  BUTTON_BASE,
  'border border-ink/15 bg-card text-ink hover:bg-paper-alt',
  FOCUS_RING
)

/** The build that matches the visitor's computer, once detection has run. */
const PICK_BUTTON = cn(
  BUTTON_BASE,
  'border border-ink bg-ink text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_6px_16px_rgb(31_41_55/0.16)] hover:bg-ink/90',
  FOCUS_RING
)

const SOON_BUTTON = cn(
  BUTTON_BASE,
  'cursor-default border border-dashed border-ink/15 bg-transparent text-muted'
)

const TEXT_LINK = cn(
  'rounded-sm text-ink underline decoration-ink/25 underline-offset-[3px] transition-colors hover:decoration-ink',
  FOCUS_RING
)

const META = 'font-mono text-[12px] leading-4 text-muted'

const DESKTOPS: readonly DesktopOS[] = ['mac', 'windows', 'linux']

function trackDownload(platform: DownloadPlatform) {
  trackLandingEvent('landing_download_click', `download:${platform}:download-card`)
}

function trackPage(target: string) {
  trackLandingEvent('landing_nav_click', `download:${target}:download-card`)
}

/**
 * /download: one card per product memrynote ships. Nothing downloads until the visitor
 * picks a build; the build buttons open /download/thanks, which starts it. Detection runs on the client only, so the prerendered HTML has no
 * highlighted build; after hydration the matching desktop button turns solid, which
 * changes its color and never its size.
 */
export function DownloadPage() {
  const os = useDetectedOS()

  return (
    <>
      <PageHead page="download" />
      <Container className="pb-24 pt-28 md:pb-32 md:pt-36">
        <header className="mx-auto flex max-w-2xl flex-col items-center text-center">
          {/* Weight, leading and tracking need `!`: the base h1 rule is unlayered. */}
          <h1 className="text-[clamp(2.75rem,6vw,4.5rem)] font-[650]! leading-[1]! tracking-[-0.04em]! text-ink">
            Get memrynote
          </h1>
          <p className="mt-5 text-[16px] leading-6 text-muted md:text-[18px] md:leading-7">
            Notes, journal, tasks and calendar in one local-first, end-to-end encrypted app. Pick
            where you want to use it.
          </p>
          {isMobileOS(os) && <SharePageButton />}
        </header>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 md:mt-20 xl:grid-cols-4">
          <DesktopCard os={os} />
          <MobileCard />
          <ClipperCard />
          <CliCard />
        </div>
        <NewsletterSignup location="download" />
      </Container>
    </>
  )
}

function Card({
  icon,
  title,
  description,
  children
}: {
  icon: ReactNode
  title: string
  description: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-col rounded-2xl border border-border bg-paper-alt p-6 md:p-7">
      <span aria-hidden className="text-terracotta">
        {icon}
      </span>
      {/* Type sits on the span: the unlayered base h2 rule would beat utilities here. */}
      <h2 className="mt-5">
        <span className="text-[20px] font-semibold leading-7 tracking-[-0.01em] text-ink">
          {title}
        </span>
      </h2>
      <p className="mt-1.5 text-[14px] leading-[22px] text-muted">{description}</p>
      <div className="mt-auto flex flex-col gap-2.5 pt-8">{children}</div>
    </section>
  )
}

const CARD_ICON = 'size-7'

function DesktopCard({ os }: { os: DetectedOS }) {
  return (
    <Card
      icon={<Monitor className={CARD_ICON} strokeWidth={1.8} />}
      title="Desktop"
      description="The full app, offline first. Your vault lives on your computer."
    >
      {DESKTOPS.map((desktop) => {
        const platform = DESKTOP_PLATFORM[desktop]
        return (
          <Link
            key={desktop}
            to={downloadStartedHref(platform)}
            onClick={() => trackDownload(platform)}
            className={desktop === os ? PICK_BUTTON : OUTLINE_BUTTON}
          >
            <PlatformLogo os={desktop} />
            Download for {osLabel(desktop)}
            {desktop === os && <span className="sr-only">, matches this device</span>}
          </Link>
        )
      })}
      <p className={cn(META, 'mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1')}>
        <Link
          to={downloadStartedHref('mac-x64')}
          onClick={() => trackDownload('mac-x64')}
          className={TEXT_LINK}
        >
          Intel Mac
        </Link>
        <span aria-hidden>·</span>
        <Link
          to={downloadStartedHref('windows-arm64')}
          onClick={() => trackDownload('windows-arm64')}
          className={TEXT_LINK}
        >
          Windows ARM64
        </Link>
        <span aria-hidden>·</span>
        <Link
          to={downloadStartedHref('linux-deb')}
          onClick={() => trackDownload('linux-deb')}
          className={TEXT_LINK}
        >
          .deb
        </Link>
        <span aria-hidden>·</span>
        <ClipboardButton
          intent={{ kind: 'copy', text: BREW_COMMAND }}
          label="Homebrew"
          srLabel=": copy the install command"
          icon={<Copy className="size-3 shrink-0" aria-hidden />}
          className={cn(TEXT_LINK, 'inline-flex items-center gap-1')}
          onSuccess={() =>
            trackLandingEvent('landing_download_click', 'download:brew:download-card')
          }
        />
        <span aria-hidden>·</span>
        <Link to="/changelog" onClick={() => trackPage('changelog')} className={TEXT_LINK}>
          Release notes
        </Link>
      </p>
      <p className={META}>
        <span className="sr-only">System requirements: </span>
        <span className="whitespace-nowrap">macOS 13+</span> ·{' '}
        <span className="whitespace-nowrap">Windows 10 1809+</span> ·{' '}
        <span className="whitespace-nowrap">Linux x64 · glibc 2.35+</span>
      </p>
    </Card>
  )
}

function MobileCard() {
  return (
    <Card
      icon={<Smartphone className={CARD_ICON} strokeWidth={1.8} />}
      title="Mobile"
      description="Capture and read on the go. The iPhone app is in beta on TestFlight."
    >
      <Link to="/ios-beta" onClick={() => trackPage('ios-beta')} className={OUTLINE_BUTTON}>
        <PlatformLogo os="mac" />
        <span className="flex flex-col items-start leading-none">
          <span className="text-[10px] font-medium uppercase tracking-[0.04em] text-muted">
            TestFlight beta
          </span>
          <span className="mt-0.5">iPhone</span>
        </span>
      </Link>
      <span aria-disabled className={SOON_BUTTON}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="size-4 shrink-0">
          <path d={GOOGLE_PLAY_LOGO} />
        </svg>
        <span className="flex flex-col items-start leading-none">
          <span className="text-[10px] font-medium uppercase tracking-[0.04em]">Coming soon</span>
          <span className="mt-0.5">Google Play</span>
        </span>
      </span>
    </Card>
  )
}

const BROWSERS: readonly { name: string; logo: string; href?: string }[] = [
  { name: 'Chrome', logo: '/browsers/chrome.svg', href: CHROME_WEBSTORE_URL },
  { name: 'Firefox', logo: '/browsers/firefox.svg', href: FIREFOX_ADDONS_URL },
  { name: 'Edge', logo: '/browsers/edge.svg' }
]

const BROWSER_TILE =
  'flex h-[76px] flex-col items-center justify-center gap-1.5 rounded-xl border text-[12px] font-medium leading-4'

function ClipperCard() {
  return (
    <Card
      icon={<AppWindow className={CARD_ICON} strokeWidth={1.8} />}
      title="Web Clipper"
      description="Save any page, selection or link to your Inbox in one click."
    >
      <div className="grid grid-cols-3 gap-2">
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
              className={cn(
                BROWSER_TILE,
                'border-ink/15 bg-card text-ink transition-colors hover:bg-paper-alt',
                FOCUS_RING
              )}
            >
              <img src={browser.logo} alt="" width={22} height={22} className="size-[22px]" />
              {browser.name}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : (
            <span
              key={browser.name}
              aria-disabled
              className={cn(BROWSER_TILE, 'border-dashed border-ink/15 text-muted')}
            >
              <img
                src={browser.logo}
                alt=""
                width={22}
                height={22}
                className="size-[22px] opacity-50 grayscale"
              />
              {browser.name} · Soon
            </span>
          )
        )}
      </div>
    </Card>
  )
}

function CliCard() {
  return (
    <Card
      icon={<SquareTerminal className={CARD_ICON} strokeWidth={1.8} />}
      title="CLI"
      description="Your vault from the terminal. It ships with the desktop app, so there is nothing extra to download."
    >
      <Link to="/cli" onClick={() => trackPage('cli')} className={OUTLINE_BUTTON}>
        Set up the CLI
        <ArrowRight className="size-4 shrink-0 rtl:-scale-x-100" aria-hidden />
      </Link>
    </Card>
  )
}

/** Phones can't run the desktop app, so the useful move is to send this page onward. */
function SharePageButton() {
  return (
    <ClipboardButton
      intent={{
        kind: 'share',
        title: PAGE_META.download.title,
        url: getCanonicalUrl(PAGE_META.download.path)
      }}
      label="Send this page to your computer"
      icon={<Share className="size-4 shrink-0" aria-hidden />}
      className={cn(OUTLINE_BUTTON, 'mt-8 w-auto')}
      onSuccess={() => trackLandingEvent('landing_download_share', 'share:page:download-hero')}
    />
  )
}
