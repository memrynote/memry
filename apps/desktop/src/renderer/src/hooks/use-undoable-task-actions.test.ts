import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useUndoableTaskActions, UNDOABLE_FIELDS } from './use-undoable-task-actions'
import type { Task, Priority } from '@/data/task-model'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn()
  }
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn()
  })
}))

const tasksServiceMocks = vi.hoisted(() => ({
  complete: vi.fn(),
  undoCompletion: vi.fn(),
  restore: vi.fn()
}))
vi.mock('@/services/tasks-service', () => ({
  completeTask: tasksServiceMocks.complete,
  undoCompletion: tasksServiceMocks.undoCompletion,
  restoreTasks: tasksServiceMocks.restore
}))

import { toast } from 'sonner'

// ============================================================================
// FACTORIES
// ============================================================================

const makeTask = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1',
  title: 'Test task',
  description: '',
  projectId: 'proj-1',
  statusId: 'status-todo',
  priority: 'none' as Priority,
  dueDate: null,
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  parentId: null,
  subtaskIds: [],
  createdAt: new Date('2026-01-01'),
  completedAt: null,
  archivedAt: null,
  ...overrides
})

const makeSubtask = (parentId: string, overrides: Partial<Task> = {}): Task =>
  makeTask({
    id: `subtask-${Math.random().toString(36).slice(2, 7)}`,
    parentId,
    title: 'Subtask',
    ...overrides
  })

// ============================================================================
// SETUP
// ============================================================================

function setup(taskOverrides: Partial<Task>[] = [{}]) {
  const tasks = taskOverrides.map((o) => makeTask(o))

  const deps = {
    tasks,
    addTask: vi.fn(),
    updateTask: vi.fn(),
    deleteTask: vi.fn(),
    registerUndo: vi.fn().mockReturnValue('undo-123'),
    removeUndoEntry: vi.fn(),
    projects: [
      {
        id: 'proj-1',
        name: 'Project',
        color: '#000',
        isArchived: false,
        statuses: [
          { id: 'status-todo', name: 'To Do', type: 'todo' as const, position: 0, isDefault: true },
          {
            id: 'status-progress',
            name: 'In Progress',
            type: 'in_progress' as const,
            position: 1,
            isDefault: false
          },
          { id: 'status-done', name: 'Done', type: 'done' as const, position: 2, isDefault: true }
        ]
      }
    ]
  }

  const { result } = renderHook(() => useUndoableTaskActions(deps))
  return { result, deps }
}

// ============================================================================
// TESTS
// ============================================================================

describe('useUndoableTaskActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tasksServiceMocks.restore.mockResolvedValue({ success: true, count: 1 })
  })

  // ---------- createTask ----------

  describe('createTask', () => {
    it('should call addTask with the task', () => {
      const { result, deps } = setup()
      const task = makeTask({ id: 'new-task', title: 'New' })

      act(() => {
        void result.current.createTask(task)
      })

      expect(deps.addTask).toHaveBeenCalledWith(task)
    })

    it('should resolve with the stored id that addTask reports', async () => {
      const { result, deps } = setup()
      deps.addTask.mockResolvedValue('stored-id')

      await expect(result.current.createTask(makeTask({ id: 'temp-id' }))).resolves.toBe(
        'stored-id'
      )
    })

    it('should resolve with null when addTask reports nothing', async () => {
      const { result } = setup()

      await expect(result.current.createTask(makeTask({ id: 'temp-id' }))).resolves.toBeNull()
    })

    it('should register undo after creating', () => {
      const { result, deps } = setup()
      const task = makeTask({ id: 'new-task', title: 'New' })

      act(() => {
        void result.current.createTask(task)
      })

      expect(deps.registerUndo).toHaveBeenCalledWith(
        expect.stringContaining('New'),
        expect.any(Function)
      )
    })

    it('should undo by deleting the created task', () => {
      const { result, deps } = setup()
      const task = makeTask({ id: 'new-task', title: 'New' })

      act(() => {
        void result.current.createTask(task)
      })

      // #when — execute the registered undo function
      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      expect(deps.deleteTask).toHaveBeenCalledWith('new-task')
    })
  })

  // ---------- deleteTask ----------

  describe('deleteTask', () => {
    it('should capture full task snapshot before delete', () => {
      const _task = makeTask({ id: 'task-1', title: 'Delete me', priority: 'high' })
      const { result, deps } = setup([{ id: 'task-1', title: 'Delete me', priority: 'high' }])

      act(() => {
        result.current.deleteTask('task-1')
      })

      expect(deps.deleteTask).toHaveBeenCalledWith('task-1')
    })

    // #3538: the same task comes back under its own id through core `tasks::restore`.
    it('should register undo that restores the task under the same id', async () => {
      const { result, deps } = setup([{ id: 'task-1', title: 'Delete me' }])

      act(() => {
        result.current.deleteTask('task-1')
      })

      expect(deps.registerUndo).toHaveBeenCalledWith(
        expect.stringContaining('Delete me'),
        expect.any(Function)
      )

      // #when — execute undo
      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      // Once the delete it undoes is answered.
      await vi.waitFor(() => expect(tasksServiceMocks.restore).toHaveBeenCalledWith(['task-1']))
      expect(deps.addTask).not.toHaveBeenCalled()
    })

    it('restores the subtasks deleted with the task under their own ids, parent first', async () => {
      const { result, deps } = setup([
        { id: 'parent', title: 'Parent', subtaskIds: ['child'] },
        { id: 'child', title: 'Child', parentId: 'parent', subtaskIds: ['grandchild'] },
        { id: 'grandchild', title: 'Grandchild', parentId: 'child' }
      ])

      act(() => {
        result.current.deleteTask('parent')
      })
      deps.registerUndo.mock.calls[0][1]()

      await vi.waitFor(() =>
        expect(tasksServiceMocks.restore).toHaveBeenCalledExactlyOnceWith([
          'parent',
          'child',
          'grandchild'
        ])
      )
      expect(deps.addTask).not.toHaveBeenCalled()
      expect(deps.updateTask).not.toHaveBeenCalled()
    })

    it('waits for every subtask delete before it restores', async () => {
      const { result, deps } = setup([
        { id: 'parent', title: 'Parent', subtaskIds: ['child'] },
        { id: 'child', title: 'Child', parentId: 'parent' }
      ])
      let answerChild: (ok: boolean) => void = () => {}
      deps.deleteTask.mockImplementation((id: string) =>
        id === 'child'
          ? new Promise<boolean>((done) => (answerChild = done))
          : Promise.resolve(true)
      )

      act(() => {
        result.current.deleteTask('parent')
      })
      deps.registerUndo.mock.calls[0][1]()
      await new Promise((done) => setTimeout(done, 0))
      expect(tasksServiceMocks.restore).not.toHaveBeenCalled()

      answerChild(true)
      await vi.waitFor(() => expect(tasksServiceMocks.restore).toHaveBeenCalledTimes(1))
    })

    // The toast and Mod+Z hold the same undo: after one ran, the other must not revive a later
    // delete of the same id.
    it('restores once when both the toast Undo and Mod+Z run', async () => {
      const { result, deps } = setup([{ id: 'task-1', title: 'Gone' }])

      act(() => {
        result.current.deleteTask('task-1')
      })
      const toastOptions = (toast.success as ReturnType<typeof vi.fn>).mock.calls[0][1]
      toastOptions.action.onClick()
      deps.registerUndo.mock.calls[0][1]()

      await vi.waitFor(() => expect(tasksServiceMocks.restore).toHaveBeenCalled())
      await new Promise((done) => setTimeout(done, 0))
      expect(tasksServiceMocks.restore).toHaveBeenCalledTimes(1)
    })

    it('reports a restore that failed', async () => {
      tasksServiceMocks.restore.mockResolvedValueOnce({ success: false, count: 0, error: 'x' })
      const { result, deps } = setup([{ id: 'task-1', title: 'Gone' }])

      act(() => {
        result.current.deleteTask('task-1')
      })
      deps.registerUndo.mock.calls[0][1]()

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    })

    it('should show toast with undo button', () => {
      const { result } = setup([{ id: 'task-1', title: 'Gone' }])

      act(() => {
        result.current.deleteTask('task-1')
      })

      expect(toast.success).toHaveBeenCalledWith(
        'Task deleted',
        expect.objectContaining({
          duration: 10000,
          action: expect.objectContaining({ label: 'Undo' })
        })
      )
    })

    it('should remove undo entry from stack when toast undo clicked (double-fire prevention)', () => {
      const { result, deps } = setup([{ id: 'task-1', title: 'Gone' }])

      act(() => {
        result.current.deleteTask('task-1')
      })

      // #when — simulate toast undo button click
      const toastCall = (toast.success as ReturnType<typeof vi.fn>).mock.calls[0]
      const toastOptions = toastCall[1]
      toastOptions.action.onClick()

      expect(deps.removeUndoEntry).toHaveBeenCalledWith('undo-123')
    })

    it('should be a no-op for non-existent task', () => {
      const { result, deps } = setup()

      act(() => {
        result.current.deleteTask('non-existent')
      })

      expect(deps.deleteTask).not.toHaveBeenCalled()
      expect(deps.registerUndo).not.toHaveBeenCalled()
    })
  })

  // ---------- completeTask ----------

  describe('deleteTask - keep subtasks', () => {
    const settle = () => new Promise((done) => setTimeout(done, 0))
    const setupBranch = () =>
      setup([
        { id: 'parent', title: 'Parent', subtaskIds: ['child-a', 'child-b'] },
        { id: 'child-a', title: 'A', parentId: 'parent' },
        { id: 'child-b', title: 'B', parentId: 'parent' }
      ])

    // `tasks_delete` with `promote` moves the subtasks up in the delete's own transaction, so
    // no separate reparent can be overtaken by the delete (#6763).
    it('sends one promote delete of the parent and no reparent', () => {
      const { result, deps } = setupBranch()

      act(() => {
        result.current.deleteTask('parent', 'keep')
      })

      expect(deps.deleteTask.mock.calls).toEqual([['parent', 'promote']])
      expect(deps.updateTask).not.toHaveBeenCalled()
    })

    it('undo restores the parent once the delete is answered and re-points the subtasks', async () => {
      const { result, deps } = setupBranch()
      let answer: (ok: boolean) => void = () => {}
      deps.deleteTask.mockImplementation(() => new Promise<boolean>((done) => (answer = done)))

      act(() => {
        result.current.deleteTask('parent', 'keep')
      })
      deps.registerUndo.mock.calls[0][1]()
      await settle()
      expect(tasksServiceMocks.restore).not.toHaveBeenCalled()

      answer(true)
      await vi.waitFor(() =>
        expect(deps.updateTask).toHaveBeenCalledWith('child-b', { parentId: 'parent' })
      )
      expect(tasksServiceMocks.restore).toHaveBeenCalledExactlyOnceWith(['parent'])
      expect(deps.updateTask).toHaveBeenCalledWith('child-a', { parentId: 'parent' })
      expect(deps.addTask).not.toHaveBeenCalled()
    })
  })

  // The context `deleteTask` resolves false on a failed write; the task is still there, so
  // the toast must not offer an Undo that would recreate a duplicate.
  describe('deleteTask - failed delete', () => {
    it.each(['keep', 'delete'] as const)(
      'shows the error toast and withdraws the undo (%s)',
      async (subtasks) => {
        const { result, deps } = setup([
          { id: 'parent', title: 'Parent', subtaskIds: ['child'] },
          { id: 'child', title: 'Child', parentId: 'parent' }
        ])
        deps.deleteTask.mockResolvedValue(false)

        act(() => {
          result.current.deleteTask('parent', subtasks)
        })
        await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))

        expect(deps.removeUndoEntry).toHaveBeenCalledWith('undo-123')
        expect(toast.dismiss).toHaveBeenCalled()
        deps.registerUndo.mock.calls[0][1]()
        await new Promise((done) => setTimeout(done, 0))
        expect(tasksServiceMocks.restore).not.toHaveBeenCalled()
      }
    )
  })

  // ---------- completeTask ----------

  describe('completeTask', () => {
    it('should mark task as done with correct status', () => {
      const { result, deps } = setup([{ id: 'task-1', statusId: 'status-todo' }])

      act(() => {
        result.current.completeTask('task-1')
      })

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          statusId: 'status-done',
          completedAt: expect.any(Date)
        })
      )
    })

    it('should register undo that restores previous status', () => {
      const { result, deps } = setup([{ id: 'task-1', statusId: 'status-progress' }])

      act(() => {
        result.current.completeTask('task-1')
      })

      expect(deps.registerUndo).toHaveBeenCalledWith(
        expect.stringContaining('Test task'),
        expect.any(Function)
      )

      // #when — undo
      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          statusId: 'status-progress',
          completedAt: null
        })
      )
    })

    it('should complete subtasks when parent completed', () => {
      const sub1 = makeSubtask('task-1', { id: 'sub-1', statusId: 'status-todo' })
      const sub2 = makeSubtask('task-1', {
        id: 'sub-2',
        statusId: 'status-done',
        completedAt: new Date()
      })
      const parent = makeTask({
        id: 'task-1',
        subtaskIds: ['sub-1', 'sub-2'],
        statusId: 'status-todo'
      })

      const deps = {
        tasks: [parent, sub1, sub2],
        addTask: vi.fn(),
        updateTask: vi.fn(),
        deleteTask: vi.fn(),
        registerUndo: vi.fn().mockReturnValue('undo-456'),
        removeUndoEntry: vi.fn(),
        projects: [
          {
            id: 'proj-1',
            name: 'Project',
            color: '#000',
            isArchived: false,
            statuses: [
              {
                id: 'status-todo',
                name: 'To Do',
                type: 'todo' as const,
                position: 0,
                isDefault: true
              },
              {
                id: 'status-done',
                name: 'Done',
                type: 'done' as const,
                position: 2,
                isDefault: true
              }
            ]
          }
        ]
      }

      const { result } = renderHook(() => useUndoableTaskActions(deps))

      act(() => {
        result.current.completeTask('task-1')
      })

      // sub-1 (incomplete) should be completed; sub-2 (already done) should not be touched
      const sub1Update = deps.updateTask.mock.calls.find(([id]: [string]) => id === 'sub-1')
      expect(sub1Update).toBeDefined()
      expect(sub1Update![1]).toMatchObject({ statusId: 'status-done' })
    })

    it('should undo restoring subtask states', () => {
      const sub1 = makeSubtask('task-1', { id: 'sub-1', statusId: 'status-todo' })
      const parent = makeTask({
        id: 'task-1',
        subtaskIds: ['sub-1'],
        statusId: 'status-progress'
      })

      const deps = {
        tasks: [parent, sub1],
        addTask: vi.fn(),
        updateTask: vi.fn(),
        deleteTask: vi.fn(),
        registerUndo: vi.fn().mockReturnValue('undo-789'),
        removeUndoEntry: vi.fn(),
        projects: [
          {
            id: 'proj-1',
            name: 'Project',
            color: '#000',
            isArchived: false,
            statuses: [
              {
                id: 'status-todo',
                name: 'To Do',
                type: 'todo' as const,
                position: 0,
                isDefault: true
              },
              {
                id: 'status-progress',
                name: 'In Progress',
                type: 'in_progress' as const,
                position: 1,
                isDefault: false
              },
              {
                id: 'status-done',
                name: 'Done',
                type: 'done' as const,
                position: 2,
                isDefault: true
              }
            ]
          }
        ]
      }

      const { result } = renderHook(() => useUndoableTaskActions(deps))

      act(() => {
        result.current.completeTask('task-1')
      })

      // #when — undo
      deps.updateTask.mockClear()
      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      // parent restored
      const parentRestore = deps.updateTask.mock.calls.find(([id]: [string]) => id === 'task-1')
      expect(parentRestore![1]).toMatchObject({ statusId: 'status-progress', completedAt: null })

      // subtask restored
      const sub1Restore = deps.updateTask.mock.calls.find(([id]: [string]) => id === 'sub-1')
      expect(sub1Restore![1]).toMatchObject({ statusId: 'status-todo', completedAt: null })
    })
  })

  // ---------- completeTask (repeating) ----------

  // Main rolls the series (task-completion-domain.test.ts); the hook asks for
  // the completion and keeps what undo needs.
  describe('completeTask - repeating', () => {
    const repeatConfig = {
      frequency: 'daily' as const,
      interval: 1,
      endType: 'never' as const,
      completedCount: 0,
      createdAt: new Date('2026-01-01')
    }

    function setupRepeating() {
      return setup([
        { id: 'repeat-1', isRepeating: true, dueDate: new Date('2026-03-01'), repeatConfig }
      ])
    }

    it('completes through main and leaves the next occurrence to it', async () => {
      tasksServiceMocks.complete.mockResolvedValue({
        success: true,
        task: {},
        nextOccurrence: { id: 'next-1', dueDate: '2026-03-02' }
      })
      const { result, deps } = setupRepeating()

      act(() => {
        result.current.completeTask('repeat-1')
      })

      expect(tasksServiceMocks.complete).toHaveBeenCalledWith({
        id: 'repeat-1',
        completedAt: expect.any(String)
      })
      expect(deps.addTask).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())
    })

    it('undoes by handing main back what the completion wrote, next occurrence included', async () => {
      const undo = {
        changed: [{ taskId: 'repeat-1', fields: [{ field: 'completedAt', value: null }] }],
        created: ['next-1']
      }
      tasksServiceMocks.complete.mockResolvedValue({
        success: true,
        task: {},
        nextOccurrence: { id: 'next-1', dueDate: '2026-03-02' },
        undo
      })
      tasksServiceMocks.undoCompletion.mockResolvedValue({ success: true })
      const { result, deps } = setupRepeating()

      act(() => {
        result.current.completeTask('repeat-1')
      })
      deps.registerUndo.mock.calls[0][1]()

      await vi.waitFor(() => expect(tasksServiceMocks.undoCompletion).toHaveBeenCalledWith(undo))
      expect(deps.deleteTask).not.toHaveBeenCalled()
      expect(deps.updateTask).not.toHaveBeenCalledWith('repeat-1', expect.anything())
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('reports an undo that failed', async () => {
      tasksServiceMocks.complete.mockResolvedValue({
        success: true,
        task: {},
        nextOccurrence: { id: 'next-1', dueDate: '2026-03-02' },
        undo: { changed: [], created: ['next-1'] }
      })
      tasksServiceMocks.undoCompletion.mockRejectedValue(new Error('storage'))
      const { result, deps } = setupRepeating()

      act(() => {
        result.current.completeTask('repeat-1')
      })
      deps.registerUndo.mock.calls[0][1]()

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to undo action'))
    })

    it('has nothing to undo after a completion main refused', async () => {
      tasksServiceMocks.complete.mockResolvedValue({ success: false, error: 'locked' })
      const { result, deps } = setupRepeating()

      act(() => {
        result.current.completeTask('repeat-1')
      })
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
      deps.registerUndo.mock.calls[0][1]()

      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(tasksServiceMocks.undoCompletion).not.toHaveBeenCalled()
    })

    // The core rolls on every completion (`tasks_complete` without recordOnly),
    // and the workspace's `updateTask` completes through it too, so a renderer
    // roll on top of it leaves two open occurrences.
    it('leaves one next occurrence, and none after undo', async () => {
      const occurrences = new Set<string>()
      tasksServiceMocks.complete.mockImplementation(async () => {
        occurrences.add('core-next')
        return {
          success: true,
          task: {},
          nextOccurrence: { id: 'core-next', dueDate: '2026-03-02' },
          undo: { changed: [], created: ['core-next'] }
        }
      })
      tasksServiceMocks.undoCompletion.mockImplementation(async (undo: { created: string[] }) => {
        undo.created.forEach((id) => occurrences.delete(id))
        return { success: true }
      })
      const { result, deps } = setupRepeating()
      deps.updateTask.mockImplementation(async (id: string, updates: Partial<Task>) => {
        if (id === 'repeat-1' && updates.completedAt) await tasksServiceMocks.complete({ id })
      })
      deps.addTask.mockImplementation(async (task: Task) => {
        occurrences.add(task.id)
        return task.id
      })
      deps.deleteTask.mockImplementation(async (id: string) => {
        occurrences.delete(id)
      })

      act(() => {
        result.current.completeTask('repeat-1')
      })
      await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())
      expect([...occurrences]).toEqual(['core-next'])

      deps.registerUndo.mock.calls[0][1]()
      await vi.waitFor(() => expect(occurrences.size).toBe(0))
    })

    // A status menu hands its pick to `updateTaskWithUndo` and sends nothing
    // else. Main closes the occurrence and rolls the series on a done status
    // (update.rs, commands.ts updateTask), and a completion that lands after
    // such a write finds nothing left to roll.
    function coreSeries() {
      const core = { closed: false, statusId: 'status-todo', occurrences: [] as string[] }
      const close = (statusId: string) => {
        core.closed = true
        core.statusId = statusId
        core.occurrences.push('core-next')
      }
      tasksServiceMocks.complete.mockImplementation(async () => {
        if (core.closed) {
          return { success: true, task: { statusId: core.statusId }, nextOccurrence: null }
        }
        close('status-done')
        return {
          success: true,
          task: { statusId: core.statusId },
          nextOccurrence: { id: 'core-next', dueDate: '2026-03-02' },
          undo: { changed: [], created: ['core-next'] }
        }
      })
      tasksServiceMocks.undoCompletion.mockImplementation(async (undo: { created: string[] }) => {
        core.occurrences = core.occurrences.filter((o) => !undo.created.includes(o))
        return { success: true }
      })
      return { core, close }
    }

    function pickStatusInMenu(
      result: ReturnType<typeof setup>['result'],
      deps: ReturnType<typeof setup>['deps'],
      core: ReturnType<typeof coreSeries>,
      statusId: string
    ) {
      deps.updateTask.mockImplementation(async (_id: string, updates: Partial<Task>) => {
        if (!updates.statusId) return
        if (core.core.closed) core.core.statusId = updates.statusId
        else core.close(updates.statusId)
      })
      deps.deleteTask.mockImplementation(async (id: string) => {
        core.core.occurrences = core.core.occurrences.filter((o) => o !== id)
      })
      act(() => {
        result.current.updateTaskWithUndo('repeat-1', { statusId })
      })
    }

    it('picking Done in the status menu reports the next occurrence, not the end of the series', async () => {
      const core = coreSeries()
      const { result, deps } = setupRepeating()

      pickStatusInMenu(result, deps, core, 'status-done')

      await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())
      expect(toast.success).toHaveBeenCalledWith(
        'Task completed!',
        expect.objectContaining({ description: expect.stringContaining('Next occurrence') })
      )
      expect(toast.success).not.toHaveBeenCalledWith('Series complete!', expect.anything())
      expect(core.core.occurrences).toEqual(['core-next'])

      expect(deps.registerUndo).toHaveBeenCalledTimes(1)
      deps.registerUndo.mock.calls[0][1]()
      await vi.waitFor(() => expect(core.core.occurrences).toEqual([]))
    })

    it('keeps the done status picked in the menu when the project has several', async () => {
      const core = coreSeries()
      const { result, deps } = setupRepeating()
      deps.projects[0].statuses.push({
        id: 'status-shipped',
        name: 'Shipped',
        type: 'done' as const,
        position: 3,
        isDefault: false
      })

      pickStatusInMenu(result, deps, core, 'status-shipped')

      await vi.waitFor(() => expect(core.core.statusId).toBe('status-shipped'))
      expect(core.core.occurrences).toEqual(['core-next'])
      expect(toast.success).toHaveBeenCalledWith(
        'Task completed!',
        expect.objectContaining({ description: expect.stringContaining('Next occurrence') })
      )
    })

    it('completes again after a status-menu completion that main refused', async () => {
      tasksServiceMocks.complete.mockResolvedValueOnce({ success: false, error: 'locked' })
      const { result } = setupRepeating()

      act(() => {
        result.current.updateTaskWithUndo('repeat-1', { statusId: 'status-done' })
      })
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
      expect(tasksServiceMocks.complete).toHaveBeenCalledTimes(1)

      tasksServiceMocks.complete.mockResolvedValueOnce({
        success: true,
        task: {},
        nextOccurrence: { id: 'next-1', dueDate: '2026-03-02' }
      })
      act(() => {
        result.current.updateTaskWithUndo('repeat-1', { statusId: 'status-done' })
      })
      expect(tasksServiceMocks.complete).toHaveBeenCalledTimes(2)
    })

    it('writes a done status picked for a closed occurrence as a plain status change', () => {
      const { result, deps } = setup([
        {
          id: 'repeat-1',
          isRepeating: true,
          dueDate: new Date('2026-03-01'),
          repeatConfig,
          statusId: 'status-done',
          completedAt: new Date('2026-03-01')
        }
      ])
      deps.projects[0].statuses.push({
        id: 'status-shipped',
        name: 'Shipped',
        type: 'done' as const,
        position: 3,
        isDefault: false
      })

      act(() => {
        result.current.updateTaskWithUndo('repeat-1', { statusId: 'status-shipped' })
      })

      expect(deps.updateTask).toHaveBeenCalledWith('repeat-1', { statusId: 'status-shipped' })
      expect(tasksServiceMocks.complete).not.toHaveBeenCalled()
    })
  })

  // ---------- status picks ----------

  // Status menus and the drawer picker send one status-only update.
  describe('updateTaskWithUndo - status picks', () => {
    function withShipped(deps: ReturnType<typeof setup>['deps']) {
      deps.projects[0].statuses.push({
        id: 'status-shipped',
        name: 'Shipped',
        type: 'done' as const,
        position: 3,
        isDefault: false
      })
    }

    it('completes an open task in the done status picked, not the default one', () => {
      const { result, deps } = setup([{ id: 'task-1' }, { id: 'sub-1', parentId: 'task-1' }])
      withShipped(deps)

      act(() => {
        result.current.updateTaskWithUndo('task-1', { statusId: 'status-shipped' })
      })

      const writes = deps.updateTask.mock.calls.filter(([id]) => id === 'task-1')
      expect(writes).toEqual([
        ['task-1', { statusId: 'status-shipped', completedAt: expect.any(Date) }]
      ])
      expect(deps.updateTask).toHaveBeenCalledWith(
        'sub-1',
        expect.objectContaining({ completedAt: expect.any(Date) })
      )
      expect(deps.registerUndo).toHaveBeenCalledWith('Complete "Test task"', expect.any(Function))
    })

    it('reopens a closed task in the open status picked, and its done ancestors', () => {
      const closedAt = new Date('2026-03-01')
      const { result, deps } = setup([
        { id: 'parent-1', statusId: 'status-done', completedAt: closedAt },
        { id: 'task-1', parentId: 'parent-1', statusId: 'status-done', completedAt: closedAt }
      ])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { statusId: 'status-progress' })
      })

      expect(deps.updateTask).toHaveBeenCalledWith('task-1', {
        statusId: 'status-progress',
        completedAt: null
      })
      expect(deps.updateTask).toHaveBeenCalledWith(
        'parent-1',
        expect.objectContaining({ completedAt: null })
      )
    })
  })

  // ---------- uncompleteTask ----------

  describe('uncompleteTask', () => {
    it('should move to todo status', () => {
      const { result, deps } = setup([
        {
          id: 'task-1',
          statusId: 'status-done',
          completedAt: new Date('2026-03-01')
        }
      ])

      act(() => {
        result.current.uncompleteTask('task-1')
      })

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          statusId: 'status-todo',
          completedAt: null
        })
      )
    })

    it('should register undo that re-completes', () => {
      const completedAt = new Date('2026-03-01')
      const { result, deps } = setup([{ id: 'task-1', statusId: 'status-done', completedAt }])

      act(() => {
        result.current.uncompleteTask('task-1')
      })

      // #when — undo
      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          statusId: 'status-done',
          completedAt
        })
      )
    })
  })

  // ---------- archiveTask ----------

  describe('archiveTask', () => {
    it('should set archivedAt', () => {
      const { result, deps } = setup([{ id: 'task-1' }])

      act(() => {
        result.current.archiveTask('task-1')
      })

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({ archivedAt: expect.any(Date) })
      )
    })

    it('should register undo that unarchives', () => {
      const { result, deps } = setup([{ id: 'task-1' }])

      act(() => {
        result.current.archiveTask('task-1')
      })

      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({ archivedAt: null })
      )
    })
  })

  // ---------- updateTaskWithUndo ----------

  describe('updateTaskWithUndo', () => {
    it('should register undo for priority change', () => {
      const { result, deps } = setup([{ id: 'task-1', priority: 'none' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { priority: 'high' })
      })

      expect(deps.updateTask).toHaveBeenCalledWith('task-1', { priority: 'high' })
      expect(deps.registerUndo).toHaveBeenCalled()
    })

    it('should register undo for status change', () => {
      const { result, deps } = setup([{ id: 'task-1', statusId: 'status-todo' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { statusId: 'status-progress' })
      })

      expect(deps.registerUndo).toHaveBeenCalled()
    })

    it('should register undo for due date change', () => {
      const { result, deps } = setup([{ id: 'task-1', dueDate: null }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { dueDate: new Date('2026-04-01') })
      })

      expect(deps.registerUndo).toHaveBeenCalled()
    })

    it('should register undo for project change', () => {
      const { result, deps } = setup([{ id: 'task-1', projectId: 'proj-1' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { projectId: 'proj-2' })
      })

      expect(deps.registerUndo).toHaveBeenCalled()
    })

    it('should NOT register undo for title change', () => {
      const { result, deps } = setup([{ id: 'task-1', title: 'Old' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { title: 'New' })
      })

      expect(deps.updateTask).toHaveBeenCalledWith('task-1', { title: 'New' })
      expect(deps.registerUndo).not.toHaveBeenCalled()
    })

    it('should NOT register undo for description change', () => {
      const { result, deps } = setup([{ id: 'task-1', description: '' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { description: 'Updated' })
      })

      expect(deps.registerUndo).not.toHaveBeenCalled()
    })

    it('should restore previous field value on undo', () => {
      const { result, deps } = setup([{ id: 'task-1', priority: 'low' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { priority: 'urgent' })
      })

      // #when — undo
      deps.updateTask.mockClear()
      const undoFn = deps.registerUndo.mock.calls[0][1]
      undoFn()

      expect(deps.updateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({ priority: 'low' })
      )
    })

    it('should handle mixed undoable and non-undoable fields', () => {
      const { result, deps } = setup([{ id: 'task-1', title: 'Old', priority: 'none' }])

      act(() => {
        result.current.updateTaskWithUndo('task-1', { title: 'New', priority: 'high' })
      })

      // should update both fields
      expect(deps.updateTask).toHaveBeenCalledWith('task-1', { title: 'New', priority: 'high' })
      // should register undo because priority is undoable
      expect(deps.registerUndo).toHaveBeenCalled()
    })
  })

  // ---------- UNDOABLE_FIELDS constant ----------

  describe('UNDOABLE_FIELDS', () => {
    it('should include discrete fields only', () => {
      expect(UNDOABLE_FIELDS).toContain('priority')
      expect(UNDOABLE_FIELDS).toContain('statusId')
      expect(UNDOABLE_FIELDS).toContain('dueDate')
      expect(UNDOABLE_FIELDS).toContain('dueTime')
      expect(UNDOABLE_FIELDS).toContain('projectId')
      expect(UNDOABLE_FIELDS).toContain('archivedAt')
    })

    it('should not include text fields', () => {
      expect(UNDOABLE_FIELDS).not.toContain('title')
      expect(UNDOABLE_FIELDS).not.toContain('description')
    })
  })
})
