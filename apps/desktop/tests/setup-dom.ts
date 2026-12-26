/**
 * DOM-specific test setup.
 * Only runs for renderer workspace tests.
 */

import '@testing-library/jest-dom/vitest'
import { vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { use as addI18nextPlugin } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { I18N_NAMESPACES, IcuFormatter } from '@memry/i18n/shared'
import { EN_BUNDLE } from '@memry/i18n/locales/en-bundle'
import { createLocaleBackend } from '@memry/i18n/locales/load'
import { resetVaultStatusCache } from '@/lib/vault-status-cache'
import { resetRendererCaches } from '@/lib/renderer-cache-registry'
import { resetBindings } from './utils/binding-mocks'

// ============================================================================
// i18n singleton: initialize English so components using useT without an
// explicit <I18nextProvider> get real translations (not raw keys). Tests that
// need a specific locale wrap the render in their own <I18nextProvider>.
// initAsync: false makes init synchronous. Only English is bundled: this file runs once per test
// file, and the other locales are about 300 JSON modules. `changeLanguage` loads one on demand
// through the app's own backend, so tests must await it.
// ============================================================================

void addI18nextPlugin(IcuFormatter)
  .use(createLocaleBackend())
  .use(initReactI18next)
  .init({
    lng: 'en',
    fallbackLng: 'en',
    ns: I18N_NAMESPACES,
    defaultNS: 'common',
    resources: { en: EN_BUNDLE },
    partialBundledLanguages: true,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    initAsync: false
  })

// The renderer logger writes to the console; tests that assert on log calls read these spies.
vi.mock('@/lib/logger', () => {
  const createLogger = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
    log: vi.fn()
  })

  return { log: createLogger(), createLogger }
})

vi.mock('../src/generated/bindings', () => import('./utils/binding-mocks'))

// ============================================================================
// Cleanup after each test
// ============================================================================

afterEach(() => {
  cleanup()
  // useVault/useVaultList/useVaultSettings/TaskLinkedNoteIndicator seed from
  // module caches; one test's vault or note state must not leak into the next.
  resetVaultStatusCache()
  resetRendererCaches()
  resetBindings()
})

if (typeof window === 'undefined') {
  throw new Error('setup-dom requires a DOM-like environment.')
}

// ============================================================================
// Mock ResizeObserver
// ============================================================================

class MockResizeObserver {
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
}

globalThis.ResizeObserver = MockResizeObserver

// ============================================================================
// Mock editor geometry APIs
// ============================================================================

const emptyClientRect = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  toJSON: () => ({})
}

const emptyClientRects = {
  length: 0,
  item: () => null,
  [Symbol.iterator]: () => [][Symbol.iterator]()
} as DOMRectList

if (!document.elementFromPoint) {
  document.elementFromPoint = () => document.body
}

if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => emptyClientRect
}

if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => emptyClientRects
}

if (!HTMLElement.prototype.getBoundingClientRect) {
  HTMLElement.prototype.getBoundingClientRect = () => emptyClientRect
}

if (!HTMLElement.prototype.getClientRects) {
  HTMLElement.prototype.getClientRects = () => emptyClientRects
}

if (typeof Text !== 'undefined') {
  const textPrototype = Text.prototype as Text & {
    getBoundingClientRect?: () => DOMRect
    getClientRects?: () => DOMRectList
  }
  if (!textPrototype.getBoundingClientRect) {
    textPrototype.getBoundingClientRect = () => emptyClientRect
  }
  if (!textPrototype.getClientRects) {
    textPrototype.getClientRects = () => emptyClientRects
  }
}

// ============================================================================
// Mock IntersectionObserver
// ============================================================================

class MockIntersectionObserver {
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
  root = null
  rootMargin = ''
  thresholds = []
}

globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver

// ============================================================================
// Window focus
// ============================================================================

// jsdom answers `hasFocus()` from whether an element is focused, so it reads false in the middle
// of a focus move between two elements. A browser answers whether the window has focus, which is
// what `isWindowBlur` (lib/inline-rename-focus) reads: tests run in a focused app window, and a
// test of a deactivated window mocks this.
Object.defineProperty(document, 'hasFocus', {
  configurable: true,
  writable: true,
  value: () => true
})

// ============================================================================
// Mock matchMedia
// ============================================================================

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  }))
})
