import { describe, expect, it } from 'vitest'
import { GOOGLE_CALENDAR_PROVIDER } from '@memry/contracts/calendar-api'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import { externalEventSourceLabel, isReadOnlyExternalItem } from './calendar-external-items'

type Item = Pick<CalendarProjectionItem, 'sourceType' | 'editability'>
type Editability = CalendarProjectionItem['editability']

const LOCKED: Editability = {
  canMove: false,
  canResize: false,
  canEditText: false,
  canDelete: false
}

function item(sourceType: Item['sourceType'], editability: Partial<Editability> = {}): Item {
  return { sourceType, editability: { ...LOCKED, ...editability } }
}

describe('isReadOnlyExternalItem', () => {
  it('is read-only for an external event with every editability flag false', () => {
    expect(isReadOnlyExternalItem(item('external_event'))).toBe(true)
  })

  it.each(['canMove', 'canResize', 'canEditText', 'canDelete'] as const)(
    'is editable when only %s is true',
    (flag) => {
      expect(isReadOnlyExternalItem(item('external_event', { [flag]: true }))).toBe(false)
    }
  )

  it('is never read-only for a non-external item, even when fully locked', () => {
    for (const sourceType of [
      'event',
      'task',
      'reminder',
      'inbox_snooze',
      'note',
      'note_date'
    ] as const) {
      expect(isReadOnlyExternalItem(item(sourceType))).toBe(false)
    }
  })

  it('reads editability, not the provider id (#1391)', () => {
    const editableFeed = {
      ...item('external_event', { canEditText: true }),
      source: { provider: 'ics' }
    }
    const lockedGoogle = {
      ...item('external_event'),
      source: { provider: GOOGLE_CALENDAR_PROVIDER }
    }
    expect(isReadOnlyExternalItem(editableFeed)).toBe(false)
    expect(isReadOnlyExternalItem(lockedGoogle)).toBe(true)
  })
})

describe('externalEventSourceLabel', () => {
  it('labels Google events "Google" whatever the calendar title', () => {
    expect(externalEventSourceLabel({ provider: GOOGLE_CALENDAR_PROVIDER, title: 'Work' })).toBe(
      'Google'
    )
    expect(externalEventSourceLabel({ provider: GOOGLE_CALENDAR_PROVIDER, title: null })).toBe(
      'Google'
    )
  })

  it('uses the calendar title for other providers', () => {
    expect(externalEventSourceLabel({ provider: 'ics', title: 'Team holidays' })).toBe(
      'Team holidays'
    )
  })

  it('falls back to the provider id when a non-Google calendar has no title', () => {
    expect(externalEventSourceLabel({ provider: 'caldav', title: null })).toBe('caldav')
  })

  it('returns null without a provider', () => {
    expect(externalEventSourceLabel({ provider: null, title: 'Anything' })).toBeNull()
    expect(externalEventSourceLabel({ provider: '', title: 'Anything' })).toBeNull()
  })
})
