import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { settingsService } from '@/services/settings-service'
import {
  ensureVoiceRecordingReady,
  getVoiceRecordingSettingsTarget
} from './voice-recording-readiness'

vi.mock('@/services/settings-service', () => ({
  settingsService: { getVoiceRecordingReadiness: vi.fn() }
}))

const realApi = window.api

describe('ensureVoiceRecordingReady', () => {
  // Readiness comes from the generated bindings through the settings service,
  // never from the Electron preload bridge.
  beforeEach(() => {
    vi.mocked(settingsService.getVoiceRecordingReadiness).mockReset()
    window.api = undefined as unknown as typeof window.api
  })

  afterEach(() => {
    window.api = realApi
  })

  it('returns true when the selected provider is ready', async () => {
    vi.mocked(settingsService.getVoiceRecordingReadiness).mockResolvedValue({
      ready: true,
      provider: 'local'
    })

    const onBlocked = vi.fn()
    const ready = await ensureVoiceRecordingReady(onBlocked)

    expect(ready).toBe(true)
    expect(onBlocked).not.toHaveBeenCalled()
  })

  it('redirects when the selected provider is not ready', async () => {
    const readiness = {
      ready: false,
      provider: 'local',
      reason: 'missing-model',
      message: 'Download Whisper Small in Settings to record voice memos.'
    } as const
    vi.mocked(settingsService.getVoiceRecordingReadiness).mockResolvedValue(readiness)

    const onBlocked = vi.fn()
    const ready = await ensureVoiceRecordingReady(onBlocked)

    expect(ready).toBe(false)
    expect(onBlocked).toHaveBeenCalledWith(readiness)
  })

  it('only focuses the local model target for missing local models', () => {
    expect(
      getVoiceRecordingSettingsTarget({
        ready: false,
        provider: 'local',
        reason: 'missing-model'
      })
    ).toBe('ai:voice-local-model')
    expect(
      getVoiceRecordingSettingsTarget({
        ready: false,
        provider: 'openai',
        reason: 'missing-api-key'
      })
    ).toBe('ai:on-device')
  })
})
