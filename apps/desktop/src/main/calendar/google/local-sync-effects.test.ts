import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarChannels } from '@memry/contracts/ipc-channels'

const { syncLocalSourceToProvider, broadcastToAllWindows } = vi.hoisted(() => ({
  syncLocalSourceToProvider: vi.fn(),
  broadcastToAllWindows: vi.fn()
}))

vi.mock('../provider/write-dispatch', () => ({ syncLocalSourceToProvider }))
vi.mock('../../lib/window-broadcast', () => ({ broadcastToAllWindows }))
vi.mock('../../database', () => ({ requireDatabase: vi.fn(() => ({})) }))
vi.mock('../../telemetry/diagnostics', () => ({ trackMainError: vi.fn() }))

import { scheduleGoogleCalendarSourceSync } from './local-sync-effects'

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status })
}

describe('scheduleGoogleCalendarSourceSync', () => {
  beforeEach(() => {
    syncLocalSourceToProvider.mockReset()
    broadcastToAllWindows.mockReset()
  })

  it('tells the windows when the provider refuses the write for good (#7367)', async () => {
    syncLocalSourceToProvider.mockRejectedValueOnce(httpError(403, 'Calendar is read-only'))

    scheduleGoogleCalendarSourceSync({ sourceType: 'event', sourceId: 'event-1' })

    await vi.waitFor(() =>
      expect(broadcastToAllWindows).toHaveBeenCalledWith(CalendarChannels.events.WRITE_FAILED, {
        sourceType: 'event',
        sourceId: 'event-1',
        message: 'Calendar is read-only'
      })
    )
  })

  it.each([
    ['a rate limit', httpError(429, 'Too many requests')],
    ['a server error', httpError(503, 'Unavailable')],
    ['no network', new Error('fetch failed')]
  ])('stays quiet on %s, which the next change retries', async (_label, error) => {
    syncLocalSourceToProvider.mockRejectedValueOnce(error)

    scheduleGoogleCalendarSourceSync({ sourceType: 'event', sourceId: 'event-1' })

    await vi.waitFor(() => expect(syncLocalSourceToProvider).toHaveBeenCalled())
    await new Promise((resolve) => setImmediate(resolve))
    expect(broadcastToAllWindows).not.toHaveBeenCalled()
  })
})
