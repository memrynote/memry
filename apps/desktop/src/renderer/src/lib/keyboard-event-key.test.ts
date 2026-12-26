import { describe, expect, it } from 'vitest'
import { isTabKey } from './keyboard-event-key'

describe('isTabKey', () => {
  it('accepts Tab and Shift+Tab as Chromium and macOS WebKit report them', () => {
    expect(isTabKey({ key: 'Tab', code: 'Tab' })).toBe(true)
  })

  it('accepts the Shift+Tab WebKitGTK reports as an unidentified key (#7379)', () => {
    expect(isTabKey({ key: 'Unidentified', code: 'Tab' })).toBe(true)
  })

  it('rejects other keys, named or unidentified', () => {
    expect(isTabKey({ key: 'Enter', code: 'Enter' })).toBe(false)
    expect(isTabKey({ key: 'Unidentified', code: '' })).toBe(false)
    expect(isTabKey({ key: 'Unidentified', code: 'KeyQ' })).toBe(false)
  })
})
