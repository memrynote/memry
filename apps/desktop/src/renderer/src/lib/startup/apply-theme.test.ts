import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyStartupTheme, resolveStartupTheme } from './apply-theme'
import { THEME_STORAGE_KEY } from '../startup-theme'

const originalMatchMedia = window.matchMedia

function prefersDark(dark: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: dark && query === '(prefers-color-scheme: dark)',
    media: query
  })) as unknown as typeof window.matchMedia
}

function resetRoot(): void {
  document.documentElement.className = ''
  document.documentElement.removeAttribute('style')
}

beforeEach(() => {
  window.localStorage.clear()
  resetRoot()
})

afterEach(() => {
  window.__MEMRY_STARTUP__ = undefined
  window.matchMedia = originalMatchMedia
  vi.restoreAllMocks()
  resetRoot()
})

describe('resolveStartupTheme', () => {
  it('takes the startup state over the cache', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    window.__MEMRY_STARTUP__ = {
      theme: 'light',
      locale: 'en',
      zoom: 1,
      platform: 'darwin',
      colorTheme: null,
      accentColor: null,
      direction: 'ltr',
      startupVault: null
    }

    expect(resolveStartupTheme()).toBe('light')
  })

  // '[object Object]' is what Electron's preload once cached from the `{ theme }` reply
  // (electron-final:src/preload/lib/startup-theme.ts:22-24).
  it.each(['purple', '', '[object Object]', 'DARK'])(
    'falls back to system for the cache value %j',
    (cached) => {
      window.localStorage.setItem(THEME_STORAGE_KEY, cached)

      expect(resolveStartupTheme()).toBe('system')
    }
  )

  it('falls back to system when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(resolveStartupTheme()).toBe('system')
  })
})

describe('applyStartupTheme', () => {
  it('follows a dark prefers-color-scheme for system', () => {
    prefersDark(true)

    applyStartupTheme('system')

    expect(document.documentElement.className).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system')
  })

  it('follows a light prefers-color-scheme for system', () => {
    prefersDark(false)

    applyStartupTheme('system')

    expect(document.documentElement.className).toBe('')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('paints light when matchMedia is missing', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia

    applyStartupTheme('system')

    expect(document.documentElement.className).toBe('')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('removes the previous theme class on a switch', () => {
    applyStartupTheme('dark')
    applyStartupTheme('white')

    expect(document.documentElement.className).toBe('white')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('still paints when the cache write throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })

    applyStartupTheme('dark')

    expect(document.documentElement.className).toBe('dark')
  })
})
