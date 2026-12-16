import { describe, expect, it } from 'vitest'
import type { RepeatConfig } from '@/data/task-model'
import { repeatConfigToRrule, rruleToRepeatConfig } from './event-repeat-rule'

const config = (overrides: Partial<RepeatConfig>): RepeatConfig => ({
  frequency: 'daily',
  interval: 1,
  endType: 'never',
  completedCount: 0,
  createdAt: new Date(2026, 0, 1),
  ...overrides
})

/** The fields a picker shows, without the bookkeeping a parse invents. */
function shown(rrule: string) {
  const parsed = rruleToRepeatConfig(rrule)
  if (!parsed) return null
  const { completedCount: _c, createdAt: _d, ...rest } = parsed
  return rest
}

describe('repeatConfigToRrule', () => {
  it.each([
    [config({}), 'FREQ=DAILY'],
    [config({ interval: 3 }), 'FREQ=DAILY;INTERVAL=3'],
    [config({ frequency: 'weekly', daysOfWeek: [4, 2] }), 'FREQ=WEEKLY;BYDAY=TU,TH'],
    [
      config({ frequency: 'weekly', daysOfWeek: [1, 2, 3, 4, 5] }),
      'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'
    ],
    [
      config({ frequency: 'monthly', monthlyType: 'dayOfMonth', dayOfMonth: 15 }),
      'FREQ=MONTHLY;BYMONTHDAY=15'
    ],
    [
      config({
        frequency: 'monthly',
        monthlyType: 'weekPattern',
        weekOfMonth: 2,
        dayOfWeekForMonth: 2
      }),
      'FREQ=MONTHLY;BYDAY=2TU'
    ],
    [
      config({
        frequency: 'monthly',
        monthlyType: 'weekPattern',
        weekOfMonth: 5,
        dayOfWeekForMonth: 5
      }),
      'FREQ=MONTHLY;BYDAY=-1FR'
    ],
    [config({ frequency: 'yearly', interval: 2 }), 'FREQ=YEARLY;INTERVAL=2'],
    [config({ endType: 'count', endCount: 10 }), 'FREQ=DAILY;COUNT=10']
  ])('writes %o as %s', (input, rrule) => {
    expect(repeatConfigToRrule(input, false)).toBe(rrule)
  })

  it('ends an all-day series on its end date', () => {
    const ends = config({ endType: 'date', endDate: new Date(2026, 5, 30) })
    expect(repeatConfigToRrule(ends, true)).toBe('FREQ=DAILY;UNTIL=20260630')
  })

  it('ends a timed series with the last moment of its local end date, in UTC', () => {
    const ends = config({ endType: 'date', endDate: new Date(2026, 5, 30) })
    const until = new Date(2026, 5, 30, 23, 59, 59).toISOString().replace(/[-:]|\.\d{3}/g, '')
    expect(repeatConfigToRrule(ends, false)).toBe(`FREQ=DAILY;UNTIL=${until}`)
  })
})

describe('rruleToRepeatConfig', () => {
  it('reads back every rule the pickers write', () => {
    const configs = [
      config({ interval: 2 }),
      config({ frequency: 'weekly', daysOfWeek: [2, 4] }),
      config({ frequency: 'monthly', monthlyType: 'dayOfMonth', dayOfMonth: 31 }),
      config({
        frequency: 'monthly',
        monthlyType: 'weekPattern',
        weekOfMonth: 5,
        dayOfWeekForMonth: 0
      }),
      config({ frequency: 'yearly', endType: 'count', endCount: 4 }),
      config({ frequency: 'weekly', endType: 'date', endDate: new Date(2026, 11, 31) })
    ]
    for (const input of configs) {
      const rrule = repeatConfigToRrule(input, false)
      expect(repeatConfigToRrule(rruleToRepeatConfig(rrule)!, false)).toBe(rrule)
    }
  })

  it('reads a rule from another app with its parts in another order', () => {
    expect(shown('INTERVAL=1;BYDAY=TU,TH;FREQ=WEEKLY')).toEqual({
      frequency: 'weekly',
      interval: 1,
      endType: 'never',
      daysOfWeek: [2, 4]
    })
    expect(shown('FREQ=DAILY;UNTIL=20260630')).toMatchObject({
      endType: 'date',
      endDate: new Date(2026, 5, 30)
    })
  })

  it.each([
    'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2',
    'FREQ=MONTHLY;BYMONTHDAY=1,15',
    'FREQ=MONTHLY;BYDAY=TU,TH',
    'FREQ=WEEKLY;BYDAY=1MO',
    'FREQ=HOURLY',
    'FREQ=YEARLY;BYMONTH=3',
    'FREQ=DAILY;COUNT=3;UNTIL=20260101',
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=WEEKLY;WKST=SU',
    'RRULE:FREQ=DAILY'
  ])('reads %s as a rule the pickers cannot show', (rrule) => {
    expect(rruleToRepeatConfig(rrule)).toBeNull()
  })
})
