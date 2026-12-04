import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { QuickCaptureRoot } from './quick-capture-root'
import { StickyRoot } from './sticky-root'
import { StickyTabRoot } from './sticky-tab-root'

vi.mock('./services/writing-tools-service', () => ({ spellingFor: async () => null }))
vi.mock('./hooks/use-theme-sync', () => ({ useAppearanceSync: () => undefined }))
vi.mock('./contexts/ai-settings-context', () => ({
  AISettingsProvider: ({ children }: { children: React.ReactNode }) => children
}))
vi.mock('./components/sticky/sticky-capture', () => ({
  StickyCapture: () => <div data-testid="blank">Sticky</div>
}))
vi.mock('./components/sticky/sticky-edge-tab', () => ({
  StickyEdgeTab: () => <div data-testid="blank">Tab</div>
}))
vi.mock('./components/quick-capture', () => ({
  QuickCapture: () => <div data-testid="blank">Capture</div>
}))

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-platform')
})

describe('secondary window roots', () => {
  it.each([
    ['the sticky note', StickyRoot],
    ['the edge tab', StickyTabRoot],
    ['Quick Capture', QuickCaptureRoot]
  ])('cancel the engine Reload menu on a blank right-click in %s', (_, Root) => {
    document.documentElement.setAttribute('data-platform', 'darwin')
    render(<Root />)
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    screen.getByTestId('blank').dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
