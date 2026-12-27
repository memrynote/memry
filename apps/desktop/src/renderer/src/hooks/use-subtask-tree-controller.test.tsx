import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Task } from '@/data/task-model'
import { validateSubtaskRelationship } from '@/lib/subtask-utils'

import { useSubtaskTreeController } from './use-subtask-tree-controller'

const mocks = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

const INVALID_PARENT = "A task can't go there"
const FAILED_TO_ADD = 'Failed to add subtask'

const task = (id: string, parentId: string | null, projectId = 'project-1'): Task => ({
  id,
  title: id,
  description: '',
  projectId,
  statusId: 'status-todo',
  priority: 'none',
  dueDate: null,
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  tags: [],
  parentId,
  subtaskIds: [],
  createdAt: new Date(2026, 0, 1),
  completedAt: null,
  archivedAt: null
})

// a > b > c is a nested chain; d is a childless top-level task.
const TASKS = [task('a', null), task('b', 'a'), task('c', 'b'), task('d', null)]

function setup(allowNested: boolean) {
  const createTask = vi.fn<(task: Task) => void>()
  const updateTask = vi.fn<(taskId: string, updates: Partial<Task>) => void>()
  const { result } = renderHook(() =>
    useSubtaskTreeController({
      tasks: TASKS,
      allowNested,
      contextIds: new Set(),
      createTask,
      updateTask,
      onZoom: vi.fn(),
      openTask: vi.fn(),
      toggleComplete: vi.fn(),
      deleteTask: vi.fn()
    })
  )
  return { result, createTask, updateTask }
}

beforeEach(() => {
  mocks.toastError.mockClear()
})

describe('useSubtaskTreeController moveUnder', () => {
  it.each([
    { name: 'a top-level task under a top-level task', allowNested: false, id: 'd', parent: 'a' },
    { name: 'a task under a subtask when nesting is on', allowNested: true, id: 'd', parent: 'b' },
    { name: 'a nested subtask out to the top level', allowNested: false, id: 'c', parent: null },
    { name: 'a subtask out to the top level', allowNested: true, id: 'b', parent: null }
  ])('re-parents $name', ({ allowNested, id, parent }) => {
    const { result, updateTask } = setup(allowNested)

    act(() => result.current.value.moveUnder(id, parent))

    expect(updateTask).toHaveBeenCalledExactlyOnceWith(id, { parentId: parent })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'under itself', allowNested: true, id: 'd', parent: 'd' },
    { name: 'under its own child', allowNested: false, id: 'a', parent: 'b' },
    { name: 'under its own grandchild', allowNested: true, id: 'a', parent: 'c' },
    { name: 'under a subtask when nesting is off', allowNested: false, id: 'd', parent: 'b' },
    { name: 'under a task that does not exist', allowNested: true, id: 'd', parent: 'gone' }
  ])('refuses to move a task $name and says so', ({ allowNested, id, parent }) => {
    const { result, updateTask } = setup(allowNested)

    expect(result.current.value.canMoveUnder(id, parent)).toBe(false)
    act(() => result.current.value.moveUnder(id, parent))

    expect(updateTask).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(INVALID_PARENT)
  })

  it.each([
    { name: 'its current parent', id: 'b', parent: 'a' },
    { name: 'the top level it already sits at', id: 'a', parent: null },
    { name: 'any parent when the task is unknown', id: 'gone', parent: 'a' }
  ])('does nothing for a move to $name', ({ id, parent }) => {
    const { result, updateTask } = setup(true)

    act(() => result.current.value.moveUnder(id, parent))

    expect(updateTask).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})

describe('useSubtaskTreeController addSubtask', () => {
  it.each([
    { name: 'a top-level task', allowNested: false, parent: 'a' },
    { name: 'a subtask when nesting is on', allowNested: true, parent: 'b' }
  ])('creates a subtask under $name', ({ allowNested, parent }) => {
    const { result, createTask } = setup(allowNested)

    expect(result.current.value.canAddUnder(parent)).toBe(true)
    act(() => result.current.value.addSubtask(parent, 'Write tests'))

    expect(createTask).toHaveBeenCalledOnce()
    expect(createTask.mock.calls[0][0]).toMatchObject({
      title: 'Write tests',
      parentId: parent,
      projectId: 'project-1'
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'a parent that does not exist', allowNested: true, parent: 'gone' },
    { name: 'a subtask when nesting is off', allowNested: false, parent: 'b' }
  ])('refuses to add under $name and says so', ({ allowNested, parent }) => {
    const { result, createTask } = setup(allowNested)

    expect(result.current.value.canAddUnder(parent)).toBe(false)
    act(() => result.current.value.addSubtask(parent, 'Write tests'))

    expect(createTask).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(FAILED_TO_ADD)
  })
})

describe('useSubtaskTreeController draft row', () => {
  it('closes the draft only for its own parent, and always when no parent is named', () => {
    const { result } = setup(false)

    act(() => result.current.value.openDraft('a'))
    act(() => result.current.value.closeDraft('d'))
    expect(result.current.value.draftParentId).toBe('a')

    act(() => result.current.value.closeDraft('a'))
    expect(result.current.value.draftParentId).toBeNull()

    act(() => result.current.value.openDraft('d'))
    act(() => result.current.value.closeDraft())
    expect(result.current.value.draftParentId).toBeNull()
  })
})

describe('useSubtaskTreeController canMoveUnder parity with validateSubtaskRelationship', () => {
  const parityTasks: Task[] = [
    task('root-1', null, 'project-1'),
    task('child-1', 'root-1', 'project-1'),
    task('grandchild-1', 'child-1', 'project-1'),
    task('leaf-1', null, 'project-1'),
    task('other-root', null, 'project-2'),
    task('other-child', 'other-root', 'project-2'),
    // Corrupted 2-node cycle + self-loop + orphaned parent reference.
    task('cycle-a', 'cycle-b', 'project-1'),
    task('cycle-b', 'cycle-a', 'project-1'),
    task('self-loop', 'self-loop', 'project-1'),
    task('orphan', 'missing-parent', 'project-1')
  ]

  const allIds = [...parityTasks.map((t) => t.id), 'nonexistent-id']

  it.each([false, true])(
    'matches validateSubtaskRelationship for every (task, parent) pair when allowNested=%s',
    (allowNested) => {
      const { result } = renderHook(() =>
        useSubtaskTreeController({
          tasks: parityTasks,
          allowNested,
          contextIds: new Set(),
          createTask: vi.fn(),
          updateTask: vi.fn(),
          onZoom: vi.fn(),
          openTask: vi.fn(),
          toggleComplete: vi.fn(),
          deleteTask: vi.fn()
        })
      )

      for (const taskId of allIds) {
        expect(result.current.value.canMoveUnder(taskId, null)).toBe(true)
        for (const parentId of allIds) {
          const expected = validateSubtaskRelationship(
            parentId,
            taskId,
            parityTasks,
            allowNested
          ).valid
          expect(
            result.current.value.canMoveUnder(taskId, parentId),
            `canMoveUnder(${taskId}, ${parentId}) allowNested=${String(allowNested)}`
          ).toBe(expected)
        }
      }

      // Specific invariants called out explicitly.
      expect(result.current.value.canMoveUnder('leaf-1', 'other-root')).toBe(false)
      expect(result.current.value.canMoveUnder('root-1', 'leaf-1')).toBe(allowNested)
      expect(result.current.value.canMoveUnder('root-1', 'grandchild-1')).toBe(false)
      expect(result.current.value.canMoveUnder('nonexistent-id', 'leaf-1')).toBe(false)
      expect(result.current.value.parentOf('child-1')).toBe('root-1')
      expect(result.current.value.parentOf('nonexistent-id')).toBeNull()
    }
  )
})
