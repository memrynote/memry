import { settingsService } from '@/services/settings-service'

export type VoiceRecordingReadiness = Awaited<
  ReturnType<typeof settingsService.getVoiceRecordingReadiness>
>

export function getVoiceRecordingSettingsTarget(
  readiness: VoiceRecordingReadiness
): 'ai:on-device' | 'ai:voice-local-model' {
  return readiness.reason === 'missing-model' ? 'ai:voice-local-model' : 'ai:on-device'
}

export async function ensureVoiceRecordingReady(
  onBlocked: (readiness: VoiceRecordingReadiness) => void | Promise<void>
): Promise<boolean> {
  const readiness = await settingsService.getVoiceRecordingReadiness()

  if (readiness.ready) {
    return true
  }

  await onBlocked(readiness)
  return false
}
