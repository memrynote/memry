import { describe, expect, it } from 'vitest'
import { GOOGLE_CALENDAR_PROVIDER } from '@memry/contracts/calendar-api'
import type { CalendarSourceRecord } from '@/services/calendar-service'
import { groupSourcesByProvider } from './calendar-source-groups'

function source(id: string, provider: string): CalendarSourceRecord {
  return {
    id,
    provider,
    kind: 'calendar',
    accountId: null,
    remoteId: id,
    title: id,
    timezone: null,
    color: null,
    isPrimary: false,
    isSelected: true,
    isMemryManaged: false,
    syncCursor: null,
    syncStatus: 'ok',
    lastSyncedAt: null,
    lastError: null,
    metadata: null,
    archivedAt: null,
    syncedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    modifiedAt: '2026-01-01T00:00:00.000Z'
  }
}

function shape(sources: CalendarSourceRecord[]): Array<[string, string[]]> {
  return groupSourcesByProvider(sources).map((group) => [
    group.provider,
    group.sources.map((row) => row.id)
  ])
}

describe('groupSourcesByProvider', () => {
  it('returns no groups for no sources', () => {
    expect(groupSourcesByProvider([])).toEqual([])
  })

  it('keeps a Google-only install as one list in its original order', () => {
    expect(
      shape([
        source('work', GOOGLE_CALENDAR_PROVIDER),
        source('home', GOOGLE_CALENDAR_PROVIDER),
        source('birthdays', GOOGLE_CALENDAR_PROVIDER)
      ])
    ).toEqual([[GOOGLE_CALENDAR_PROVIDER, ['work', 'home', 'birthdays']]])
  })

  it('puts Google first and other providers in first-seen order, not alphabetical', () => {
    expect(
      shape([
        source('feed-a', 'ics'),
        source('dav-a', 'caldav'),
        source('g-a', GOOGLE_CALENDAR_PROVIDER),
        source('feed-b', 'ics'),
        source('g-b', GOOGLE_CALENDAR_PROVIDER),
        source('dav-b', 'caldav')
      ])
    ).toEqual([
      [GOOGLE_CALENDAR_PROVIDER, ['g-a', 'g-b']],
      ['ics', ['feed-a', 'feed-b']],
      ['caldav', ['dav-a', 'dav-b']]
    ])
  })

  it('keeps first-seen provider order when Google is absent', () => {
    expect(shape([source('z-1', 'zeta'), source('a-1', 'alpha'), source('z-2', 'zeta')])).toEqual([
      ['zeta', ['z-1', 'z-2']],
      ['alpha', ['a-1']]
    ])
  })

  it('returns the same source records it was given', () => {
    const google = source('g', GOOGLE_CALENDAR_PROVIDER)
    const [group] = groupSourcesByProvider([google])
    expect(group?.sources[0]).toBe(google)
  })
})
