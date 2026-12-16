import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TasksDomainPublisher } from '@memry/domain-tasks'
import {
  createTestDataDb,
  createTestIndexDb,
  seedTestData,
  type TestDatabaseResult,
  type TestDb
} from '@tests/utils/test-db'
import type { DataDb, IndexDb } from '../../main/database'
import { createDesktopTasksDomain } from '../tasks/domain'
import { generateId } from '../lib/id'
import { getCalendarRangeProjection } from './projection'

const publisher = new Proxy({} as TasksDomainPublisher, { get: () => vi.fn() })

describe('repeating tasks in the calendar projection', () => {
  let dbResult: TestDatabaseResult
  let indexDbResult: TestDatabaseResult
  let db: TestDb
  let projectId: string
  let domain: ReturnType<typeof createDesktopTasksDomain>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 1, 12))
    dbResult = createTestDataDb()
    db = dbResult.db
    indexDbResult = createTestIndexDb()
    projectId = seedTestData(db).projectId
    domain = createDesktopTasksDomain(db as unknown as DataDb, publisher, generateId)
  })

  afterEach(() => {
    vi.useRealTimers()
    dbResult.close()
    indexDbResult.close()
  })

  function taskDays(from: Date, to: Date, includeTaskOccurrences = true) {
    return getCalendarRangeProjection(
      db as unknown as DataDb,
      indexDbResult.db as unknown as IndexDb,
      {
        startAt: from.toISOString(),
        endAt: to.toISOString(),
        includeUnselectedSources: false,
        includeTaskOccurrences
      },
      []
    )
      .items.filter((item) => item.sourceType === 'task')
      .map((item) => ({
        day: new Date(item.startAt).toLocaleDateString('en-CA'),
        id: item.sourceId,
        occurrence: item.isOccurrence === true,
        canMove: item.editability.canMove
      }))
  }

  async function createRepeating(
    dueDate: string,
    repeatConfig: Record<string, unknown>,
    repeatFrom: 'due' | 'completion' = 'due'
  ) {
    const created = await domain.createTask({
      projectId,
      title: 'Birthday',
      dueDate,
      repeatConfig: { interval: 1, endType: 'never', completedCount: 0, ...repeatConfig },
      repeatFrom
    } as Parameters<typeof domain.createTask>[0])
    return created.task!.id
  }

  it('shows a yearly task on its future due dates as movable occurrences', async () => {
    const id = await createRepeating('2026-12-10', { frequency: 'yearly' })

    expect(taskDays(new Date(2026, 11, 1), new Date(2029, 0, 1))).toEqual([
      { day: '2026-12-10', id, occurrence: false, canMove: true },
      { day: '2027-12-10', id, occurrence: true, canMove: true },
      { day: '2028-12-10', id, occurrence: true, canMove: true }
    ])
  })

  it('lets an occurrence be retimed but not renamed or deleted, and resized only with a duration', async () => {
    const timed = await domain.createTask({
      projectId,
      title: 'Standup',
      dueDate: '2026-12-02',
      dueTime: '09:30',
      durationMinutes: 15,
      repeatConfig: { frequency: 'daily', interval: 1, endType: 'never', completedCount: 0 },
      repeatFrom: 'due'
    } as Parameters<typeof domain.createTask>[0])
    const untimed = await createRepeating('2026-12-02', { frequency: 'daily' })

    const occurrences = getCalendarRangeProjection(
      db as unknown as DataDb,
      indexDbResult.db as unknown as IndexDb,
      {
        startAt: new Date(2026, 11, 3).toISOString(),
        endAt: new Date(2026, 11, 4).toISOString(),
        includeUnselectedSources: false,
        includeTaskOccurrences: true
      },
      []
    ).items.filter((item) => item.isOccurrence)

    expect(occurrences.find((item) => item.sourceId === timed.task!.id)?.editability).toEqual({
      canMove: true,
      canResize: true,
      canEditText: false,
      canDelete: false
    })
    expect(occurrences.find((item) => item.sourceId === untimed)?.editability.canResize).toBe(false)
  })

  it('leaves the previews out unless the reader asks for them', async () => {
    const id = await createRepeating('2026-12-10', { frequency: 'yearly' })

    expect(taskDays(new Date(2026, 11, 1), new Date(2029, 0, 1), false)).toEqual([
      { day: '2026-12-10', id, occurrence: false, canMove: true }
    ])
  })

  it('projects no previews for a month pattern with an impossible weekday', async () => {
    await createRepeating('2026-12-02', {
      frequency: 'monthly',
      monthlyType: 'weekPattern',
      weekOfMonth: 1,
      dayOfWeekForMonth: 9
    })

    expect(taskDays(new Date(2026, 11, 1), new Date(2027, 3, 1)).map((d) => d.day)).toEqual([
      '2026-12-02'
    ])
  })

  it('moves the series forward without duplicates when the current task completes', async () => {
    const id = await createRepeating('2026-12-10', { frequency: 'yearly' })

    await domain.completeTask({ id })

    const days = taskDays(new Date(2026, 11, 1), new Date(2029, 0, 1))
    const next = days.find((d) => !d.occurrence)!
    expect(next.id).not.toBe(id)
    expect(days).toEqual([
      { day: '2027-12-10', id: next.id, occurrence: false, canMove: true },
      { day: '2028-12-10', id: next.id, occurrence: true, canMove: true }
    ])
  })

  it('projects an overdue series from today on, not on the days already past', async () => {
    await createRepeating('2026-11-28', { frequency: 'daily' })

    expect(taskDays(new Date(2026, 10, 27), new Date(2026, 11, 4)).map((d) => d.day)).toEqual([
      '2026-11-28',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03'
    ])
  })

  it('stops a count-limited series where completing would stop creating tasks', async () => {
    await createRepeating('2026-12-02', { frequency: 'daily', endType: 'count', endCount: 3 })

    expect(taskDays(new Date(2026, 11, 1), new Date(2026, 11, 10)).map((d) => d.day)).toEqual([
      '2026-12-02',
      '2026-12-03',
      '2026-12-04'
    ])
  })

  it('shows only the current due date when the series repeats from completion', async () => {
    await createRepeating('2026-12-02', { frequency: 'daily' }, 'completion')

    expect(taskDays(new Date(2026, 11, 1), new Date(2026, 11, 10)).map((d) => d.day)).toEqual([
      '2026-12-02'
    ])
  })
})
