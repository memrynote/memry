import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scrollBehavior } from './scroll-behavior'

let osReducedMotion = false

beforeEach(() => {
  osReducedMotion = false
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: osReducedMotion && query === '(prefers-reduced-motion: reduce)',
    media: query
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-reduce-motion')
})

describe('scrollBehavior', () => {
  it('scrolls smoothly when motion is not reduced', () => {
    expect(scrollBehavior()).toBe('smooth')
  })

  it('jumps under the OS reduced-motion preference', () => {
    osReducedMotion = true
    expect(scrollBehavior()).toBe('auto')
  })

  it("jumps under the app's Reduce motion setting with the OS preference off", () => {
    document.documentElement.setAttribute('data-reduce-motion', 'on')
    expect(scrollBehavior()).toBe('auto')
  })
})
