import { isAutoSendDiagnosticsEnabled } from '@/hooks/use-telemetry-settings'
import { createLogger } from '@/lib/logger'
import { diagnosticsService, type DiagnosticTrigger } from '@/services/diagnostics-service'

const log = createLogger('AutoDiagnostics')

export type AutoDiagnosticOutcome = 'sent' | 'throttled' | 'disabled' | 'failed'

export interface AutoDiagnosticReporterDeps {
  isEnabled: () => Promise<boolean>
  previewReport: typeof diagnosticsService.previewReport
  sendReport: typeof diagnosticsService.sendReport
  now?: () => number
  perKeyCooldownMs?: number
  globalCooldownMs?: number
  maxPerSession?: number
}

const DEFAULT_PER_KEY_COOLDOWN_MS = 60_000
const DEFAULT_GLOBAL_COOLDOWN_MS = 15_000
const DEFAULT_MAX_PER_SESSION = 5

export function createAutoDiagnosticReporter(
  deps: AutoDiagnosticReporterDeps
): (trigger: DiagnosticTrigger) => Promise<AutoDiagnosticOutcome> {
  const now = deps.now ?? (() => Date.now())
  const perKeyCooldownMs = deps.perKeyCooldownMs ?? DEFAULT_PER_KEY_COOLDOWN_MS
  const globalCooldownMs = deps.globalCooldownMs ?? DEFAULT_GLOBAL_COOLDOWN_MS
  const maxPerSession = deps.maxPerSession ?? DEFAULT_MAX_PER_SESSION

  let sentCount = 0
  let lastGlobalSentAt = -Infinity
  const lastKeySentAt = new Map<string, number>()
  let inFlight = false

  return async (trigger: DiagnosticTrigger): Promise<AutoDiagnosticOutcome> => {
    let enabled = false
    try {
      enabled = await deps.isEnabled()
    } catch {
      return 'disabled'
    }
    if (!enabled) return 'disabled'

    const key = `${trigger.source}|${trigger.errorCode ?? 'unknown'}`
    const current = now()
    if (inFlight || sentCount >= maxPerSession) return 'throttled'
    if (current - lastGlobalSentAt < globalCooldownMs) return 'throttled'
    const lastKeyAt = lastKeySentAt.get(key)
    if (lastKeyAt !== undefined && current - lastKeyAt < perKeyCooldownMs) return 'throttled'

    inFlight = true
    try {
      const preview = await deps.previewReport(trigger)
      if (!preview.success) {
        const failedAt = now()
        lastGlobalSentAt = failedAt
        lastKeySentAt.set(key, failedAt)
        log.warn('Auto diagnostic report preview failed', { error: preview.error })
        return 'failed'
      }
      const sent = await deps.sendReport(preview.report)
      if (!sent.success) {
        const failedAt = now()
        lastGlobalSentAt = failedAt
        lastKeySentAt.set(key, failedAt)
        log.warn('Auto diagnostic report send failed', { error: sent.error })
        return 'failed'
      }
      const sentAt = now()
      sentCount += 1
      lastGlobalSentAt = sentAt
      lastKeySentAt.set(key, sentAt)
      log.info('Auto diagnostic report sent', { incidentId: sent.incidentId })
      return 'sent'
    } catch (error) {
      const failedAt = now()
      lastGlobalSentAt = failedAt
      lastKeySentAt.set(key, failedAt)
      log.warn('Auto diagnostic report failed', error)
      return 'failed'
    } finally {
      inFlight = false
    }
  }
}

export const autoSendDiagnosticReport = createAutoDiagnosticReporter({
  isEnabled: isAutoSendDiagnosticsEnabled,
  previewReport: (trigger) => diagnosticsService.previewReport(trigger),
  sendReport: (report) => diagnosticsService.sendReport(report)
})
