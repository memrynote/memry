import { describe, expect, it } from 'vitest'
import {
  filterByCompletion,
  filterByDueDateRange,
  filterByPriorities,
  filterByProjects,
  filterByStatuses
} from './dimensions.ts'
import { sortTasksAdvanced } from './filters.ts'
import type { FilterProject, FilterTask, SortField } from './types.ts'

const NOW = new Date(2026, 4, 15, 14, 30, 0, 0)

const PROJECTS: FilterProject[] = [
  {
    id: 'p-b',
    name: 'Beta',
    color: '#00f',
    statuses: [
      { id: 'b-todo', type: 'todo', color: '#aaa', order: 1 },
      { id: 'b-prog', type: 'in_progress', color: '#0af', order: 0 },
      { id: 'b-done', type: 'done', color: '#0a0', order: 0 }
    ]
  },
  {
    id: 'p-a',
    name: 'Alpha',
    color: '#f00',
    statuses: [
      { id: 'a-todo', type: 'todo', color: '#aaa', order: 0 },
      { id: 'a-done', type: 'done', color: '#0a0', order: 1 }
    ]
  }
]

const makeTask = (overrides: Partial<FilterTask> & { id: string }): FilterTask => ({
  title: overrides.id,
  projectId: 'p-a',
  statusId: 'a-todo',
  parentId: null,
  priority: 'none',
  dueDate: null,
  dueTime: null,
  createdAt: NOW,
  completedAt: null,
  archivedAt: null,
  isRepeating: false,
  tags: [],
  sourceNoteId: null,
  linkedNoteIds: [],
  ...overrides
})

describe('sortTasksAdvanced and dimension filters with precomputed lookups', () => {
  it('orders by status type and status order, puts unknown statuses at 99, and preserves input tie-break', () => {
    const tasks: FilterTask[] = [
      makeTask({ id: 'done-a', projectId: 'p-a', statusId: 'a-done' }), // 201
      makeTask({ id: 'unknown-1', projectId: 'missing', statusId: 'x' }), // 99
      makeTask({ id: 'prog-b', projectId: 'p-b', statusId: 'b-prog' }), // 100
      makeTask({ id: 'todo-b', projectId: 'p-b', statusId: 'b-todo' }), // 1
      makeTask({ id: 'todo-a-1', projectId: 'p-a', statusId: 'a-todo' }), // 0
      makeTask({ id: 'unknown-2', projectId: 'p-a', statusId: 'missing' }), // 99
      makeTask({ id: 'todo-a-2', projectId: 'p-a', statusId: 'a-todo' }) // 0
    ]

    expect(
      sortTasksAdvanced(tasks, { field: 'status', direction: 'asc' }, PROJECTS).map((t) => t.id)
    ).toEqual(['todo-a-1', 'todo-a-2', 'todo-b', 'unknown-1', 'unknown-2', 'prog-b', 'done-a'])

    expect(
      sortTasksAdvanced(tasks, { field: 'status', direction: 'desc' }, PROJECTS).map((t) => t.id)
    ).toEqual(['done-a', 'prog-b', 'unknown-1', 'unknown-2', 'todo-b', 'todo-a-1', 'todo-a-2'])
  })

  it('sorts by project name with missing projects treated as empty string and keeps unknown sort fields intact', () => {
    const tasks: FilterTask[] = [
      makeTask({ id: 't-beta', projectId: 'p-b' }),
      makeTask({ id: 't-missing', projectId: 'deleted' }),
      makeTask({ id: 't-alpha', projectId: 'p-a' })
    ]

    expect(
      sortTasksAdvanced(tasks, { field: 'project', direction: 'asc' }, PROJECTS).map((t) => t.id)
    ).toEqual(['t-missing', 't-alpha', 't-beta'])

    // Unknown future sort field from sync leaves input order untouched.
    const unknownSort = { field: 'futureField' as SortField, direction: 'asc' as const }
    expect(sortTasksAdvanced(tasks, unknownSort, PROJECTS).map((t) => t.id)).toEqual([
      't-beta',
      't-missing',
      't-alpha'
    ])
  })

  it('filters completion, multi-id sets, and custom due-date ranges accurately', () => {
    const tasks: FilterTask[] = [
      makeTask({
        id: 't1',
        projectId: 'p-a',
        statusId: 'a-todo',
        priority: 'urgent',
        dueDate: new Date(2026, 4, 14, 23, 59, 59, 999)
      }),
      makeTask({
        id: 't2',
        projectId: 'p-b',
        statusId: 'b-done',
        priority: 'high',
        completedAt: NOW,
        dueDate: new Date(2026, 4, 15, 0, 0, 0, 0)
      }),
      makeTask({
        id: 't3',
        projectId: 'p-b',
        statusId: 'b-prog',
        priority: 'low',
        archivedAt: NOW,
        dueDate: new Date(2026, 4, 18, 23, 59, 59, 999)
      }),
      makeTask({
        id: 't4',
        projectId: 'missing',
        statusId: 'missing',
        priority: 'medium',
        dueDate: new Date(2026, 4, 19, 0, 0, 0, 0)
      })
    ]

    expect(filterByCompletion(tasks, 'active', PROJECTS).map((t) => t.id)).toEqual(['t1', 't4'])
    expect(filterByCompletion(tasks, 'completed', PROJECTS).map((t) => t.id)).toEqual(['t2'])
    expect(filterByCompletion(tasks, 'archived', PROJECTS).map((t) => t.id)).toEqual(['t3'])
    expect(filterByCompletion(tasks, 'all', PROJECTS).map((t) => t.id)).toEqual(['t1', 't2', 't4'])

    expect(filterByProjects(tasks, ['p-a', 'p-c', 'p-d', 'missing']).map((t) => t.id)).toEqual([
      't1',
      't4'
    ])
    expect(filterByStatuses(tasks, ['a-todo', 'b-done', 'x', 'y']).map((t) => t.id)).toEqual([
      't1',
      't2'
    ])
    expect(filterByPriorities(tasks, ['urgent', 'high', 'medium', 'low']).map((t) => t.id)).toEqual(
      ['t1', 't2', 't3', 't4']
    )

    expect(
      filterByDueDateRange(
        tasks,
        { type: 'custom', customStart: new Date(2026, 4, 15), customEnd: new Date(2026, 4, 18) },
        NOW,
        1
      ).map((t) => t.id)
    ).toEqual(['t2', 't3'])
  })
})
