import { useCallback, useEffect, useState } from 'react'

import { telemetryService } from '@/services/app-services'
import { createLogger } from '@/lib/logger'

const logger = createLogger('UseTelemetrySettings')

export interface UseTelemetrySettingsReturn {
  enabled: boolean
  isLoading: boolean
  setEnabled: (enabled: boolean) => Promise<boolean>
  /** Error screens send a diagnostic report without asking. Defaults to on. */
  autoSendDiagnostics: boolean
  setAutoSendDiagnostics: (enabled: boolean) => Promise<boolean>
}

/** Reads whether automatic diagnostic reports may leave the device; gated on telemetry.enabled. */
export async function isAutoSendDiagnosticsEnabled(): Promise<boolean> {
  try {
    const result = await telemetryService.getSettings()
    return result.enabled && result.autoSendDiagnostics !== false
  } catch (error) {
    logger.warn('Failed to read auto-send diagnostics setting', error)
    return false
  }
}

export function useTelemetrySettings(): UseTelemetrySettingsReturn {
  const [enabled, setEnabledState] = useState(false)
  const [autoSendDiagnostics, setAutoSendState] = useState(true)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    let mounted = true
    const load = async (): Promise<void> => {
      try {
        const result = await telemetryService.getSettings()
        if (mounted) {
          setEnabledState(result.enabled)
          setAutoSendState(result.autoSendDiagnostics !== false)
        }
      } catch (error) {
        logger.warn('Failed to load telemetry settings; falling back to disabled', error)
      } finally {
        if (mounted) setIsLoading(false)
      }
    }
    void load()
    return () => {
      mounted = false
    }
  }, [])

  const setEnabled = useCallback(async (next: boolean): Promise<boolean> => {
    try {
      const result = await telemetryService.setEnabled(next)
      if (!result.success) {
        logger.warn('Failed to update telemetry setting', { error: result.error })
        return false
      }
      setEnabledState(next)
      return true
    } catch (error) {
      logger.warn('Failed to update telemetry setting', error)
      return false
    }
  }, [])

  const setAutoSendDiagnostics = useCallback(async (next: boolean): Promise<boolean> => {
    try {
      const result = await telemetryService.setAutoSendDiagnostics(next)
      if (!result.success) {
        logger.warn('Failed to update auto-send diagnostics setting', { error: result.error })
        return false
      }
      setAutoSendState(next)
      return true
    } catch (error) {
      logger.warn('Failed to update auto-send diagnostics setting', error)
      return false
    }
  }, [])

  return { enabled, isLoading, setEnabled, autoSendDiagnostics, setAutoSendDiagnostics }
}
