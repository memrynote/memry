import { calendarRpc } from '@memry/rpc/calendar'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const commands = vi.hoisted(() => ({
  calendarGetRange: vi.fn(),
  calendarSearchEvents: vi.fn(),
  calendarCreateEvent: vi.fn(),
  calendarGetEvent: vi.fn(),
  calendarUpdateEvent: vi.fn(),
  calendarDeleteEvent: vi.fn(),
  calendarListLinkedNotes: vi.fn(),
  calendarGetExternalEvent: vi.fn(),
  calendarPromoteExternalEvent: vi.fn(),
  calendarListSources: vi.fn(),
  calendarUpdateSourceSelection: vi.fn(),
  calendarConnectProvider: vi.fn(),
  calendarDisconnectProvider: vi.fn(),
  calendarRefreshProvider: vi.fn(),
  calendarDiscoverProviderCalendars: vi.fn(),
  calendarCheckProviderWriterCompat: vi.fn(),
  calendarSubscribeIcs: vi.fn(),
  calendarRefreshIcs: vi.fn(),
  calendarUnsubscribeIcs: vi.fn(),
  calendarUpdateIcs: vi.fn(),
  calendarOpenOsSettings: vi.fn(),
  calendarRetrySourceSync: vi.fn(),
  calendarListProviders: vi.fn(),
  calendarGetProviderStatus: vi.fn(),
  calendarListProviderCalendars: vi.fn(),
  calendarSetDefaultProviderCalendar: vi.fn()
}))

// The change event's last listener, for a test to send a payload through.
const listeners = vi.hoisted(() => new Set<(event: { payload: unknown }) => void>())
const events = vi.hoisted(() => ({
  calendarChangedEvent: {
    listen: async (handler: (event: { payload: unknown }) => void) => {
      listeners.add(handler)
      return () => listeners.delete(handler)
    }
  }
}))

vi.mock('../../../generated/bindings', () => ({ commands, events }))

import {
  calendarService,
  connectGoogleCalendarProvider,
  disconnectGoogleCalendarProvider,
  getGoogleCalendarStatus,
  listGoogleCalendars,
  onCalendarChanged,
  promoteExternalCalendarEvent,
  refreshGoogleCalendarProvider,
  retryGoogleCalendarSourceSync,
  setDefaultGoogleCalendar,
  updateGoogleCalendarSourceSelection
} from './calendar-service'

const RANGE = { startAt: '2026-05-01T00:00:00.000Z', endAt: '2026-06-01T00:00:00.000Z' }
const refusal = { kind: 'storage', code: 'storage_failed', message: 'disk is full' }

describe('calendar-service', () => {
  let api: { calendar: Record<string, ReturnType<typeof vi.fn>> }

  beforeEach(() => {
    for (const command of Object.values(commands)) command.mockReset()
    listeners.clear()
    api = {
      calendar: {
        getRange: vi.fn(),
        getProviderStatus: vi.fn().mockResolvedValue({ connected: true }),
        connectProvider: vi.fn().mockResolvedValue({ success: true }),
        disconnectProvider: vi.fn().mockResolvedValue({ success: true }),
        refreshProvider: vi.fn().mockResolvedValue({ success: true }),
        listGoogleCalendars: vi.fn().mockResolvedValue({ calendars: [] }),
        setDefaultGoogleCalendar: vi.fn().mockResolvedValue({ success: true }),
        retrySourceSync: vi.fn(),
        retryGoogleCalendarSourceSync: vi.fn()
      }
    }
    Object.assign(window, { api })
  })

  it('reads the range, events, sources and linked notes from the Rust commands', async () => {
    commands.calendarGetRange.mockResolvedValue({ items: [] })
    commands.calendarSearchEvents.mockResolvedValue({ events: [] })
    commands.calendarGetEvent.mockResolvedValue(null)
    commands.calendarListSources.mockResolvedValue({ sources: [] })
    commands.calendarListLinkedNotes.mockResolvedValue({ notes: [] })
    commands.calendarGetExternalEvent.mockResolvedValue({ event: null })

    await expect(
      calendarService.getRange({ ...RANGE, includeUnselectedSources: true })
    ).resolves.toEqual({ items: [] })
    await expect(calendarService.searchEvents({ query: 'standup' })).resolves.toEqual({
      events: []
    })
    await expect(calendarService.getEvent('event-1')).resolves.toBeNull()
    await expect(calendarService.listSources()).resolves.toEqual({ sources: [] })
    await expect(
      calendarService.listLinkedNotes({ sourceType: 'event', sourceId: 'event-1' })
    ).resolves.toEqual({ notes: [] })
    await expect(calendarService.getExternalEvent({ externalEventId: 'ext-1' })).resolves.toEqual({
      event: null
    })

    expect(commands.calendarGetRange).toHaveBeenCalledWith({
      ...RANGE,
      includeUnselectedSources: true
    })
    expect(commands.calendarSearchEvents).toHaveBeenCalledWith({ query: 'standup' })
    expect(commands.calendarGetEvent).toHaveBeenCalledWith('event-1')
    expect(commands.calendarListSources).toHaveBeenCalledWith({})
    expect(api.calendar.getRange).not.toHaveBeenCalled()
  })

  it('answers a mutation that failed in Rust with success false and the reason', async () => {
    commands.calendarCreateEvent.mockRejectedValue(refusal)
    commands.calendarUpdateEvent.mockRejectedValue(refusal)
    commands.calendarDeleteEvent.mockRejectedValue(refusal)
    commands.calendarPromoteExternalEvent.mockRejectedValue(refusal)
    commands.calendarUpdateSourceSelection.mockRejectedValue(refusal)

    await expect(
      calendarService.createEvent({ title: 'Standup', startAt: RANGE.startAt, timezone: 'UTC' })
    ).resolves.toEqual({ success: false, event: null, error: 'disk is full' })
    await expect(calendarService.updateEvent({ id: 'event-1', title: 'x' })).resolves.toEqual({
      success: false,
      event: null,
      error: 'disk is full'
    })
    await expect(calendarService.deleteEvent('event-1')).resolves.toEqual({
      success: false,
      error: 'disk is full'
    })
    await expect(promoteExternalCalendarEvent({ externalEventId: 'ext-1' })).resolves.toEqual({
      success: false,
      eventId: null,
      error: 'disk is full'
    })
    await expect(
      updateGoogleCalendarSourceSelection({ id: 'source-1', isSelected: true })
    ).resolves.toEqual({ success: false, source: null, error: 'disk is full' })
  })

  it('passes a mutation answer through as the command sent it', async () => {
    const event = { id: 'event-1', title: 'Standup' }
    commands.calendarCreateEvent.mockResolvedValue({ success: true, event })
    commands.calendarDeleteEvent.mockResolvedValue({ success: false, error: 'Event not found' })

    await expect(
      calendarService.createEvent({ title: 'Standup', startAt: RANGE.startAt, timezone: 'UTC' })
    ).resolves.toEqual({ success: true, event })
    await expect(calendarService.deleteEvent('event-1')).resolves.toEqual({
      success: false,
      error: 'Event not found'
    })
  })

  it('lists Google calendars and sets the Google default through the Rust provider commands', async () => {
    const primary = { id: 'primary', title: 'Me', timezone: 'UTC', color: null, isPrimary: true }
    commands.calendarListProviderCalendars.mockResolvedValue({
      provider: 'google',
      calendars: [primary],
      primary,
      currentDefaultId: null
    })
    commands.calendarSetDefaultProviderCalendar
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(refusal)

    await expect(listGoogleCalendars()).resolves.toEqual({
      calendars: [primary],
      primary,
      currentDefaultId: null
    })
    await expect(
      setDefaultGoogleCalendar({ calendarId: 'primary', markOnboardingComplete: true })
    ).resolves.toEqual({ success: true })
    await expect(setDefaultGoogleCalendar({ calendarId: null })).resolves.toEqual({
      success: false,
      error: 'disk is full'
    })

    expect(commands.calendarListProviderCalendars).toHaveBeenCalledWith({ provider: 'google' })
    expect(commands.calendarSetDefaultProviderCalendar).toHaveBeenNthCalledWith(1, {
      provider: 'google',
      calendarId: 'primary',
      markOnboardingComplete: true
    })
    expect(commands.calendarSetDefaultProviderCalendar).toHaveBeenNthCalledWith(2, {
      provider: 'google',
      calendarId: null,
      markOnboardingComplete: undefined
    })
    expect(api.calendar.listGoogleCalendars).not.toHaveBeenCalled()
    expect(api.calendar.setDefaultGoogleCalendar).not.toHaveBeenCalled()
  })

  it('rejects a Google calendar list the command refused', async () => {
    commands.calendarListProviderCalendars.mockRejectedValue(refusal)

    await expect(listGoogleCalendars()).rejects.toEqual(refusal)
  })

  it('lists providers, their status, calendars and default target from the Rust commands', async () => {
    const providers = [{ id: 'caldav', capabilities: { supportsWrite: true } }]
    const listed = {
      provider: 'caldav',
      calendars: [{ id: 'https://dav/w/', title: 'Work', timezone: null, color: null }],
      primary: null,
      currentDefaultId: null
    }
    commands.calendarListProviders.mockResolvedValue({ providers })
    commands.calendarGetProviderStatus.mockResolvedValue({ provider: 'google', connected: true })
    commands.calendarListProviderCalendars.mockResolvedValue(listed)
    commands.calendarSetDefaultProviderCalendar.mockResolvedValue({ success: true })

    await expect(calendarService.listProviders()).resolves.toEqual({ providers })
    await expect(getGoogleCalendarStatus()).resolves.toEqual({
      provider: 'google',
      connected: true
    })
    await expect(
      calendarService.getProviderStatus({ provider: 'caldav', includeCapabilities: true })
    ).resolves.toEqual({ provider: 'google', connected: true })
    await expect(calendarService.listProviderCalendars({ provider: 'caldav' })).resolves.toEqual(
      listed
    )
    await expect(
      calendarService.setDefaultProviderCalendar({
        provider: 'caldav',
        calendarId: 'https://dav/w/'
      })
    ).resolves.toEqual({ success: true })

    expect(commands.calendarGetProviderStatus).toHaveBeenCalledWith({ provider: 'google' })
    expect(commands.calendarGetProviderStatus).toHaveBeenCalledWith({
      provider: 'caldav',
      includeCapabilities: true
    })
    expect(commands.calendarListProviderCalendars).toHaveBeenCalledWith({ provider: 'caldav' })
    expect(commands.calendarSetDefaultProviderCalendar).toHaveBeenCalledWith({
      provider: 'caldav',
      calendarId: 'https://dav/w/'
    })
    expect(api.calendar.getProviderStatus).not.toHaveBeenCalled()
  })

  it('answers a default target the command refused with success false and the reason', async () => {
    commands.calendarSetDefaultProviderCalendar.mockRejectedValue(refusal)
    commands.calendarListProviderCalendars.mockRejectedValue(refusal)

    await expect(
      calendarService.setDefaultProviderCalendar({ provider: 'caldav', calendarId: null })
    ).resolves.toEqual({ success: false, error: 'disk is full' })
    await expect(calendarService.listProviderCalendars({ provider: 'caldav' })).rejects.toEqual(
      refusal
    )
  })

  it('retries one source through calendar_retry_source_sync, Google rows Google-only', async () => {
    const SOURCE = { id: 'google-calendar:work', provider: 'google', syncStatus: 'ok' }
    commands.calendarRetrySourceSync.mockResolvedValue({ success: true, source: SOURCE })

    await expect(calendarService.retrySourceSync({ sourceId: 'caldav-1' })).resolves.toEqual({
      success: true,
      source: SOURCE
    })
    await expect(retryGoogleCalendarSourceSync({ sourceId: SOURCE.id })).resolves.toEqual({
      success: true,
      source: SOURCE
    })
    expect(commands.calendarRetrySourceSync).toHaveBeenNthCalledWith(1, { sourceId: 'caldav-1' })
    expect(commands.calendarRetrySourceSync).toHaveBeenNthCalledWith(2, {
      sourceId: SOURCE.id,
      googleOnly: true
    })
    expect(api.calendar.retrySourceSync).not.toHaveBeenCalled()
    expect(api.calendar.retryGoogleCalendarSourceSync).not.toHaveBeenCalled()
  })

  it('answers a retry that failed with the failure, thrown or answered', async () => {
    const failed = { success: false, source: { id: 's-1', syncStatus: 'error' }, error: 'offline' }
    commands.calendarRetrySourceSync.mockResolvedValueOnce(failed).mockRejectedValueOnce(refusal)

    await expect(retryGoogleCalendarSourceSync({ sourceId: 's-1' })).resolves.toEqual(failed)
    await expect(calendarService.retrySourceSync({ sourceId: 's-1' })).resolves.toEqual({
      success: false,
      source: null,
      error: 'disk is full'
    })
  })

  describe('provider actions', () => {
    const STATUS = {
      provider: 'caldav',
      connected: true,
      hasLocalAuth: true,
      account: null,
      accounts: [],
      calendars: { total: 2, selected: 2, memryManaged: 0 },
      lastSyncedAt: null
    }
    const CONNECTION = {
      kind: 'basic' as const,
      serverUrl: 'https://dav.example.com',
      username: 'kaan',
      password: 'secret',
      preset: 'generic',
      acknowledgeOutdatedDevices: true
    }

    it('connects through calendar_connect_provider with the connection the form sent', async () => {
      commands.calendarConnectProvider.mockResolvedValue({ success: true, status: STATUS })

      await expect(
        calendarService.connectProvider({ provider: 'caldav', connection: CONNECTION })
      ).resolves.toEqual({ success: true, status: STATUS })
      await expect(connectGoogleCalendarProvider()).resolves.toEqual({
        success: true,
        status: STATUS
      })
      expect(commands.calendarConnectProvider).toHaveBeenCalledWith({
        provider: 'caldav',
        connection: CONNECTION
      })
      expect(commands.calendarConnectProvider).toHaveBeenCalledWith({ provider: 'google' })
      expect(api.calendar.connectProvider).not.toHaveBeenCalled()
    })

    it('hands a refused connect its code, which the form localizes', async () => {
      const refused = {
        success: false,
        status: { ...STATUS, connected: false },
        error: 'unauthorized',
        errorCode: 'unauthorized'
      }
      commands.calendarConnectProvider.mockResolvedValue(refused)

      await expect(
        calendarService.connectProvider({ provider: 'caldav', connection: CONNECTION })
      ).resolves.toEqual(refused)
    })

    it('disconnects one account or every account through calendar_disconnect_provider', async () => {
      commands.calendarDisconnectProvider.mockResolvedValue({ success: true, status: STATUS })

      await expect(
        calendarService.disconnectProvider({ provider: 'caldav', accountId: 'account-1' })
      ).resolves.toEqual({ success: true, status: STATUS })
      await expect(disconnectGoogleCalendarProvider()).resolves.toEqual({
        success: true,
        status: STATUS
      })
      expect(commands.calendarDisconnectProvider).toHaveBeenNthCalledWith(1, {
        provider: 'caldav',
        accountId: 'account-1'
      })
      expect(commands.calendarDisconnectProvider).toHaveBeenNthCalledWith(2, {
        provider: 'google'
      })
      expect(api.calendar.disconnectProvider).not.toHaveBeenCalled()
    })

    it('refreshes through calendar_refresh_provider and keeps a sync failure answer', async () => {
      const failed = { success: false, status: STATUS, error: 'boom', errorCode: 'sync_failed' }
      commands.calendarRefreshProvider.mockResolvedValue(failed)

      await expect(
        calendarService.refreshProvider({ provider: 'apple-eventkit' })
      ).resolves.toEqual(failed)
      await expect(refreshGoogleCalendarProvider()).resolves.toEqual(failed)
      expect(commands.calendarRefreshProvider).toHaveBeenCalledWith({
        provider: 'apple-eventkit'
      })
      expect(commands.calendarRefreshProvider).toHaveBeenCalledWith({ provider: 'google' })
      expect(api.calendar.refreshProvider).not.toHaveBeenCalled()
    })

    it('rejects with the command error, which the forms show', async () => {
      commands.calendarConnectProvider.mockRejectedValue(refusal)
      commands.calendarDisconnectProvider.mockRejectedValue(refusal)
      commands.calendarRefreshProvider.mockRejectedValue(refusal)
      commands.calendarDiscoverProviderCalendars.mockRejectedValue(refusal)
      commands.calendarCheckProviderWriterCompat.mockRejectedValue(refusal)

      await expect(calendarService.connectProvider({ provider: 'caldav' })).rejects.toBe(refusal)
      await expect(calendarService.disconnectProvider({ provider: 'caldav' })).rejects.toBe(refusal)
      await expect(calendarService.refreshProvider({ provider: 'caldav' })).rejects.toBe(refusal)
      await expect(
        calendarService.discoverProviderCalendars({ provider: 'caldav', connection: CONNECTION })
      ).rejects.toBe(refusal)
      await expect(calendarService.checkProviderWriterCompat({ provider: 'caldav' })).rejects.toBe(
        refusal
      )
    })

    it('discovers CalDAV calendars through calendar_discover_provider_calendars', async () => {
      const found = {
        success: true,
        calendars: [{ id: 'https://dav.example.com/home/', title: 'Home', color: null }]
      }
      commands.calendarDiscoverProviderCalendars.mockResolvedValue(found)
      const refused = { success: false, calendars: [], errorCode: 'not_caldav', error: 'x' }
      commands.calendarDiscoverProviderCalendars.mockResolvedValueOnce(refused)

      const input = { provider: 'caldav', connection: CONNECTION }
      await expect(calendarService.discoverProviderCalendars(input)).resolves.toEqual(refused)
      await expect(calendarService.discoverProviderCalendars(input)).resolves.toEqual(found)
      expect(commands.calendarDiscoverProviderCalendars).toHaveBeenCalledWith(input)
    })

    it('checks writer compatibility through calendar_check_provider_writer_compat', async () => {
      const compat = {
        required: true,
        verified: true,
        minVersion: '1.8.0',
        outdatedDevices: [{ id: 'd1', name: 'Mac', platform: 'macos', appVersion: '1.7.0' }]
      }
      commands.calendarCheckProviderWriterCompat.mockResolvedValue(compat)

      await expect(
        calendarService.checkProviderWriterCompat({ provider: 'caldav' })
      ).resolves.toEqual(compat)
      expect(commands.calendarCheckProviderWriterCompat).toHaveBeenCalledWith({
        provider: 'caldav'
      })
    })
  })

  describe('calendar feed subscriptions', () => {
    const SOURCE = { id: 'ics-calendar:abc', provider: 'ics', title: 'Proton Personal' }
    const SUMMARY = {
      eventCount: 3,
      firstStartAt: '2026-05-01T09:00:00.000Z',
      lastStartAt: '2026-05-20T09:00:00.000Z'
    }

    it('subscribes through calendar_subscribe_ics and answers with the new source', async () => {
      commands.calendarSubscribeIcs.mockResolvedValue({
        success: true,
        sourceId: SOURCE.id,
        summary: SUMMARY
      })
      commands.calendarListSources.mockResolvedValue({
        sources: [{ id: 'ics-calendar:other', provider: 'ics', title: 'Other' }, SOURCE]
      })

      await expect(
        calendarService.subscribeIcsCalendar({ url: 'webcal://example.com/a.ics' })
      ).resolves.toEqual({ success: true, source: SOURCE, summary: SUMMARY })
      expect(commands.calendarSubscribeIcs).toHaveBeenCalledWith({
        url: 'webcal://example.com/a.ics'
      })
      expect(commands.calendarListSources).toHaveBeenCalledWith({ provider: 'ics' })
    })

    it('answers a refused subscribe with its feed code', async () => {
      commands.calendarSubscribeIcs.mockResolvedValue({
        success: false,
        sourceId: null,
        errorCode: 'not_a_calendar',
        error: 'not_a_calendar'
      })

      await expect(
        calendarService.subscribeIcsCalendar({ url: 'https://example.com/page' })
      ).resolves.toEqual({
        success: false,
        source: null,
        errorCode: 'not_a_calendar',
        error: 'not_a_calendar'
      })
      expect(commands.calendarListSources).not.toHaveBeenCalled()
    })

    it('refreshes through calendar_refresh_ics and keeps the feed failure on its source', async () => {
      commands.calendarRefreshIcs.mockResolvedValue({
        success: false,
        sourceId: SOURCE.id,
        errorCode: 'unauthorized',
        error: 'unauthorized'
      })
      commands.calendarListSources.mockResolvedValue({ sources: [SOURCE] })

      await expect(calendarService.refreshIcsCalendar({ sourceId: SOURCE.id })).resolves.toEqual({
        success: false,
        source: SOURCE,
        errorCode: 'unauthorized',
        error: 'unauthorized'
      })
      expect(commands.calendarRefreshIcs).toHaveBeenCalledWith({ sourceId: SOURCE.id })
    })

    it('unsubscribes through calendar_unsubscribe_ics', async () => {
      commands.calendarUnsubscribeIcs.mockResolvedValue({ success: true, sourceId: SOURCE.id })

      await expect(
        calendarService.unsubscribeIcsCalendar({ sourceId: SOURCE.id })
      ).resolves.toEqual({ success: true, source: null })
      expect(commands.calendarUnsubscribeIcs).toHaveBeenCalledWith({ sourceId: SOURCE.id })
      expect(commands.calendarListSources).not.toHaveBeenCalled()
    })

    it('renames and recolours through calendar_update_ics and answers with the updated row', async () => {
      const renamed = { ...SOURCE, title: 'Family', color: '#f83a22' }
      commands.calendarUpdateIcs.mockResolvedValue({ success: true, sourceId: SOURCE.id })
      commands.calendarListSources.mockResolvedValue({ sources: [renamed] })

      await expect(
        calendarService.updateIcsCalendar({ sourceId: SOURCE.id, title: 'Family', color: 'tomato' })
      ).resolves.toEqual({ success: true, source: renamed })
      expect(commands.calendarUpdateIcs).toHaveBeenCalledWith({
        sourceId: SOURCE.id,
        title: 'Family',
        color: 'tomato'
      })
    })

    it('answers a feed action that failed in Rust with success false and the reason', async () => {
      commands.calendarSubscribeIcs.mockRejectedValue(refusal)
      commands.calendarRefreshIcs.mockRejectedValue(refusal)
      commands.calendarUnsubscribeIcs.mockRejectedValue(refusal)
      commands.calendarUpdateIcs.mockRejectedValue(refusal)
      const failed = { success: false, source: null, error: 'disk is full' }

      await expect(
        calendarService.subscribeIcsCalendar({ url: 'https://example.com/a.ics' })
      ).resolves.toEqual(failed)
      await expect(calendarService.refreshIcsCalendar({ sourceId: SOURCE.id })).resolves.toEqual(
        failed
      )
      await expect(
        calendarService.unsubscribeIcsCalendar({ sourceId: SOURCE.id })
      ).resolves.toEqual(failed)
      await expect(
        calendarService.updateIcsCalendar({ sourceId: SOURCE.id, title: 'X' })
      ).resolves.toEqual(failed)
    })
  })

  it('opens the OS calendar privacy pane through calendar_open_os_settings', async () => {
    commands.calendarOpenOsSettings.mockResolvedValue({ success: false })

    await expect(calendarService.openOsCalendarSettings()).resolves.toEqual({ success: false })
    expect(commands.calendarOpenOsSettings).toHaveBeenCalledTimes(1)
  })

  it('serves every Electron calendar method without window.api', () => {
    // Tauri exposes recurring-event occurrence edits/deletes as standalone helpers
    // (`updateCalendarOccurrence`, `deleteCalendarOccurrence`) and derives available scopes
    // from `item.eventOccurrence` without a separate RPC round-trip (#7731).
    const electronSeriesRpc = new Set([
      'deleteEventOccurrence',
      'getEventSeriesScopes',
      'updateEventOccurrence'
    ])
    const electronMethods = Object.keys(calendarRpc.methods)
      .filter((method) => !electronSeriesRpc.has(method))
      .toSorted()
    expect(Object.keys(calendarService).toSorted()).toEqual(electronMethods)
  })

  it('delivers each calendar change until unsubscribed', async () => {
    const callback = vi.fn()
    const unsubscribe = onCalendarChanged(callback)
    await vi.waitFor(() => expect(listeners.size).toBe(1))

    for (const listener of listeners)
      listener({ payload: { entityType: 'calendar_event', id: 'event-1' } })
    expect(callback).toHaveBeenCalledWith({ entityType: 'calendar_event', id: 'event-1' })

    unsubscribe()
    await vi.waitFor(() => expect(listeners.size).toBe(0))
  })
})
