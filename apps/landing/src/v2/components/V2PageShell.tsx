import '@/v2/v2.css'

import type { ReactNode } from 'react'
import { Helmet } from 'react-helmet-async'
import type { V2Theme } from '../types'
import { useV2Theme, V2ThemeContext, V2_GOOGLE_FONTS_HREF } from '../lib/use-v2-theme'
import { V2Footer } from './V2ClosingSections'
import { V2Nav } from './V2Nav'

export interface V2PageShellProps {
  readonly children: ReactNode | ((ctx: { theme: V2Theme; toggleTheme: () => void }) => ReactNode)
  readonly contentId?: string
  readonly showNav?: boolean
  readonly showFooter?: boolean
  readonly rail?: boolean
  readonly customNav?: ReactNode
}

export function V2PageShell({
  children,
  contentId = 'v2-page-content',
  showNav = true,
  showFooter = true,
  rail = true,
  customNav
}: V2PageShellProps) {
  const themeCtx = useV2Theme()
  const renderedChildren = typeof children === 'function' ? children(themeCtx) : children

  return (
    <V2ThemeContext.Provider value={themeCtx}>
      <Helmet>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={V2_GOOGLE_FONTS_HREF} />
      </Helmet>

      <div className="v2-root flex min-h-screen flex-col" data-v2-theme={themeCtx.theme}>
        <a
          href={`#${contentId}`}
          className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-[var(--v2-ink)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--v2-ground)] focus:outline-none focus:ring-2 focus:ring-[var(--v2-accent)]"
        >
          Skip to content
        </a>

        {customNav ??
          (showNav ? <V2Nav theme={themeCtx.theme} onToggleTheme={themeCtx.toggleTheme} /> : null)}

        <div id={contentId} tabIndex={-1} className="flex flex-1 flex-col focus:outline-none">
          {rail ? (
            <div className="mx-auto w-full max-w-[1176px] flex-1 sm:px-6">
              <div className="flex min-h-full w-full flex-col sm:border-x sm:border-[var(--v2-rule)]">
                {renderedChildren}
              </div>
            </div>
          ) : (
            renderedChildren
          )}

          {showFooter && <V2Footer />}
        </div>
      </div>
    </V2ThemeContext.Provider>
  )
}
