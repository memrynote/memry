import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Requested = { payload: { requestId: string; channel: string } }

const mocks = vi.hoisted(() => ({
  logError: vi.fn(),
  operations: {} as Record<string, ReturnType<typeof vi.fn> | undefined>,
  listProviders: vi.fn(),
  getCalendarProviderSettings: vi.fn(),
  agentMcpGetRequest: vi.fn(),
  agentMcpRespond: vi.fn(),
  listeners: [] as ((event: Requested) => void)[]
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: mocks.logError, warn: vi.fn() })
}))

vi.mock('./desktop-api-registry', () => ({
  desktopApiOperation: (operation: string) => mocks.operations[operation] ?? null
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: { listProviders: mocks.listProviders }
}))

vi.mock('@/services/settings-service', () => ({
  settingsService: { getCalendarProviderSettings: mocks.getCalendarProviderSettings }
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({}) }))

vi.mock('../../../generated/bindings', () => ({
  commands: {
    agentMcpGetRequest: mocks.agentMcpGetRequest,
    agentMcpRespond: mocks.agentMcpRespond
  },
  events: {
    agentMcpRequestedEvent: () => ({
      listen: (handler: (event: Requested) => void) => {
        mocks.listeners.push(handler)
        return Promise.resolve(() => undefined)
      }
    })
  }
}))

import { answerDesktopApiRequest, useAgentMcpDesktopApiResponder } from './desktop-api-handler'

const NOTE_LOCKED = 'The owner made this note read-only.'

function localDayIso(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day, 0, 0, 0, 0).toISOString()
}

describe('answerDesktopApiRequest', () => {
  let templatesList: ReturnType<typeof vi.fn>
  let templatesCreate: ReturnType<typeof vi.fn>
  let calendarGetRange: ReturnType<typeof vi.fn>
  let calendarListEvents: ReturnType<typeof vi.fn>
  // #1394: consent is read per provider through the generic settings call.
  let consentByProvider: Record<string, boolean | null>

  beforeEach(() => {
    mocks.logError.mockReset()
    templatesList = vi.fn().mockResolvedValue({ templates: [] })
    templatesCreate = vi.fn().mockResolvedValue({ success: true, template: { id: 't1' } })
    calendarGetRange = vi.fn().mockResolvedValue({ items: [] })
    calendarListEvents = vi.fn().mockResolvedValue({ events: [] })
    consentByProvider = { google: null, ics: null }
    mocks.listProviders.mockReset().mockResolvedValue({
      providers: [{ id: 'google' }, { id: 'ics' }]
    })
    mocks.getCalendarProviderSettings
      .mockReset()
      .mockImplementation(async ({ provider }: { provider: string }) => ({
        agentReadEventsConsent: consentByProvider[provider] ?? null
      }))
    mocks.operations = {
      'templates.list': templatesList,
      'templates.create': templatesCreate,
      'calendar.getRange': calendarGetRange,
      'calendar.listEvents': calendarListEvents
    }
  })

  it('runs an operation through the registry and answers its data', async () => {
    await expect(
      answerDesktopApiRequest({ operation: 'templates.list', args: [] })
    ).resolves.toEqual({ ok: true, data: { templates: [] } })
    expect(templatesList).toHaveBeenCalledWith()

    await expect(
      answerDesktopApiRequest({ operation: 'templates.create', args: [{ name: 'T' }] })
    ).resolves.toEqual({ ok: true, data: { success: true, template: { id: 't1' } } })
    expect(templatesCreate).toHaveBeenCalledWith({ name: 'T' })
  })

  it('rejects operations outside the allowlist, Google integration ones included', async () => {
    for (const operation of ['account.signOut', 'calendar.getProviderStatus']) {
      await expect(answerDesktopApiRequest({ operation, args: [] })).resolves.toEqual({
        ok: false,
        error: { code: 'VALIDATION', message: 'Invalid desktop API request.' }
      })
    }
  })

  it('answers a desktop API error for an operation the registry does not run', async () => {
    await expect(
      answerDesktopApiRequest({ operation: 'bookmarks.list', args: [] })
    ).resolves.toEqual({
      ok: false,
      error: {
        code: 'DESKTOP_API_ERROR',
        message: 'Desktop API operation is not callable: bookmarks.list'
      }
    })
    expect(mocks.logError).toHaveBeenCalled()
  })

  it('passes a lock refusal verbatim, from a command error or an Error', async () => {
    for (const thrown of [
      { kind: 'locked', code: 'note_locked', message: NOTE_LOCKED },
      new Error(NOTE_LOCKED)
    ]) {
      templatesList.mockRejectedValueOnce(thrown)
      await expect(
        answerDesktopApiRequest({ operation: 'templates.list', args: [] })
      ).resolves.toEqual({ ok: false, error: { code: 'DESKTOP_API_ERROR', message: NOTE_LOCKED } })
    }
  })

  it('normalizes positional and stringified calendar range args', async () => {
    const expected = {
      startAt: localDayIso('2026-05-14'),
      endAt: localDayIso('2026-06-15'),
      includeExternal: false,
      externalProviders: []
    }
    await answerDesktopApiRequest({
      operation: 'calendar.getRange',
      args: ['2026-05-14', '2026-06-14']
    })
    expect(calendarGetRange).toHaveBeenLastCalledWith(expected)
    await answerDesktopApiRequest({
      operation: 'calendar.getRange',
      args: ['{"start":"2026-05-14","end":"2026-06-14"}']
    })
    expect(calendarGetRange).toHaveBeenLastCalledWith(expected)
  })

  const range = {
    operation: 'calendar.getRange',
    args: [
      {
        startAt: '2026-05-14T09:00:00.000Z',
        endAt: '2026-05-14T10:00:00.000Z',
        includeUnselectedSources: true,
        includeExternal: true
      }
    ]
  }

  it('omits private calendar filters even when the agent can read the provider', async () => {
    consentByProvider.google = true
    calendarGetRange.mockResolvedValue({
      items: [{ title: 'Dinner', tags: ['family'], projectIds: ['home'] }]
    })
    await expect(answerDesktopApiRequest(range)).resolves.toEqual({
      ok: true,
      data: { items: [{ title: 'Dinner' }] }
    })
  })

  it('keeps every provider out until the user consented to it, ignoring caller flags', async () => {
    await answerDesktopApiRequest(range)
    expect(calendarGetRange).toHaveBeenLastCalledWith({
      startAt: '2026-05-14T09:00:00.000Z',
      endAt: '2026-05-14T10:00:00.000Z',
      includeExternal: false,
      externalProviders: []
    })

    consentByProvider.google = false
    await answerDesktopApiRequest(range)
    expect(calendarGetRange).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeExternal: false, externalProviders: [] })
    )

    consentByProvider.google = true
    await answerDesktopApiRequest(range)
    expect(calendarGetRange).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeExternal: true, externalProviders: ['google'] })
    )

    consentByProvider.google = false
    consentByProvider.ics = true
    await answerDesktopApiRequest(range)
    expect(calendarGetRange).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeExternal: true, externalProviders: ['ics'] })
    )
  })

  it('keeps external events out when the consent lookup fails', async () => {
    consentByProvider.google = true
    mocks.getCalendarProviderSettings.mockRejectedValue(new Error('settings unavailable'))
    await answerDesktopApiRequest(range)
    expect(calendarGetRange).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeExternal: false, externalProviders: [] })
    )
  })

  it('parses calendar event list args, falling back to none', async () => {
    for (const [args, expected] of [
      [['{}'], {}],
      [[{ includeArchived: true }], { includeArchived: true }],
      [['not-json'], {}]
    ] as const) {
      await answerDesktopApiRequest({ operation: 'calendar.listEvents', args: [...args] })
      expect(calendarListEvents).toHaveBeenLastCalledWith(expected)
    }
  })
})

describe('useAgentMcpDesktopApiResponder', () => {
  beforeEach(() => {
    mocks.listeners.length = 0
    mocks.agentMcpRespond.mockReset().mockResolvedValue(true)
    mocks.agentMcpGetRequest.mockReset()
    mocks.operations = { 'templates.list': vi.fn().mockResolvedValue({ templates: [] }) }
  })

  it('answers only its own channel', async () => {
    renderHook(() => useAgentMcpDesktopApiResponder())
    await waitFor(() => expect(mocks.listeners).toHaveLength(1))
    mocks.agentMcpGetRequest.mockResolvedValue({ operation: 'templates.list', args: [] })

    mocks.listeners[0]({ payload: { requestId: 'other', channel: 'agent_mcp:canvas_write' } })
    mocks.listeners[0]({ payload: { requestId: 'r1', channel: 'agent_mcp:desktop_api' } })

    await waitFor(() =>
      expect(mocks.agentMcpRespond).toHaveBeenCalledWith('r1', {
        ok: true,
        data: { templates: [] }
      })
    )
    expect(mocks.agentMcpGetRequest).toHaveBeenCalledTimes(1)
  })

  it('does not subscribe when disabled', () => {
    renderHook(() => useAgentMcpDesktopApiResponder({ enabled: false }))
    expect(mocks.listeners).toHaveLength(0)
  })
})
