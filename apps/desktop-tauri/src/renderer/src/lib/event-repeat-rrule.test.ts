import { describe, expect, it } from 'vitest'

import type { RepeatConfig } from '@/data/task-model'
import { repeatConfigToRrule, rruleOf, rruleToRepeatConfig } from './event-repeat-rrule'

const base = { endType: 'never', completedCount: 0, createdAt: new Date() } as const

const configs: Array<[string, RepeatConfig, string]> = [
  ['daily', { ...base, frequency: 'daily', interval: 1 }, 'FREQ=DAILY'],
  ['every 3 days', { ...base, frequency: 'daily', interval: 3 }, 'FREQ=DAILY;INTERVAL=3'],
  [
    'weekdays',
    { ...base, frequency: 'weekly', interval: 1, daysOfWeek: [5, 1, 2, 3, 4] },
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'
  ],
  [
    'every 2 weeks on Tuesday and Thursday',
    { ...base, frequency: 'weekly', interval: 2, daysOfWeek: [2, 4] },
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH'
  ],
  [
    'monthly on the 15th',
    { ...base, frequency: 'monthly', interval: 1, monthlyType: 'dayOfMonth', dayOfMonth: 15 },
    'FREQ=MONTHLY;BYMONTHDAY=15'
  ],
  [
    'monthly on the last Friday',
    {
      ...base,
      frequency: 'monthly',
      interval: 1,
      monthlyType: 'weekPattern',
      weekOfMonth: 5,
      dayOfWeekForMonth: 5
    },
    'FREQ=MONTHLY;BYDAY=-1FR'
  ],
  [
    'yearly, 5 times',
    { ...base, frequency: 'yearly', interval: 1, endType: 'count', endCount: 5 },
    'FREQ=YEARLY;COUNT=5'
  ]
]

describe('event repeat rules', () => {
  it.each(configs)('%s converts to its RRULE and back', (_, config, rrule) => {
    expect(repeatConfigToRrule(config, false)).toBe(rrule)
    const back = rruleToRepeatConfig(rrule)
    expect(back).not.toBeNull()
    expect(repeatConfigToRrule(back as RepeatConfig, false)).toBe(rrule)
  })

  it('ends an all-day series on its date and a timed one at the end of that local day', () => {
    const config: RepeatConfig = {
      ...base,
      frequency: 'weekly',
      interval: 1,
      daysOfWeek: [2],
      endType: 'date',
      endDate: new Date(2026, 5, 30)
    }
    expect(repeatConfigToRrule(config, true)).toBe('FREQ=WEEKLY;BYDAY=TU;UNTIL=20260630')
    const end = new Date(2026, 5, 30, 23, 59, 59)
    const timed = repeatConfigToRrule(config, false)
    expect(timed).toMatch(/UNTIL=\d{8}T\d{6}Z$/)
    const stamp = timed.split('UNTIL=')[1]
    expect(stamp).toBe(
      end
        .toISOString()
        .replace(/\.\d{3}/, '')
        .replace(/[-:]/g, '')
    )
    for (const rrule of ['FREQ=WEEKLY;BYDAY=TU;UNTIL=20260630', timed]) {
      const back = rruleToRepeatConfig(rrule)
      expect(back?.endType).toBe('date')
      expect(back?.endDate).toEqual(new Date(2026, 5, 30))
    }
  })

  it('reads a rule the picker cannot say as null', () => {
    for (const rrule of [
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      'FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'FREQ=WEEKLY;BYDAY=1MO',
      'FREQ=MONTHLY;BYMONTHDAY=1,15',
      'FREQ=HOURLY',
      'FREQ=DAILY;COUNT=2;UNTIL=20260101',
      'BYDAY=MO'
    ]) {
      expect(rruleToRepeatConfig(rrule)).toBeNull()
    }
  })

  it('reads the stored rule object', () => {
    expect(rruleOf({ rrule: 'FREQ=DAILY' })).toBe('FREQ=DAILY')
    expect(rruleOf({})).toBeNull()
    expect(rruleOf(null)).toBeNull()
    // A rule without a string `rrule` is no repeat, as the core reads it.
    expect(rruleOf({ rrule: null })).toBeNull()
    expect(rruleOf({ rrule: 7 })).toBeNull()
    expect(rruleOf({ rrule: '  ' })).toBeNull()
  })
})
