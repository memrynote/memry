import { createContext, useContext, useSyncExternalStore } from 'react'
import type { V2Theme } from '../types'
import { V2_THEME_STORAGE_KEY } from './v2-surface'

export const V2_GOOGLE_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Caveat:wght@500;600&family=Crimson+Pro:ital,wght@0,500;0,600;1,400;1,500&family=JetBrains+Mono:wght@400;500&display=swap'

const listeners = new Set<() => void>()

function subscribeTheme(onChange: () => void) {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

function getThemeSnapshot(): V2Theme {
  return document.documentElement.dataset.v2Theme === 'light' ? 'light' : 'dark'
}

function getThemeServerSnapshot(): V2Theme {
  return 'dark'
}

export function useV2Theme(): {
  readonly theme: V2Theme
  readonly toggleTheme: () => void
} {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeServerSnapshot)

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    document.documentElement.dataset.v2Theme = next
    try {
      window.localStorage.setItem(V2_THEME_STORAGE_KEY, next)
    } catch (error) {
      console.warn('Could not save the landing theme', error)
    }
    for (const listener of listeners) listener()
  }

  return { theme, toggleTheme }
}

export const V2ThemeContext = createContext<{
  readonly theme: V2Theme
  readonly toggleTheme: () => void
}>({
  theme: 'dark',
  toggleTheme: () => {}
})

export function useV2ThemeContext() {
  return useContext(V2ThemeContext)
}
