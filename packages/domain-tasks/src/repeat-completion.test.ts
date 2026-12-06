import { describe, expect, it } from 'vitest'

import { upcomingDueDates } from './repeat-completion.ts'
import type { RepeatConfig } from './types.ts'

const daily = {
  frequency: 'daily',
  interval: 1,
  endType: 'never',
  completedCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z'
} as RepeatConfig

describe('upcomingDueDates', () => {
  it('lists the next due dates inside the window', () => {
    const task = { dueDate: '2026-06-01', repeatConfig: daily, repeatFrom: 'due' }

    expect(upcomingDueDates(task, '2026-06-03', '2026-06-04')).toEqual({
      dates: ['2026-06-03', '2026-06-04'],
      truncated: false
    })
  })

  it('reports a walk that stops at the step limit before the window', () => {
    const task = { dueDate: '2006-01-01', repeatConfig: daily, repeatFrom: 'due' }

    expect(upcomingDueDates(task, '2026-06-01', '2026-06-07')).toEqual({
      dates: [],
      truncated: true
    })
  })
})
