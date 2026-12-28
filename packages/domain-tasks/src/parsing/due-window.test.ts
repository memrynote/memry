import { describe, expect, it } from 'vitest'
import { getFilteredTasks, getTaskTabCounts, getTasksInDueWindow } from './due-window.ts'
import type { ViewProject, ViewTask } from './types.ts'

const NOW = new Date(2026, 4, 15, 14, 30, 0, 0)

const PROJECTS: ViewProject[] = [
  {
    id: 'p1',
    statuses: [
      { id: 'p1-todo', type: 'todo' },
      { id: 'p1-prog', type: 'in_progress' },
      { id: 'p1-done', type: 'done' },
      { id: 'p1-cancel', type: 'done' }
    ]
  },
  {
    id: 'p2',
    statuses: [
      { id: 'p2-todo', type: 'todo' },
      { id: 'p2-done', type: 'done' }
    ]
  }
]

const makeTask = (overrides: Partial<ViewTask> & { id: string }): ViewTask => ({
  projectId: 'p1',
  statusId: 'p1-todo',
  parentId: null,
  dueDate: null,
  startDate: null,
  completedAt: null,
  archivedAt: null,
  ...overrides
})

describe('due-window single-pass views and tab counts', () => {
  it('handles nested subtasks, completed children under open parents, and archived/missing parents', () => {
    const tasks: ViewTask[] = [
      makeTask({ id: 'root-open', dueDate: new Date(2026, 4, 15, 0, 0, 0, 0) }),
      makeTask({
        id: 'child-done',
        parentId: 'root-open',
        statusId: 'p1-done',
        completedAt: NOW,
        dueDate: new Date(2026, 4, 15, 23, 59, 59, 999)
      }),
      makeTask({
        id: 'grandchild-tomorrow',
        parentId: 'child-done',
        dueDate: new Date(2026, 4, 16, 0, 0, 0, 0)
      }),
      makeTask({
        id: 'root-done',
        statusId: 'p1-done',
        completedAt: NOW
      }),
      makeTask({
        id: 'child-of-done',
        parentId: 'root-done',
        dueDate: new Date(2026, 4, 15, 12, 0, 0, 0)
      }),
      makeTask({ id: 'archived-root', archivedAt: NOW }),
      makeTask({
        id: 'live-under-archived',
        parentId: 'archived-root',
        dueDate: new Date(2026, 4, 15, 12, 0, 0, 0)
      }),
      makeTask({
        id: 'orphan',
        parentId: 'missing-parent',
        dueDate: new Date(2026, 4, 15, 12, 0, 0, 0)
      }),
      makeTask({
        id: 'archived-subtask',
        parentId: 'archived-root',
        archivedAt: NOW
      })
    ]

    // `all` includes open root + its entire subtree (even completed child and grandchild),
    // while date tabs exclude the completed child and any task under archived/missing/done roots.
    expect(getTaskTabCounts(tasks, PROJECTS, null, NOW)).toEqual({
      all: 3,
      archived: 1,
      today: 1,
      tomorrow: 1,
      next7: 2
    })

    expect(getFilteredTasks(tasks, 'all', 'view', PROJECTS, NOW).map((t) => t.id)).toEqual([
      'root-open',
      'child-done',
      'grandchild-tomorrow'
    ])
    expect(getFilteredTasks(tasks, 'completed', 'view', PROJECTS, NOW).map((t) => t.id)).toEqual([
      'root-done',
      'child-of-done'
    ])
  })

  it('preserves archived-cycle semantics where a live cycle root counts in all but not placed date windows', () => {
    const tasks: ViewTask[] = [
      // Archived cycle: 'a-live' < 'b-arch' so 'a-live' is root in allTree,
      // but once archived tasks are removed its parent 'b-arch' is dangling.
      makeTask({
        id: 'a-live',
        parentId: 'b-arch',
        dueDate: new Date(2026, 4, 15, 12, 0, 0, 0)
      }),
      makeTask({
        id: 'b-arch',
        parentId: 'a-live',
        archivedAt: NOW
      }),
      // Pure live cycle: 'c-live' < 'd-live', both remain placed in liveTree.
      makeTask({
        id: 'c-live',
        parentId: 'd-live',
        dueDate: new Date(2026, 4, 15, 12, 0, 0, 0)
      }),
      makeTask({
        id: 'd-live',
        parentId: 'c-live',
        dueDate: new Date(2026, 4, 16, 12, 0, 0, 0)
      })
    ]

    expect(getTaskTabCounts(tasks, PROJECTS, null, NOW)).toEqual({
      all: 3,
      archived: 0,
      today: 1,
      tomorrow: 1,
      next7: 2
    })
  })

  it('handles midnight due-date boundaries, startDate, overdue precedence, and missing projects', () => {
    const tasks: ViewTask[] = [
      makeTask({ id: 'overdue-end-of-yesterday', dueDate: new Date(2026, 4, 14, 23, 59, 59, 999) }),
      makeTask({ id: 'today-midnight', dueDate: new Date(2026, 4, 15, 0, 0, 0, 0) }),
      makeTask({ id: 'today-end', dueDate: new Date(2026, 4, 15, 23, 59, 59, 999) }),
      makeTask({ id: 'tomorrow-midnight', dueDate: new Date(2026, 4, 16, 0, 0, 0, 0) }),
      makeTask({ id: 'day6-end', dueDate: new Date(2026, 4, 21, 23, 59, 59, 999) }),
      makeTask({ id: 'day7-midnight', dueDate: new Date(2026, 4, 22, 0, 0, 0, 0) }),
      makeTask({
        id: 'started-future-due',
        startDate: new Date(2026, 4, 15, 23, 59, 59, 999),
        dueDate: new Date(2026, 4, 30, 12, 0, 0, 0)
      }),
      makeTask({
        id: 'started-and-overdue',
        startDate: new Date(2026, 4, 10, 0, 0, 0, 0),
        dueDate: new Date(2026, 4, 14, 12, 0, 0, 0)
      }),
      makeTask({
        id: 'deleted-project-task',
        projectId: 'deleted-proj',
        statusId: 'deleted-status',
        dueDate: new Date(2026, 4, 15, 9, 0, 0, 0)
      })
    ]

    expect(getTasksInDueWindow(tasks, PROJECTS, 'today', NOW).map((t) => t.id)).toEqual([
      'overdue-end-of-yesterday',
      'started-and-overdue',
      'today-midnight',
      'today-end',
      'started-future-due',
      'deleted-project-task'
    ])

    expect(getTasksInDueWindow(tasks, PROJECTS, 'tomorrow', NOW).map((t) => t.id)).toEqual([
      'tomorrow-midnight'
    ])

    expect(getTasksInDueWindow(tasks, PROJECTS, 'next7', NOW).map((t) => t.id)).toEqual([
      'overdue-end-of-yesterday',
      'started-and-overdue',
      'today-midnight',
      'today-end',
      'tomorrow-midnight',
      'day6-end',
      'deleted-project-task'
    ])

    expect(getTaskTabCounts(tasks, PROJECTS, null, NOW)).toEqual({
      all: 9,
      archived: 0,
      today: 6,
      tomorrow: 1,
      next7: 7
    })
  })

  it('short-circuits project view to non-archived tasks in that project and handles empty inputs', () => {
    const tasks: ViewTask[] = [
      makeTask({ id: 'p1-open', projectId: 'p1' }),
      makeTask({ id: 'p1-done', projectId: 'p1', statusId: 'p1-done', completedAt: NOW }),
      makeTask({ id: 'p1-arch', projectId: 'p1', archivedAt: NOW }),
      makeTask({ id: 'p2-open', projectId: 'p2', statusId: 'p2-todo' })
    ]

    expect(getFilteredTasks(tasks, 'p1', 'project', PROJECTS, NOW).map((t) => t.id)).toEqual([
      'p1-open',
      'p1-done'
    ])
    expect(getFilteredTasks([], 'p1', 'project', PROJECTS, NOW)).toEqual([])
    expect(getTaskTabCounts([], PROJECTS, null, NOW)).toEqual({
      all: 0,
      archived: 0,
      today: 0,
      tomorrow: 0,
      next7: 0
    })
  })

  it('preserves first-match semantics when duplicate project or status ids exist', () => {
    const duplicateProjects: ViewProject[] = [
      {
        id: 'p1',
        statuses: [
          { id: 's1', type: 'todo' },
          { id: 's1', type: 'done' }
        ]
      },
      {
        id: 'p1',
        statuses: [{ id: 's1', type: 'done' }]
      }
    ]
    const tasks = [makeTask({ id: 't1', projectId: 'p1', statusId: 's1' })]

    // First matching project + first matching status is 'todo', so t1 stays open.
    expect(getTaskTabCounts(tasks, duplicateProjects, null, NOW).all).toBe(1)
    // Empty scope string matches `scopeTasksByProject('')` by keeping all projects.
    expect(getTaskTabCounts(tasks, duplicateProjects, '', NOW).all).toBe(1)
  })
})
