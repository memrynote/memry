import { describe, expect, it } from 'vitest'

import { getSubtasks } from '@/lib/subtask-utils'
import { createDefaultTask, type Task } from '@/data/task-model'
import { getCompletedTasksWithBranches } from './task-view-helpers'

const DONE_AT = new Date('2026-08-19T10:00:00.000Z')

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
  ...createDefaultTask('p1', 'todo', id),
  id,
  ...overrides
})

const ids = (tasks: Task[]): string[] => tasks.map((item) => item.id)

describe('getCompletedTasksWithBranches', () => {
  it("keeps a done parent's subtasks, so its row resolves them", () => {
    const tasks = [
      task('parent', { completedAt: DONE_AT, subtaskIds: ['child'] }),
      task('child', { parentId: 'parent', completedAt: DONE_AT })
    ]

    const done = getCompletedTasksWithBranches(tasks)

    expect(ids(getSubtasks('parent', done))).toEqual(['child'])
  })

  it('reaches subtasks at any depth, open ones included', () => {
    const tasks = [
      task('parent', { completedAt: DONE_AT, subtaskIds: ['child'] }),
      task('child', { parentId: 'parent', completedAt: DONE_AT, subtaskIds: ['grandchild'] }),
      task('grandchild', { parentId: 'child' })
    ]

    expect(ids(getCompletedTasksWithBranches(tasks))).toEqual(['parent', 'child', 'grandchild'])
  })

  it('leaves out archived subtasks and the branches of open parents', () => {
    const tasks = [
      task('done', { completedAt: DONE_AT, subtaskIds: ['archived'] }),
      task('archived', { parentId: 'done', completedAt: DONE_AT, archivedAt: DONE_AT }),
      task('open', { subtaskIds: ['done-child'] }),
      task('done-child', { parentId: 'open', completedAt: DONE_AT })
    ]

    expect(ids(getCompletedTasksWithBranches(tasks))).toEqual(['done'])
  })
})
