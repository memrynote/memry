import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { trackTelemetryMock, autoSendMock, loggerErrorMock } = vi.hoisted(() => ({
  trackTelemetryMock: vi.fn(),
  autoSendMock: vi.fn().mockResolvedValue('sent'),
  loggerErrorMock: vi.fn()
}))

vi.mock('./telemetry', () => ({
  trackTelemetry: trackTelemetryMock
}))

vi.mock('./auto-diagnostics', () => ({
  autoSendDiagnosticReport: autoSendMock
}))

vi.mock('./logger', () => ({
  createLogger: () => ({
    error: loggerErrorMock,
    warn: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
    debug: vi.fn(),
    log: vi.fn()
  })
}))

import {
  registerRendererDiagnostics,
  trackRendererError,
  trackRendererLog,
  trackRendererReady,
  trackSurfaceReady
} from './telemetry-diagnostics'

describe('renderer telemetry diagnostics', () => {
  let unregister: (() => void) | undefined

  beforeEach(() => {
    trackTelemetryMock.mockReset()
    autoSendMock.mockClear()
    loggerErrorMock.mockClear()
  })

  afterEach(() => {
    unregister?.()
    unregister = undefined
  })

  it('emits a stack and a redacted message for renderer errors, never the raw one', () => {
    // #given an error whose message embeds a private note path
    const error = new TypeError('failed at /Users/kaan/private-note.md')

    // #when tracking it
    trackRendererError('unhandled_rejection', error)

    // #then stable metadata, a stack (code locations) and the message all leave
    //   the renderer — the message only after redactText ran on it here. The
    //   renderer knows no diagnostics salt, so redaction is mask mode: fixed
    //   placeholders instead of correlatable hashes, equally scrubbed.
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'app_error_seen',
      expect.objectContaining({
        surface: 'app',
        action: 'unhandled_rejection',
        objectType: 'exception',
        source: 'renderer',
        result: 'failed',
        errorCode: 'TypeError',
        error: expect.objectContaining({
          stack: expect.stringContaining('at '),
          message: 'failed at ~/[name].md'
        })
      })
    )
    const serialized = JSON.stringify(trackTelemetryMock.mock.calls[0])
    // the note filename is gone from the message; home paths in stack frames
    // and message alike are scrubbed
    expect(serialized).not.toContain('private-note')
    expect(serialized).not.toContain('/Users/')
  })

  it('reports a typed code carried by the error, not the class name', () => {
    // #given an IPC failure that arrived with a typed code
    const error = Object.assign(new Error('could not save'), {
      name: 'NoteError',
      code: 'NOTE_WRITE_FAILED'
    })

    // #when tracking it
    trackRendererError('note_save', error)

    // #then the renderer matches main-process fidelity
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'app_error_seen',
      expect.objectContaining({ errorCode: 'NOTE_WRITE_FAILED' })
    )
  })

  it('captures an actionable code and stack for a non-Error rejection reason', () => {
    // #given a rejection whose reason is a bare string — no stack at all
    unregister = registerRendererDiagnostics()

    // #when the window reports it
    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: 'boom at /Users/kaan/secret.md' })
    )

    // #then the reason's type + a synthesized stack are captured
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'app_error_seen',
      expect.objectContaining({
        action: 'unhandled_rejection',
        errorCode: 'Rejection_string',
        error: expect.objectContaining({ stack: expect.stringContaining('at ') })
      })
    )
    expect(loggerErrorMock).toHaveBeenCalledWith('Unhandled promise rejection', expect.any(Error))
    expect(autoSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'unhandled_rejection',
        errorCode: 'Rejection_string',
        stack: expect.stringContaining('at ')
      })
    )
    // #and the reason's text ships redacted rather than dropped (#1989): the
    // home path collapses and the note basename is masked
    const [, options] = trackTelemetryMock.mock.calls[0]
    expect(options.error.message).toBe('boom at ~/[name].md')
  })

  it('captures the error class and source location of a window error with no error object', () => {
    // #given a window error that arrived without `event.error` — previously
    // reported as StringError with an empty stack and nothing to triage
    unregister = registerRendererDiagnostics()

    // #when the window reports it
    window.dispatchEvent(
      Object.assign(new Event('error'), {
        error: null,
        message: 'Uncaught TypeError: n.focus is not a function',
        filename: 'file:///Users/kaan/Memry.app/out/renderer/assets/index-VP6Jd1Vs.js',
        lineno: 121718,
        colno: 22
      })
    )

    // #then the class name and the code location both reach telemetry
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'app_error_seen',
      expect.objectContaining({
        action: 'window_error',
        errorCode: 'TypeError',
        error: expect.objectContaining({
          stack: expect.stringContaining('index-VP6Jd1Vs.js:121718:22')
        })
      })
    )
    expect(loggerErrorMock).toHaveBeenCalledWith('Uncaught window error', expect.any(Error))
    expect(autoSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'window_error',
        errorCode: 'TypeError',
        stack: expect.stringContaining('index-VP6Jd1Vs.js:121718:22')
      })
    )
    // #and the message ships so the issue has a title (#1989), while the
    // username in the filename stays masked
    const [, options] = trackTelemetryMock.mock.calls[0]
    expect(options.error.message).toBe('Uncaught TypeError: n.focus is not a function')
    expect(JSON.stringify(trackTelemetryMock.mock.calls[0])).not.toContain('/Users/kaan')
  })

  it('ignores the benign ResizeObserver loop notice but keeps other window errors', () => {
    // #given the Chromium notice that ResizeObserver deferred notifications a frame
    unregister = registerRendererDiagnostics()

    // #when the window reports it, with and without the trailing period
    for (const message of [
      'ResizeObserver loop completed with undelivered notifications.',
      'ResizeObserver loop completed with undelivered notifications'
    ]) {
      window.dispatchEvent(Object.assign(new Event('error'), { error: null, message }))
    }

    // #then nothing is captured
    expect(trackTelemetryMock).not.toHaveBeenCalled()
    expect(loggerErrorMock).not.toHaveBeenCalled()
    expect(autoSendMock).not.toHaveBeenCalled()

    // #when a different message merely mentioning ResizeObserver arrives
    window.dispatchEvent(
      Object.assign(new Event('error'), {
        error: null,
        message: 'Uncaught TypeError: ResizeObserver loop completed with undelivered notifications.'
      })
    )

    // #then the exact-match filter lets it through
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'app_error_seen',
      expect.objectContaining({ action: 'window_error' })
    )
  })

  it('emits structured renderer logs', () => {
    // #given a warning breadcrumb
    trackRendererLog('warn', 'boot_failed', 'RendererBoot')

    // #then it is a typed telemetry log event
    expect(trackTelemetryMock).toHaveBeenCalledWith('app_log_recorded', {
      surface: 'app',
      action: 'warn',
      objectType: 'log',
      source: 'RendererBoot',
      result: 'failed',
      dimensions: { log_action: 'boot_failed' }
    })
  })

  it('emits renderer-ready launch timing', () => {
    // #given renderer boot completed
    trackRendererReady(64)

    // #then the duration is captured as a launch phase
    expect(trackTelemetryMock).toHaveBeenCalledWith('app_launch_phase_completed', {
      surface: 'app',
      action: 'renderer_ready',
      source: 'renderer',
      result: 'success',
      metrics: { durationMs: 64 }
    })
  })

  it('emits surface-usable launch timing for non-note landing screens', () => {
    trackSurfaceReady('journal', 112.4)

    expect(trackTelemetryMock).toHaveBeenCalledWith('app_launch_phase_completed', {
      surface: 'app',
      action: 'surface_usable',
      objectType: 'journal',
      source: 'renderer',
      result: 'success',
      metrics: { durationMs: 112 }
    })
  })
})
