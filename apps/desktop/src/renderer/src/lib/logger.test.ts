import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/logger')

const { logWriteMock } = vi.hoisted(() => ({
  logWriteMock: vi.fn().mockResolvedValue(null)
}))

vi.mock('../../../generated/bindings', () => ({
  commands: {
    logWrite: logWriteMock
  }
}))

import { createLogger } from './logger'

describe('renderer logger forwarding', () => {
  beforeEach(() => {
    logWriteMock.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    vi.restoreAllMocks()
  })

  it('forwards Error metadata and structured fields through commands.logWrite', () => {
    const logger = createLogger('Editor')
    const err = new TypeError('cannot read property')
    err.stack =
      'TypeError: cannot read property\n    at renderNote (app://index.js:10:2)\n    at commit (app://index.js:20:4)'

    logger.error('Editor crash', err, {
      view: 'split',
      retries: 2,
      ignoredNull: null,
      ignoredUndef: undefined,
      ignoredFn: () => {}
    })

    expect(logWriteMock).toHaveBeenCalledTimes(1)
    const [level, scope, message, fields] = logWriteMock.mock.calls[0]
    expect(level).toBe('error')
    expect(scope).toBe('Editor')
    expect(message).toBe('Editor crash')
    expect(fields).toEqual({
      errorName: 'TypeError',
      errorMessage: 'cannot read property',
      errorStack: '    at renderNote (app://index.js:10:2)\n    at commit (app://index.js:20:4)',
      view: 'split',
      retries: 2
    })
  })

  it('preserves WebKit/JSC stack frames and drops prose lines', () => {
    const logger = createLogger('Editor')
    const err = new Error('boom')
    err.stack = [
      'Error: secret note title',
      'renderNote@tauri://localhost/assets/index.js:12:34',
      'forEach@[native code]'
    ].join('\n')

    logger.error('Editor crash', err)

    const [, , , fields] = logWriteMock.mock.calls[0]
    expect((fields as Record<string, unknown>).errorStack).toBe(
      'renderNote@tauri://localhost/assets/index.js:12:34\nforEach@[native code]'
    )
  })

  it('uses Error message as message when no leading string argument is passed', () => {
    const logger = createLogger('Sync')
    const err = new Error('socket closed')

    logger.warn(err)

    expect(logWriteMock).toHaveBeenCalledWith(
      'warn',
      'Sync',
      'socket closed',
      expect.objectContaining({
        errorName: 'Error',
        errorMessage: 'socket closed'
      })
    )
  })

  it('caps field count and key length, and sends null fields for plain messages', () => {
    const logger = createLogger('Notes')
    logger.info('opened tab', 42)
    expect(logWriteMock).toHaveBeenLastCalledWith('info', 'Notes', 'opened tab 42', null)

    const many: Record<string, unknown> = {}
    for (let i = 0; i < 40; i += 1) {
      many[`${'k'.repeat(70)}_${i}`] = i
    }
    logger.info('many fields', many)
    const [, , , forwarded] = logWriteMock.mock.calls[1]
    const keys = Object.keys(forwarded as Record<string, unknown>)
    expect(keys.length).toBeLessThanOrEqual(32)
    expect(keys.every((key) => key.length <= 64)).toBe(true)

    const protoPayload = JSON.parse('{"__proto__":"polluted","constructor":"bad","ok":true}')
    logger.info('proto test', protoPayload)
    expect(logWriteMock).toHaveBeenLastCalledWith('info', 'Notes', 'proto test', { ok: true })
  })

  it('does not invoke commands.logWrite outside the Tauri webview bridge', () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    const logger = createLogger('Unit')
    logger.error('offline test')
    expect(logWriteMock).not.toHaveBeenCalled()
  })
})
