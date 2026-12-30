import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router'
import { ArrowRight, ChevronDown, Download, Package } from 'lucide-react'
import { GOOGLE_PLAY_LOGO, PlatformLogo } from '@/components/shared/PlatformLogo'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  downloadHref,
  downloadStartedHref,
  osLabel,
  platformForOS,
  useDetectedOS,
  type DownloadPlatform
} from '@/lib/download'
import { trackLandingEvent } from '@/lib/analytics'

/**
 * Primary CTA pill — label + a filled circle that carries the arrow, sitting on a
 * white halo ring. Geometry mirrors the Paper slogan artboard (58px tall, 18px
 * radius, 6px trailing inset so the circle nests inside the pill). Shared by the
 * hero and the closing CTA so both asks look like the same button. The label opens
 * /download, where the visitor picks a build; the chevron opens a menu of every build,
 * each opening its page in this tab.
 */
export function DownloadPill({
  location,
  menuSide = 'bottom'
}: {
  location: string
  /** Open the menu upward where the section below would clip it. */
  menuSide?: 'top' | 'bottom'
}) {
  const os = useDetectedOS()
  const platform = platformForOS(os)
  const label = platform ? `Download for ${osLabel(os)}` : 'Download'
  const track = () => trackLandingEvent('landing_nav_click', `download:page:${location}`)

  const className =
    'group/pill inline-flex min-h-[58px] items-center justify-center gap-[22px] rounded-s-[16px] py-[5px] ps-[21px] pe-1.5 transition-colors duration-200 hover:bg-terracotta-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50'

  const content = (
    <>
      <span className="text-[14px] font-semibold leading-[18px] text-white">{label}</span>
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white text-terracotta transition-transform duration-200 motion-safe:group-hover/pill:translate-x-0.5">
        <ArrowRight className="h-[18px] w-[18px]" strokeWidth={2.2} aria-hidden />
      </span>
    </>
  )

  return (
    <div className="relative inline-flex rounded-[18px] border-2 border-white/85 bg-terracotta shadow-[0_0_0_5px_rgb(255_255_255/0.58)]">
      <Link to="/download" onClick={track} className={className}>
        {content}
      </Link>
      <DownloadMenu location={location} side={menuSide} />
    </div>
  )
}

type MenuItem = {
  label: string
  icon: ReactNode
  /** Same-tab destination; absent means the build is not out yet. */
  to?: string
  status: 'Available' | 'Beta' | 'Soon'
  platform?: DownloadPlatform
}

const MENU_ICON = 'size-4 shrink-0'

const desktopItem = (
  label: string,
  os: 'mac' | 'windows' | 'linux',
  platform: DownloadPlatform
): MenuItem => ({
  label,
  icon: <PlatformLogo os={os} />,
  to: downloadStartedHref(platform),
  status: 'Available',
  platform
})

const DESKTOP_ITEMS: readonly MenuItem[] = [
  desktopItem('macOS \u00b7 Apple silicon', 'mac', 'mac-arm64'),
  desktopItem('macOS \u00b7 Intel', 'mac', 'mac-x64'),
  desktopItem('Windows', 'windows', 'windows'),
  desktopItem('Linux \u00b7 AppImage', 'linux', 'linux'),
  desktopItem('Linux \u00b7 .deb', 'linux', 'linux-deb')
]

const GooglePlayIcon = (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={MENU_ICON}>
    <path d={GOOGLE_PLAY_LOGO} />
  </svg>
)

const PHONE_ITEMS: readonly MenuItem[] = [
  {
    label: 'iPhone',
    icon: <PlatformLogo os="mac" />,
    to: '/ios-beta',
    status: 'Beta'
  },
  { label: 'Android \u00b7 Google Play', icon: GooglePlayIcon, status: 'Soon' },
  {
    label: 'Android \u00b7 APK',
    icon: <Package className={MENU_ICON} strokeWidth={2} aria-hidden />,
    status: 'Soon'
  }
]

const ROW =
  'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] font-medium leading-5'

const STATUS = 'ms-auto ps-4 font-mono text-[10px] uppercase tracking-[0.08em]'

function DownloadMenu({ location, side }: { location: string; side: 'top' | 'bottom' }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  const pick = (item: MenuItem) => {
    setOpen(false)
    trackLandingEvent(
      item.platform ? 'landing_download_click' : 'landing_nav_click',
      `download:${item.platform ?? 'ios-beta'}:${location}-menu`
    )
  }

  const renderItem = (item: MenuItem) => (
    <li key={item.label}>
      {item.to ? (
        <Link
          to={item.to}
          onClick={() => pick(item)}
          className={cn(
            ROW,
            'text-ink transition-colors hover:bg-paper-alt focus-visible:bg-paper-alt focus-visible:outline-none'
          )}
        >
          {item.icon}
          {item.label}
          <span className={cn(STATUS, 'text-muted')}>{item.status}</span>
        </Link>
      ) : (
        <span aria-disabled className={cn(ROW, 'cursor-default text-muted/70')}>
          {item.icon}
          {item.label}
          <span className={cn(STATUS, 'text-terracotta')}>{item.status}</span>
        </span>
      )}
    </li>
  )

  return (
    <div ref={rootRef} className="flex">
      <button
        ref={toggleRef}
        type="button"
        aria-label="All downloads"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
        className="grid w-12 place-items-center rounded-e-[16px] border-s border-white/35 text-white transition-colors duration-200 hover:bg-terracotta-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
      >
        <ChevronDown
          className={cn(
            'h-[18px] w-[18px] transition-transform duration-200',
            open && 'rotate-180'
          )}
          strokeWidth={2.2}
          aria-hidden
        />
      </button>
      {open && (
        <MenuPanel
          id={menuId}
          side={side}
          rootRef={rootRef}
          onDismiss={(refocus) => {
            setOpen(false)
            if (refocus) toggleRef.current?.focus()
          }}
        >
          <ul>{DESKTOP_ITEMS.map(renderItem)}</ul>
          <div className="mx-3 my-1.5 border-t border-border" />
          <p className="px-3 pb-1 pt-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
            Phone apps
          </p>
          <ul>{PHONE_ITEMS.map(renderItem)}</ul>
        </MenuPanel>
      )}
    </div>
  )
}

/** Mounted only while open, so it listens for outside clicks and Escape only then. */
function MenuPanel({
  id,
  side,
  rootRef,
  onDismiss,
  children
}: {
  id: string
  side: 'top' | 'bottom'
  rootRef: RefObject<HTMLDivElement | null>
  onDismiss: (refocus: boolean) => void
  children: ReactNode
}) {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return
      onDismiss(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismiss(true)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [rootRef, onDismiss])

  return (
    <div
      id={id}
      className={cn(
        'absolute end-0 z-50 w-[min(320px,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-1.5 text-start shadow-[0_18px_40px_rgb(31_41_55/0.18)]',
        side === 'top' ? 'bottom-full mb-3' : 'top-full mt-3'
      )}
    >
      {children}
    </div>
  )
}

function DownloadButton({
  location,
  size = 'lg',
  className
}: {
  location: string
  size?: 'default' | 'sm' | 'lg'
  className?: string
}) {
  const os = useDetectedOS()
  const platform = platformForOS(os)
  const label = platform ? `Download for ${osLabel(os)}` : 'Download'
  const track = () =>
    trackLandingEvent('landing_download_click', `download:${platform ?? 'all'}:${location}`)

  return (
    <Button size={size} className={cn('rounded-full px-8', className)} asChild>
      {platform ? (
        <a href={downloadHref(platform)} onClick={track}>
          <Download className="h-4 w-4" />
          {label}
        </a>
      ) : (
        <Link to="/download" onClick={track}>
          <Download className="h-4 w-4" />
          {label}
        </Link>
      )}
    </Button>
  )
}

export function DownloadCTA({
  location,
  tone = 'default',
  className
}: {
  location: string
  tone?: 'default' | 'inverted'
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 sm:flex-row', className)}>
      <DownloadButton location={location} />
      <Button
        size="lg"
        variant="ghost"
        className={cn(
          'rounded-full px-6',
          tone === 'inverted'
            ? 'text-ink-inverted hover:bg-white/10'
            : 'text-ink hover:bg-paper-alt'
        )}
        asChild
      >
        <Link
          to="/download"
          onClick={() =>
            trackLandingEvent('landing_nav_click', `download:all-platforms:${location}`)
          }
        >
          All platforms
          <ArrowRight className="h-4 w-4" />
        </Link>
      </Button>
    </div>
  )
}
