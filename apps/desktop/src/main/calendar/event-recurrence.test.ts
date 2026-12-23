import { describe, expect, it } from 'vitest'
import {
  expandSeries,
  ruleContinuingFrom,
  ruleEndingBefore,
  shiftRuleDays,
  type SeriesRow
} from './event-recurrence'

function series(overrides: Partial<SeriesRow> & { rrule: string }): SeriesRow {
  const { rrule, ...rest } = overrides
  return {
    id: 'series',
    startAt: '2026-05-05T09:00:00.000Z',
    endAt: '2026-05-05T10:00:00.000Z',
    timezone: 'UTC',
    isAllDay: false,
    recurrenceExceptions: null,
    ...rest,
    recurrenceRule: { rrule }
  }
}

function starts(row: SeriesRow, startAt: string, endAt: string, overridden?: Set<string>) {
  return expandSeries(row, { startAt, endAt }, overridden)?.occurrences.map((o) => o.startAt)
}

describe('expandSeries', () => {
  it('lists a weekly series on its weekdays inside the window, with its duration', () => {
    const row = series({ rrule: 'FREQ=WEEKLY;BYDAY=TU,TH' })
    const expansion = expandSeries(row, {
      startAt: '2026-05-10T00:00:00.000Z',
      endAt: '2026-05-17T00:00:00.000Z'
    })
    expect(expansion?.occurrences).toEqual([
      {
        originalStartTime: '2026-05-12T09:00:00.000Z',
        startAt: '2026-05-12T09:00:00.000Z',
        endAt: '2026-05-12T10:00:00.000Z'
      },
      {
        originalStartTime: '2026-05-14T09:00:00.000Z',
        startAt: '2026-05-14T09:00:00.000Z',
        endAt: '2026-05-14T10:00:00.000Z'
      }
    ])
  })

  it('skips cancelled occurrences and occurrences an override replaces', () => {
    const row = series({
      rrule: 'FREQ=DAILY',
      recurrenceExceptions: ['2026-05-06T09:00:00Z']
    })
    const overridden = new Set([String(Date.parse('2026-05-07T09:00:00.000Z'))])
    expect(starts(row, '2026-05-05T00:00:00.000Z', '2026-05-09T00:00:00.000Z', overridden)).toEqual(
      ['2026-05-05T09:00:00.000Z', '2026-05-08T09:00:00.000Z']
    )
  })

  it('stops at COUNT and at UNTIL', () => {
    const counted = series({ rrule: 'FREQ=DAILY;COUNT=3' })
    expect(starts(counted, '2026-05-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z')).toHaveLength(3)

    const until = series({ rrule: 'FREQ=DAILY;UNTIL=20260507T090000Z' })
    expect(starts(until, '2026-05-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z')).toEqual([
      '2026-05-05T09:00:00.000Z',
      '2026-05-06T09:00:00.000Z',
      '2026-05-07T09:00:00.000Z'
    ])
  })

  it('keeps a timed series on its wall clock across a daylight-saving change', () => {
    // 09:00 in New York: 13:00Z in summer time, 14:00Z after the November change.
    const row = series({
      rrule: 'FREQ=WEEKLY',
      startAt: '2026-10-26T13:00:00.000Z',
      endAt: '2026-10-26T14:00:00.000Z',
      timezone: 'America/New_York'
    })
    expect(starts(row, '2026-10-25T00:00:00.000Z', '2026-11-10T00:00:00.000Z')).toEqual([
      '2026-10-26T13:00:00.000Z',
      '2026-11-02T14:00:00.000Z',
      '2026-11-09T14:00:00.000Z'
    ])
  })

  it('repeats an all-day series by date, with exceptions read as dates', () => {
    const row = series({
      rrule: 'FREQ=DAILY;UNTIL=20260508',
      isAllDay: true,
      // Local midnight in UTC+3, as an all-day event saved there stores it.
      startAt: '2026-05-04T21:00:00.000Z',
      endAt: '2026-05-05T21:00:00.000Z',
      recurrenceExceptions: ['2026-05-07T00:00:00.000Z']
    })
    const previousTz = process.env.TZ
    process.env.TZ = 'Europe/Istanbul'
    try {
      expect(
        expandSeries(row, {
          startAt: '2026-05-01T00:00:00.000Z',
          endAt: '2026-06-01T00:00:00.000Z'
        })?.occurrences
      ).toEqual([
        {
          originalStartTime: '2026-05-05T00:00:00.000Z',
          startAt: '2026-05-05T00:00:00.000Z',
          endAt: '2026-05-06T00:00:00.000Z'
        },
        {
          originalStartTime: '2026-05-06T00:00:00.000Z',
          startAt: '2026-05-06T00:00:00.000Z',
          endAt: '2026-05-07T00:00:00.000Z'
        },
        {
          originalStartTime: '2026-05-08T00:00:00.000Z',
          startAt: '2026-05-08T00:00:00.000Z',
          endAt: '2026-05-09T00:00:00.000Z'
        }
      ])
    } finally {
      process.env.TZ = previousTz
    }
  })

  it('bounds a runaway rule instead of walking it forever', () => {
    const row = series({ rrule: 'FREQ=MINUTELY', startAt: '2000-01-01T00:00:00.000Z', endAt: null })
    const expansion = expandSeries(row, {
      startAt: '2026-05-01T00:00:00.000Z',
      endAt: '2026-05-02T00:00:00.000Z'
    })
    expect(expansion?.truncated).toBe(true)
    expect(expansion?.occurrences).toEqual([])
  })

  it('returns null for a rule it cannot read, and for an event without one', () => {
    expect(expandSeries(series({ rrule: 'FREQ=NOPE' }), { startAt: 'a', endAt: 'b' })).toBeNull()
    expect(
      expandSeries({ ...series({ rrule: '' }), recurrenceRule: null }, { startAt: 'a', endAt: 'b' })
    ).toBeNull()
  })
})

describe('splitting a rule', () => {
  it('ends an open series just before the split and keeps the rest of the rule', () => {
    const row = series({ rrule: 'FREQ=WEEKLY;BYDAY=TU;INTERVAL=1' })
    expect(ruleEndingBefore(row, '2026-05-19T09:00:00.000Z')).toBe(
      'FREQ=WEEKLY;BYDAY=TU;INTERVAL=1;UNTIL=20260519T085959Z'
    )
  })

  it('ends an all-day series on the day before the split', () => {
    const row = series({ rrule: 'FREQ=DAILY', isAllDay: true, startAt: '2026-05-05T00:00:00.000Z' })
    expect(ruleEndingBefore(row, '2026-05-09T00:00:00.000Z')).toBe('FREQ=DAILY;UNTIL=20260508')
  })

  it('splits COUNT between the two series', () => {
    const row = series({ rrule: 'FREQ=DAILY;COUNT=10' })
    expect(ruleEndingBefore(row, '2026-05-08T09:00:00.000Z')).toBe('FREQ=DAILY;COUNT=3')
    expect(ruleContinuingFrom(row, '2026-05-08T09:00:00.000Z', 0)).toBe('FREQ=DAILY;COUNT=7')
  })

  it('moves the weekdays of the continuing series with the occurrence', () => {
    const row = series({ rrule: 'FREQ=WEEKLY;BYDAY=TU,TH' })
    expect(ruleContinuingFrom(row, '2026-05-19T09:00:00.000Z', 1)).toBe('FREQ=WEEKLY;BYDAY=WE,FR')
  })
})

describe('shiftRuleDays', () => {
  it('shifts weekdays (wrapping the week), ordinal weekdays and a day of the month', () => {
    expect(shiftRuleDays('FREQ=WEEKLY;BYDAY=SA', 1)).toBe('FREQ=WEEKLY;BYDAY=SU')
    expect(shiftRuleDays('FREQ=MONTHLY;BYDAY=-1FR', -1)).toBe('FREQ=MONTHLY;BYDAY=-1TH')
    expect(shiftRuleDays('FREQ=MONTHLY;BYMONTHDAY=15', 2)).toBe('FREQ=MONTHLY;BYMONTHDAY=17')
  })

  it('leaves a rule it cannot move unchanged', () => {
    expect(shiftRuleDays('FREQ=MONTHLY;BYMONTHDAY=1,15', 1)).toBe('FREQ=MONTHLY;BYMONTHDAY=1,15')
    expect(shiftRuleDays('FREQ=YEARLY;BYMONTH=3', 1)).toBe('FREQ=YEARLY;BYMONTH=3')
  })
})
