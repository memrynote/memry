import { Link, useLocation } from 'react-router'
import { useDetectedOS } from '@/lib/download'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2_NAV_LINKS } from '../data/landing-v2-data'
import type { V2Theme } from '../types'
import { primaryDownloadForOS } from '../data/download-options'
import { OSBrandGlyph } from './V2DownloadSplitButton'
import { MemryMark } from './V2Primitives'

export function V2Nav({ theme, onToggleTheme }: { theme: V2Theme; onToggleTheme: () => void }) {
  const { pathname } = useLocation()
  const isV2Home = pathname === '/v2'
  const os = useDetectedOS()
  const primary = primaryDownloadForOS(os)
  return (
    <header className="sticky top-0 z-50 w-full border-b border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-paper)_80%,transparent)] backdrop-blur-xl backdrop-saturate-150">
      <div className="mx-auto w-full max-w-[1176px] sm:px-6">
        <div className="flex h-12 items-center justify-between gap-4 px-5 sm:px-6">
          <Link
            to="/v2"
            onClick={isV2Home ? () => scrollToLandingTarget('top', { offset: 0 }) : undefined}
            className="inline-flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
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
            {V2_NAV_LINKS.map((item) =>
              isV2Home ? (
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
              ) : (
                <Link
                  key={item.href}
                  to={`/v2${item.href}`}
                  className="rounded-md transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                >
                  {item.label}
                </Link>
              )
            )}
          </nav>

          <div className="flex items-center gap-2">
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
          </div>
        </div>
      </div>
    </header>
  )
}
