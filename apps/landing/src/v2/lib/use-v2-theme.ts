import { useState, useSyncExternalStore } from 'react'
import type { V2Theme } from '../types'

export const V2_GOOGLE_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Caveat:wght@500;600&family=Crimson+Pro:ital,wght@0,500;0,600;1,400;1,500&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@500;600&display=swap'

function subscribeSystemDark(onChange: () => void) {
  if (typeof window === 'undefined') return () => {}
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

function getSystemDarkSnapshot(): V2Theme {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function getSystemDarkServerSnapshot(): V2Theme {
  return 'light'
}

export function useV2Theme(): {
  readonly theme: V2Theme
  readonly toggleTheme: () => void
} {
  const systemTheme = useSyncExternalStore(
    subscribeSystemDark,
    getSystemDarkSnapshot,
    getSystemDarkServerSnapshot
  )
  const [themeOverride, setThemeOverride] = useState<V2Theme | null>(null)
  const theme: V2Theme = themeOverride ?? systemTheme

  const toggleTheme = () => {
    setThemeOverride(theme === 'light' ? 'dark' : 'light')
  }

  return { theme, toggleTheme }
}
