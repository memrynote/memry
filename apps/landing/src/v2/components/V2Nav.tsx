import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { motion, type MotionStyle } from 'motion/react'
import { GitHubLink } from '@/components/layout/SocialLinks'
import { useDetectedOS } from '@/lib/download'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import type { V2Theme } from '../types'
import { primaryDownloadForOS } from '../data/download-options'
import { OSBrandGlyph } from './V2DownloadSplitButton'
import { MemryMark } from './V2Primitives'
import { V2NavLinks } from './V2NavLinks'

export function V2Nav({
  theme,
  onToggleTheme,
  barStyle
}: {
  theme: V2Theme
  onToggleTheme: () => void
  /** Lets a full-bleed hero move the bar's edges; without it the bar keeps the page column. */
  barStyle?: MotionStyle
}) {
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

  const closeMenu = () => setOpenForPath(null)

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-50 w-full border-b border-[var(--v2-rule)] before:absolute before:inset-0 before:-z-10 before:bg-[color-mix(in_oklab,var(--v2-paper)_80%,transparent)] before:backdrop-blur-xl before:backdrop-saturate-150"
    >
      <motion.div style={barStyle} className="mx-auto w-full max-w-[1176px] sm:px-6">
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
            <span className="text-[15px] font-medium leading-none tracking-[-0.02em] text-[var(--v2-ink)] max-[368px]:sr-only">
              memrynote
            </span>
          </Link>

          <nav aria-label="Primary" className="relative hidden lg:flex lg:items-center">
            <V2NavLinks theme={theme} onNavigate={closeMenu} />
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <GitHubLink
              className="h-8 shrink-0 justify-center rounded-[8px] px-2 font-medium text-[var(--v2-ink-soft)] transition-[background-color,color,transform] duration-150 hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)] active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
              countClassName="hidden sm:inline"
            />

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
              <span>Download</span>
            </Link>

            <button
              ref={menuButtonRef}
              type="button"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              aria-controls={mobileMenuId}
              onClick={() => setOpenForPath((prev) => (prev === pathname ? null : pathname))}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--v2-ink-soft)] transition-[background-color,color,transform] duration-150 hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)] active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 lg:hidden"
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
      </motion.div>

      {menuOpen && (
        <nav
          id={mobileMenuId}
          aria-label="Mobile navigation"
          className="v2-nav-glass absolute top-full inset-x-0 max-h-[calc(100dvh-3rem)] overflow-y-auto overscroll-contain border-t border-[var(--v2-rule)] px-4 py-3 shadow-[0_18px_40px_-20px_rgb(20_18_16/0.25)] lg:hidden"
        >
          <V2NavLinks mobile theme={theme} onNavigate={closeMenu} />
        </nav>
      )}
    </header>
  )
}
