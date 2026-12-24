import { describe, expect, it } from 'vitest'

import { createDefaultTask } from '@/data/task-model'
import type { Status } from '@/data/tasks-data'
import { groupTasksByStatus, resolveTaskStatus } from './task-status-helpers'

const status = (id: string, order: number, type: Status['type'] = 'todo'): Status => ({
  id,
  name: id,
  color: '#6b7280',
  type,
  order
})

// Deliberately out of order: the lowest `order` is not the first element.
const unsorted = (): Status[] => [
  status('doing', 1, 'in_progress'),
  status('done', 2, 'done'),
  status('todo', 0)
]

describe('resolveTaskStatus', () => {
  it('returns the status the task holds when it is one of the project statuses', () => {
    expect(resolveTaskStatus('done', unsorted())?.id).toBe('done')
  })

  it('falls back to the lowest-order status for a deleted or foreign status id', () => {
    expect(resolveTaskStatus('deleted-status', unsorted())?.id).toBe('todo')
    expect(resolveTaskStatus('other-project-status', unsorted())?.id).toBe('todo')
  })

  it('falls back to the lowest-order status when no status is set', () => {
    expect(resolveTaskStatus('', unsorted())?.id).toBe('todo')
  })

  it('returns undefined when the project has no statuses', () => {
    expect(resolveTaskStatus('todo', [])).toBeUndefined()
    expect(resolveTaskStatus('', [])).toBeUndefined()
  })

  it('leaves the statuses array in its original order', () => {
    const statuses = unsorted()
    resolveTaskStatus('missing', statuses)
    expect(statuses.map((s) => s.id)).toEqual(['doing', 'done', 'todo'])
  })

  it.each(['done', 'missing', ''])(
    'reads statusId %j as the bucket groupTasksByStatus files the task into',
    (statusId) => {
      const statuses = unsorted()
      const task = { ...createDefaultTask('p1', statusId), id: 'task-1' }

      const bucket = groupTasksByStatus([task], statuses).find((group) =>
        group.tasks.some((t) => t.id === task.id)
      )

      expect(resolveTaskStatus(statusId, statuses)?.id).toBe(bucket?.status.id)
    }
  )
})
