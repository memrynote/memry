import { describe, expect, it, vi } from 'vitest'
import type { DiagnosticReport } from '@memry/contracts/diagnostics-api'

import { createAutoDiagnosticReporter } from './auto-diagnostics'

const fakeReport = { incidentId: 'MEMRY-TEST1234' } as unknown as DiagnosticReport

describe('createAutoDiagnosticReporter', () => {
  it('returns disabled without consuming quota or cooldown when auto-send is off', async () => {
    let enabled = false
    const clock = 10_000
    const previewReport = vi.fn().mockResolvedValue({ success: true, report: fakeReport })
    const sendReport = vi.fn().mockResolvedValue({ success: true, incidentId: 'MEMRY-TEST1234' })
    const report = createAutoDiagnosticReporter({
      isEnabled: async () => enabled,
      previewReport,
      sendReport,
      now: () => clock
    })

    await expect(report({ source: 'window_error', errorCode: 'TypeError' })).resolves.toBe(
      'disabled'
    )
    expect(previewReport).not.toHaveBeenCalled()
    expect(sendReport).not.toHaveBeenCalled()

    // Enabling immediately sends without being blocked by the prior disabled attempt.
    enabled = true
    await expect(report({ source: 'window_error', errorCode: 'TypeError' })).resolves.toBe('sent')
    expect(sendReport).toHaveBeenCalledTimes(1)
  })

  it('enforces global cooldown and per-key cooldown', async () => {
    let clock = 100_000
    const previewReport = vi.fn().mockResolvedValue({ success: true, report: fakeReport })
    const sendReport = vi.fn().mockResolvedValue({ success: true, incidentId: 'MEMRY-TEST1234' })
    const report = createAutoDiagnosticReporter({
      isEnabled: async () => true,
      previewReport,
      sendReport,
      now: () => clock,
      globalCooldownMs: 15_000,
      perKeyCooldownMs: 60_000,
      maxPerSession: 5
    })

    await expect(report({ source: 'tab_error_boundary', errorCode: 'TypeError' })).resolves.toBe(
      'sent'
    )

    // Different trigger inside the 15s global cooldown is throttled.
    clock += 10_000
    await expect(report({ source: 'window_error', errorCode: 'RangeError' })).resolves.toBe(
      'throttled'
    )

    // After global cooldown, a different key sends, while the same key stays inside 60s cooldown.
    clock += 6_000
    await expect(report({ source: 'tab_error_boundary', errorCode: 'TypeError' })).resolves.toBe(
      'throttled'
    )
    await expect(report({ source: 'window_error', errorCode: 'RangeError' })).resolves.toBe('sent')

    // After 60s from the first send (and 15s after the second), the first key can send again.
    clock += 45_000
    await expect(report({ source: 'tab_error_boundary', errorCode: 'TypeError' })).resolves.toBe(
      'sent'
    )
    expect(sendReport).toHaveBeenCalledTimes(3)
  })

  it('deduplicates concurrent triggers while a send is in flight', async () => {
    let resolvePreview: ((value: { success: true; report: DiagnosticReport }) => void) | undefined
    const previewReport = vi.fn(
      () =>
        new Promise<{ success: true; report: DiagnosticReport }>((resolve) => {
          resolvePreview = resolve
        })
    )
    const sendReport = vi.fn().mockResolvedValue({ success: true, incidentId: 'MEMRY-TEST1234' })
    const report = createAutoDiagnosticReporter({
      isEnabled: async () => true,
      previewReport,
      sendReport,
      now: () => 50_000
    })

    const first = report({ source: 'window_error', errorCode: 'TypeError' })
    const second = report({ source: 'tab_error_boundary', errorCode: 'TypeError' })

    // Wait for both to pass isEnabled() and let first enter previewReport.
    await Promise.resolve()
    await Promise.resolve()
    resolvePreview?.({ success: true, report: fakeReport })

    await expect(first).resolves.toBe('sent')
    await expect(second).resolves.toBe('throttled')
    expect(previewReport).toHaveBeenCalledTimes(1)
    expect(sendReport).toHaveBeenCalledTimes(1)
  })

  it('enforces maxPerSession cap', async () => {
    let clock = 0
    const previewReport = vi.fn().mockResolvedValue({ success: true, report: fakeReport })
    const sendReport = vi.fn().mockResolvedValue({ success: true, incidentId: 'MEMRY-TEST1234' })
    const report = createAutoDiagnosticReporter({
      isEnabled: async () => true,
      previewReport,
      sendReport,
      now: () => clock,
      maxPerSession: 2
    })

    await expect(report({ source: 'window_error', errorCode: 'E1' })).resolves.toBe('sent')
    clock += 20_000
    await expect(report({ source: 'window_error', errorCode: 'E2' })).resolves.toBe('sent')
    clock += 20_000
    await expect(report({ source: 'window_error', errorCode: 'E3' })).resolves.toBe('throttled')
    expect(sendReport).toHaveBeenCalledTimes(2)
  })

  it('applies cooldown backoff without consuming session quota when preview or send fails', async () => {
    let clock = 100_000
    const previewReport = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'unavailable' })
      .mockResolvedValue({ success: true, report: fakeReport })
    const sendReport = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'offline' })
      .mockResolvedValue({ success: true, incidentId: 'MEMRY-TEST1234' })

    const report = createAutoDiagnosticReporter({
      isEnabled: async () => true,
      previewReport,
      sendReport,
      now: () => clock,
      maxPerSession: 1
    })

    await expect(report({ source: 'editor_error_boundary', errorCode: 'E1' })).resolves.toBe(
      'failed'
    )
    // Immediate retry during offline/failure cooldown is throttled rather than hammering IPC.
    await expect(report({ source: 'editor_error_boundary', errorCode: 'E1' })).resolves.toBe(
      'throttled'
    )
    clock += 60_000
    await expect(report({ source: 'editor_error_boundary', errorCode: 'E1' })).resolves.toBe(
      'failed'
    )
    clock += 60_000
    // Session quota of 1 is still available after failed attempts once cooldown elapses.
    await expect(report({ source: 'editor_error_boundary', errorCode: 'E1' })).resolves.toBe('sent')
    expect(sendReport).toHaveBeenCalledTimes(2)
  })
})
