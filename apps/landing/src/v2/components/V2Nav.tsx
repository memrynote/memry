import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useDetectedOS } from '@/lib/download'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2_NAV_LINKS } from '../data/landing-v2-data'
import type { V2Theme } from '../types'
import { primaryDownloadForOS } from '../data/download-options'
import { OSBrandGlyph } from './V2DownloadSplitButton'
import { MemryMark } from './V2Primitives'

const V2_PRIMARY_PAGES = [
  { label: 'Features', to: '/features' },
  { label: 'Pricing', to: '/pricing' },
  { label: 'Security', to: '/security' },
  { label: 'Compare', to: '/compare' },
  { label: 'Blog', to: '/blog' },
  { label: 'FAQ', to: '/faq' }
] as const

const V2_MOBILE_EXTRA_LINKS = [
  { label: 'Download', to: '/download' },
  { label: 'Use cases', to: '/use-cases' },
  { label: 'Roadmap', to: '/roadmap' },
  { label: 'Changelog', to: '/changelog' },
  { label: 'CLI', to: '/cli' },
  { label: 'iOS Beta', to: '/ios-beta' },
  { label: 'About', to: '/about' },
  { label: 'Testimonials', to: '/testimonials' },
  { label: 'Log in', to: '/login' }
] as const

export function V2Nav({ theme, onToggleTheme }: { theme: V2Theme; onToggleTheme: () => void }) {
  const { pathname } = useLocation()
  const isV2Home = pathname === '/v2'
  const os = useDetectedOS()
  const primary = primaryDownloadForOS(os)
  const [openForPath, setOpenForPath] = useState<string | null>(null)
  const menuOpen = openForPath === pathname
  const headerRef = useRef<HTMLElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const mobileMenuId = useId()

  useEffect(() => {
    if (!menuOpen) return undefined
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && headerRef.current?.contains(event.target)) return
      setOpenForPath(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenForPath(null)
        menuButtonRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-50 w-full border-b border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-paper)_80%,transparent)] backdrop-blur-xl backdrop-saturate-150"
    >
      <div className="mx-auto w-full max-w-[1176px] sm:px-6">
        <div className="flex h-12 items-center justify-between gap-3 px-4 sm:gap-4 sm:px-6">
          <Link
            to="/v2"
            onClick={() => {
              setOpenForPath(null)
              if (isV2Home) scrollToLandingTarget('top', { offset: 0 })
            }}
            className="inline-flex shrink-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
          >
            <MemryMark width={20} height={16} />
            <span className="text-[15px] font-medium leading-none tracking-[-0.02em] text-[var(--v2-ink)]">
              memrynote
            </span>
          </Link>

          <nav
            aria-label="Primary"
            className="hidden items-center gap-7 text-[13px] text-[var(--v2-ink-soft)] md:flex"
          >
            {isV2Home
              ? V2_NAV_LINKS.map((item) => (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={(event) => {
                      event.preventDefault()
                      scrollToLandingTarget(item.href)
                    }}
                    className="rounded-md transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                  >
                    {item.label}
                  </a>
                ))
              : V2_PRIMARY_PAGES.map((item) => {
                  const isCurrent =
                    pathname === item.to ||
                    (item.to === '/blog' && pathname.startsWith('/blog/')) ||
                    (item.to === '/features' && pathname.startsWith('/features/'))
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-current={isCurrent ? 'page' : undefined}
                      className={`rounded-md transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                        isCurrent ? 'font-medium text-[var(--v2-ink)]' : ''
                      }`}
                    >
                      {item.label}
                    </Link>
                  )
                })}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {!isV2Home && (
              <Link
                to="/login"
                className="hidden h-8 items-center rounded-[8px] px-2.5 text-[13px] font-medium text-[var(--v2-ink-soft)] transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 lg:inline-flex"
              >
                Log in
              </Link>
            )}
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--v2-ink-soft)] transition-[background-color,color,transform] duration-150 hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)] active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              {theme === 'light' ? (
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <circle
                    cx="12"
                    cy="12"
                    r="4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                  />
                  <path
                    d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </button>

            <Link to={primary.to} className="v2-btn v2-btn-primary v2-btn-sm">
              <OSBrandGlyph kind={primary.logo} compact />
              <span className="hidden sm:inline">{primary.label}</span>
              <span className="sm:hidden">Download</span>
            </Link>

            <button
              ref={menuButtonRef}
              type="button"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              aria-controls={mobileMenuId}
              onClick={() => setOpenForPath((prev) => (prev === pathname ? null : pathname))}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--v2-ink-soft)] transition-[background-color,color,transform] duration-150 hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)] active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 md:hidden"
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                aria-hidden="true"
              >
                {menuOpen ? (
                  <path d="M18 6 6 18M6 6l12 12" />
                ) : (
                  <path d="M4 7h16M4 12h16M4 17h16" />
                )}
              </svg>
            </button>
          </div>
        </div>
      </div>

      {menuOpen && (
        <nav
          id={mobileMenuId}
          aria-label="Mobile navigation"
          className="border-t border-[var(--v2-rule)] bg-[var(--v2-paper)] px-4 py-3 shadow-[0_18px_40px_-20px_rgb(20_18_16/0.25)] md:hidden"
        >
          <div className="flex flex-col gap-0.5">
            {V2_PRIMARY_PAGES.map((item) => {
              const isCurrent = pathname === item.to
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => setOpenForPath(null)}
                  className={`flex h-10 items-center justify-between rounded-[9px] px-3 text-[15px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    isCurrent
                      ? 'bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] text-[var(--v2-ink)]'
                      : 'text-[var(--v2-ink)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)]'
                  }`}
                >
                  <span>{item.label}</span>
                  {isCurrent && (
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-[var(--v2-accent)]"
                    />
                  )}
                </Link>
              )
            })}
          </div>

          <div className="my-2 border-t border-[var(--v2-rule)]" />

          <div className="grid grid-cols-2 gap-0.5">
            {V2_MOBILE_EXTRA_LINKS.map((item) => {
              const isCurrent = pathname === item.to
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => setOpenForPath(null)}
                  className={`flex h-9 items-center justify-between rounded-[9px] px-3 text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    isCurrent
                      ? 'bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] text-[var(--v2-ink)]'
                      : 'text-[var(--v2-ink-soft)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </div>
        </nav>
      )}
    </header>
  )
}
