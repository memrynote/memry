import { createContext, useContext, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import type { V2Theme } from '../types'
import { V2_THEME_STORAGE_KEY } from './v2-surface'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

export const V2_GOOGLE_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Caveat:wght@500;600&family=Crimson+Pro:ital,wght@0,500;0,600;1,400;1,500&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@500;600&display=swap'

const listeners = new Set<() => void>()
let cachedOverride: V2Theme | null = null

function readStoredOverride(): V2Theme | null {
  if (cachedOverride !== null) return cachedOverride
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(V2_THEME_STORAGE_KEY)
    if (raw === 'light' || raw === 'dark') {
      cachedOverride = raw
      return raw
    }
  } catch {
    // Ignore storage access restrictions
  }
  return null
}

function setStoredOverride(next: V2Theme) {
  cachedOverride = next
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(V2_THEME_STORAGE_KEY, next)
    } catch {
      // Ignore storage access restrictions
    }
  }
  for (const listener of listeners) listener()
}

function subscribeTheme(onChange: () => void) {
  listeners.add(onChange)
  if (typeof window === 'undefined') {
    return () => {
      listeners.delete(onChange)
    }
  }
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', onChange)
  return () => {
    listeners.delete(onChange)
    media.removeEventListener('change', onChange)
  }
}

function getThemeSnapshot(): V2Theme {
  const override = readStoredOverride()
  if (override) return override
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function getThemeServerSnapshot(): V2Theme {
  return 'light'
}

export function useV2Theme(): {
  readonly theme: V2Theme
  readonly toggleTheme: () => void
} {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeServerSnapshot)

  useIsomorphicLayoutEffect(() => {
    document.documentElement.dataset.v2Theme = theme
  }, [theme])

  const toggleTheme = () => {
    setStoredOverride(theme === 'light' ? 'dark' : 'light')
  }

  return { theme, toggleTheme }
}

export const V2ThemeContext = createContext<{
  readonly theme: V2Theme
  readonly toggleTheme: () => void
}>({
  theme: 'light',
  toggleTheme: () => {}
})

export function useV2ThemeContext() {
  return useContext(V2ThemeContext)
}
