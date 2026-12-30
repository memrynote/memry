import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router'
import { GOOGLE_PLAY_LOGO, PlatformLogo } from '@/components/shared/PlatformLogo'
import { trackLandingEvent } from '@/lib/analytics'
import { platformForOS, useDetectedOS } from '@/lib/download'
import {
  primaryDownloadForOS,
  V2_DESKTOP_DOWNLOADS,
  V2_MOBILE_DOWNLOADS,
  type DownloadMenuItem
} from '../data/download-options'
import { DownloadGlyph } from './V2Primitives'

export function OSBrandGlyph({
  kind,
  compact = false
}: {
  kind: 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'fallback'
  compact?: boolean
}) {
  if (kind === 'mac' || kind === 'ios') {
    return (
      <span
        className={`-mt-0.5 inline-flex shrink-0 items-center ${compact ? '[&_svg]:size-3.5' : ''}`}
      >
        <PlatformLogo os="mac" />
      </span>
    )
  }
  if (kind === 'windows') {
    return (
      <span className={`inline-flex shrink-0 items-center ${compact ? '[&_svg]:size-3' : ''}`}>
        <PlatformLogo os="windows" />
      </span>
    )
  }
  if (kind === 'linux') {
    return (
      <span className={`inline-flex shrink-0 items-center ${compact ? '[&_svg]:size-3.5' : ''}`}>
        <PlatformLogo os="linux" />
      </span>
    )
  }
  if (kind === 'android') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
        className={`shrink-0 ${compact ? 'size-3' : 'size-3.5'}`}
      >
        <path d={GOOGLE_PLAY_LOGO} />
      </svg>
    )
  }
  return <DownloadGlyph width={compact ? 13 : 15} height={compact ? 13 : 15} />
}

function MenuPopover({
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
      role="menu"
      aria-label="Download platforms"
      className={`absolute start-1/2 z-50 w-[min(296px,calc(100vw-2rem))] -translate-x-1/2 rounded-[16px] border border-[var(--v2-rule-strong)] bg-[var(--v2-obj)] p-1.5 text-start shadow-[var(--v2-obj-shadow-lift)] rtl:translate-x-1/2 sm:start-auto sm:end-0 sm:translate-x-0 sm:rtl:translate-x-0 ${
        side === 'top' ? 'bottom-full mb-2.5' : 'top-full mt-2.5'
      }`}
    >
      {children}
    </div>
  )
}

export function V2DownloadSplitButton({
  location,
  menuSide = 'bottom'
}: {
  location: string
  menuSide?: 'top' | 'bottom'
}) {
  const os = useDetectedOS()
  const primary = primaryDownloadForOS(os)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  const handlePrimaryClick = () => {
    const platform = platformForOS(os)
    trackLandingEvent(
      platform ? 'landing_download_click' : 'landing_nav_click',
      `download:${platform ?? os ?? 'all'}:${location}`
    )
  }

  const handleItemClick = (item: DownloadMenuItem) => {
    setOpen(false)
    trackLandingEvent(
      item.platform ? 'landing_download_click' : 'landing_nav_click',
      `download:${item.platform ?? item.id}:${location}-menu`
    )
  }

  const renderRow = (item: DownloadMenuItem) => {
    const rowBase =
      'flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13.5px] font-medium leading-5'

    if (!item.to) {
      return (
        <div
          key={item.id}
          role="menuitem"
          aria-disabled="true"
          className={`${rowBase} cursor-default text-[var(--v2-ink-faint)]`}
        >
          <span className="flex size-4 shrink-0 items-center justify-center opacity-70">
            <OSBrandGlyph kind={item.kind} />
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span>{item.label}</span>
            {item.sublabel && (
              <span className="text-[12px] font-normal text-[var(--v2-ink-faint)]">
                {item.sublabel}
              </span>
            )}
          </span>
          {item.badge && (
            <span className="ms-auto rounded-full bg-[color-mix(in_oklab,var(--v2-accent)_14%,transparent)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-accent)]">
              {item.badge}
            </span>
          )}
        </div>
      )
    }

    return (
      <Link
        key={item.id}
        role="menuitem"
        to={item.to}
        onClick={() => handleItemClick(item)}
        className={`${rowBase} text-[var(--v2-ink)] transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] focus-visible:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] focus-visible:outline-none`}
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-[var(--v2-ink)]">
          <OSBrandGlyph kind={item.kind} />
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span>{item.label}</span>
          {item.sublabel && (
            <span className="text-[12px] font-normal text-[var(--v2-ink-soft)]">
              {item.sublabel}
            </span>
          )}
        </span>
        {item.badge && (
          <span className="ms-auto rounded-full bg-[color-mix(in_oklab,var(--v2-green)_14%,transparent)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-green)]">
            {item.badge}
          </span>
        )}
      </Link>
    )
  }

  return (
    <div ref={rootRef} className="relative inline-flex items-stretch">
      <div className="v2-btn-rainbow inline-flex h-10 shrink-0 items-center rounded-[0.625rem]">
        <Link
          to={primary.to}
          onClick={handlePrimaryClick}
          className="inline-flex h-full items-center justify-center gap-2 rounded-s-[0.5625rem] ps-4 pe-3 text-[0.875rem] font-medium tracking-[-0.01em] whitespace-nowrap transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <OSBrandGlyph kind={primary.logo} />
          <span>{primary.label}</span>
        </Link>

        <span
          aria-hidden="true"
          className="h-3.5 w-px shrink-0 bg-[color-mix(in_oklab,currentColor_22%,transparent)]"
        />

        <button
          ref={toggleRef}
          type="button"
          aria-label="Other platforms"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((prev) => !prev)}
          className="inline-flex h-full w-8 cursor-pointer items-center justify-center rounded-e-[0.5625rem] transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </div>

      {open && (
        <MenuPopover
          id={menuId}
          side={menuSide}
          rootRef={rootRef}
          onDismiss={(refocus) => {
            setOpen(false)
            if (refocus) toggleRef.current?.focus()
          }}
        >
          <p className="px-3 pb-1 pt-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
            Desktop
          </p>
          <div className="flex flex-col">{V2_DESKTOP_DOWNLOADS.map(renderRow)}</div>

          <div className="mx-2.5 my-1.5 border-t border-[var(--v2-rule)]" />

          <p className="px-3 pb-1 pt-1 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
            Mobile
          </p>
          <div className="flex flex-col">{V2_MOBILE_DOWNLOADS.map(renderRow)}</div>
        </MenuPopover>
      )}
    </div>
  )
}
