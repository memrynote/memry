import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StartupState } from '../../../../generated/bindings'
import { applyStartupZoom, getStartupZoomFactor, ZOOM_STORAGE_KEY } from './apply-zoom'

const baseState: StartupState = {
  theme: 'system',
  locale: 'en',
  zoom: 1,
  platform: 'darwin',
  colorTheme: null,
  accentColor: null,
  direction: 'ltr',
  startupVault: null
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  window.__MEMRY_STARTUP__ = undefined
  vi.restoreAllMocks()
})

describe('getStartupZoomFactor', () => {
  it('prefers the startup state zoom over the localStorage cache', () => {
    window.__MEMRY_STARTUP__ = { ...baseState, zoom: 1.2 }
    window.localStorage.setItem(ZOOM_STORAGE_KEY, '1.5')

    expect(getStartupZoomFactor()).toBe(1.2)
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'falls through to the cache when the startup state zoom is %s',
    (zoom) => {
      window.__MEMRY_STARTUP__ = { ...baseState, zoom }
      window.localStorage.setItem(ZOOM_STORAGE_KEY, '1.5')

      expect(getStartupZoomFactor()).toBe(1.5)
    }
  )

  it.each([
    ['', 1],
    ['abc', 1],
    ['3', 2],
    ['0.1', 0.5],
    ['1.25', 1.3]
  ])('reads cache %j as %s', (cached, expected) => {
    window.localStorage.setItem(ZOOM_STORAGE_KEY, cached)

    expect(getStartupZoomFactor()).toBe(expected)
  })

  it('returns the default when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable')
    })

    expect(getStartupZoomFactor()).toBe(1)
  })
})

describe('applyStartupZoom', () => {
  it('writes the resolved factor to the cache as a string', () => {
    window.localStorage.setItem(ZOOM_STORAGE_KEY, '3')

    applyStartupZoom()

    expect(window.localStorage.getItem(ZOOM_STORAGE_KEY)).toBe('2')
  })
})
