import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { isAutoSendDiagnosticsEnabled, useTelemetrySettings } from './use-telemetry-settings'

describe('useTelemetrySettings', () => {
  beforeEach(() => {
    const apiMock = window.api as unknown as {
      telemetry: {
        getSettings: ReturnType<typeof vi.fn>
        setEnabled: ReturnType<typeof vi.fn>
      }
    }
    apiMock.telemetry = {
      getSettings: vi.fn().mockResolvedValue({ enabled: true }),
      setEnabled: vi.fn().mockResolvedValue({ success: true })
    }
  })

  it('starts in loading state and resolves to the runtime setting', async () => {
    // #given the runtime reports telemetry enabled
    const { result } = renderHook(() => useTelemetrySettings())

    // #when waiting for the initial load to settle
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    // #then the hook reports the runtime value
    expect(result.current.enabled).toBe(true)
  })

  it('falls back to enabled = false if the runtime reports an error', async () => {
    const apiMock = window.api as unknown as {
      telemetry: { getSettings: ReturnType<typeof vi.fn>; setEnabled: ReturnType<typeof vi.fn> }
    }
    apiMock.telemetry.getSettings.mockRejectedValueOnce(new Error('ipc down'))

    const { result } = renderHook(() => useTelemetrySettings())
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.enabled).toBe(false)
  })

  it('toggles via setEnabled and forwards the new value to the runtime', async () => {
    const setEnabledMock = (
      window.api as unknown as { telemetry: { setEnabled: ReturnType<typeof vi.fn> } }
    ).telemetry.setEnabled

    const { result } = renderHook(() => useTelemetrySettings())
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    await act(async () => {
      await result.current.setEnabled(false)
    })

    expect(setEnabledMock).toHaveBeenCalledWith(false)
    expect(result.current.enabled).toBe(false)
  })

  it('returns false from setEnabled when the IPC fails and keeps the previous value', async () => {
    const apiMock = window.api as unknown as {
      telemetry: { getSettings: ReturnType<typeof vi.fn>; setEnabled: ReturnType<typeof vi.fn> }
    }
    apiMock.telemetry.setEnabled.mockResolvedValueOnce({ success: false, error: 'boom' })

    const { result } = renderHook(() => useTelemetrySettings())
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    let success: boolean | undefined
    await act(async () => {
      success = await result.current.setEnabled(false)
    })

    expect(success).toBe(false)
    expect(result.current.enabled).toBe(true)
  })

  it('does not throw when the IPC layer rejects', async () => {
    const apiMock = window.api as unknown as {
      telemetry: { getSettings: ReturnType<typeof vi.fn>; setEnabled: ReturnType<typeof vi.fn> }
    }
    apiMock.telemetry.setEnabled.mockRejectedValueOnce(new Error('network down'))

    const { result } = renderHook(() => useTelemetrySettings())
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    let success: boolean | undefined
    await act(async () => {
      success = await result.current.setEnabled(false)
    })

    expect(success).toBe(false)
  })
})

describe('isAutoSendDiagnosticsEnabled', () => {
  const setTelemetryMock = (getSettings: ReturnType<typeof vi.fn>) => {
    const apiMock = window.api as unknown as {
      telemetry?: { getSettings: ReturnType<typeof vi.fn> }
    }
    apiMock.telemetry = { getSettings }
  }

  it.each([
    { enabled: true, autoSendDiagnostics: true, expected: true },
    { enabled: true, autoSendDiagnostics: undefined, expected: true },
    { enabled: true, autoSendDiagnostics: false, expected: false },
    { enabled: false, autoSendDiagnostics: true, expected: false },
    { enabled: false, autoSendDiagnostics: undefined, expected: false },
    { enabled: false, autoSendDiagnostics: false, expected: false }
  ])(
    'returns $expected for enabled=$enabled and autoSendDiagnostics=$autoSendDiagnostics',
    async ({ enabled, autoSendDiagnostics, expected }) => {
      setTelemetryMock(vi.fn().mockResolvedValue({ enabled, autoSendDiagnostics }))
      await expect(isAutoSendDiagnosticsEnabled()).resolves.toBe(expected)
    }
  )

  it('returns false when telemetry settings read fails', async () => {
    setTelemetryMock(vi.fn().mockRejectedValue(new Error('ipc down')))
    await expect(isAutoSendDiagnosticsEnabled()).resolves.toBe(false)
  })
})
