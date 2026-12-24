import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import { upcomingDueDates } from './repeat-completion.ts'
import type { RepeatConfig } from './types.ts'

// Vitest's threads pool cannot move its own clock (a runtime `process.env.TZ`
// never reaches tzset), so each zone runs in a child `node`, which strips the
// modules' types on import.
const ROLL_URL = new URL('./repeat-completion.ts', import.meta.url).href
const RECURRENCE_URL = new URL('./parsing/recurrence.ts', import.meta.url).href
const DATES_URL = new URL('./parsing/dates.ts', import.meta.url).href

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the type parameter is the caller's assertion about the child's JSON output
function runInTz<T>(tz: string, body: string): T {
  const out = execFileSync(process.execPath, ['--input-type=module', '--eval', body], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8'
  })
  return JSON.parse(out)
}

const ZONES = ['America/Los_Angeles', 'Pacific/Auckland', 'UTC']

describe('a series that ends on a date-only endDate', () => {
  it.each(ZONES)('creates the end day occurrence until the next local midnight in %s', (tz) => {
    const next = runInTz<Array<string | null>>(
      tz,
      `
      const { rollRepeatingSeries } = await import(${JSON.stringify(ROLL_URL)})
      const task = {
        id: 't1', projectId: 'p1', statusId: 's1', parentId: null, title: 'Water',
        description: null, priority: 0, position: 0, dueDate: '2026-03-10', dueTime: null,
        startDate: null, repeatFrom: null, sourceNoteId: null, completedAt: null,
        archivedAt: null, createdAt: '2026-01-01T00:00:00.000Z', modifiedAt: '2026-01-01T00:00:00.000Z',
        repeatConfig: { frequency: 'daily', interval: 1, endType: 'date', endDate: '2026-03-11',
          completedCount: 0, createdAt: '2026-01-01T00:00:00.000Z' }
      }
      const repository = {
        listStatuses: () => [], getNextTaskPosition: () => 0,
        updateTask: (id, updates) => ({ ...task, ...updates }), createTask: (created) => created,
        getTaskTags: () => [], getTaskNoteIds: () => [], getTaskCanvasIds: () => []
      }
      const at = ['2026-03-11T00:00:00', '2026-03-11T23:59:59', '2026-03-12T00:00:00']
      const next = at.map(
        (completedAt) => rollRepeatingSeries(repository, () => 'next', task, completedAt).nextOccurrence?.dueDate ?? null
      )
      process.stdout.write(JSON.stringify(next))
      `
    )
    expect(next).toEqual(['2026-03-11', '2026-03-11', null])
  })
})

describe('parseRepeatEndDate', () => {
  it.each(ZONES)('reads a date-only key as local midnight of that day in %s', (tz) => {
    const read = runInTz<unknown>(
      tz,
      `
      const { parseRepeatEndDate } = await import(${JSON.stringify(RECURRENCE_URL)})
      const { formatDateKey } = await import(${JSON.stringify(DATES_URL)})
      const day = parseRepeatEndDate('2026-03-11')
      const timed = parseRepeatEndDate('2026-03-11T15:00:00.000Z')
      process.stdout.write(JSON.stringify({
        day: [formatDateKey(day), day.getHours(), day.getMinutes()],
        timed: timed.toISOString(),
        empty: [parseRepeatEndDate(''), parseRepeatEndDate(null), parseRepeatEndDate(undefined)]
      }))
      `
    )
    expect(read).toEqual({
      day: ['2026-03-11', 0, 0],
      timed: '2026-03-11T15:00:00.000Z',
      empty: [null, null, null]
    })
  })
})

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
