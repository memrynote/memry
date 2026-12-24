import { describe, it, expect, vi, beforeEach } from 'vitest'
import { toast } from 'sonner'
import {
  BOOKMARK_SORT_DRAG_TYPE,
  PROJECT_SORT_DRAG_TYPE,
  commitProjectReorder,
  resolveProjectReorderTarget
} from './sidebar-drag-types'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const projectIds = ['work', 'fitness', 'home'] as const

// No default for activeType: passing `undefined` to a defaulted parameter would
// silently substitute the project type and make the "untyped drag" case pass
// for the wrong reason.
const resolveTyped = (over: string, active = 'home') =>
  resolveProjectReorderTarget({
    activeType: PROJECT_SORT_DRAG_TYPE,
    activeId: active,
    overId: over,
    projectIds
  })

const resolveWithType = (activeType: unknown, over: string) =>
  resolveProjectReorderTarget({ activeType, activeId: 'home', overId: over, projectIds })

describe('project reorder target', () => {
  it('resolves a drop on another project row', () => {
    expect(resolveTyped('work')).toEqual({ from: 2, to: 0 })
  })

  // The regression this exists for: a project row registers a sortable (`work`)
  // AND a task drop target (`project-work`). When the droppable won the
  // collision the reorder found no match, and the drop fell through to the
  // task-move path — which announced "0 tasks moved to Fitness".
  it('resolves a drop that landed on the row task drop target', () => {
    expect(resolveTyped('project-work')).toEqual({ from: 2, to: 0 })
    expect(resolveTyped('project-fitness')).toEqual({ from: 2, to: 1 })
  })

  it('ignores a drag that is not a project reorder', () => {
    expect(resolveWithType('task', 'work')).toBeNull()
    expect(resolveWithType(undefined, 'work')).toBeNull()
    expect(resolveWithType(BOOKMARK_SORT_DRAG_TYPE, 'work')).toBeNull()
  })

  it('ignores a drop on itself, by either id form', () => {
    expect(resolveTyped('home')).toBeNull()
    expect(resolveTyped('project-home')).toBeNull()
  })

  it('ignores a drop on something that is not a project', () => {
    expect(resolveTyped('trash')).toBeNull()
    expect(resolveTyped('project-deleted')).toBeNull()
  })
})

describe('commit project reorder', () => {
  type Row = { id: string }
  let shown: Row[]
  const setProjects = (updater: Row[] | ((current: Row[]) => Row[])): void => {
    shown = typeof updater === 'function' ? updater(shown) : updater
  }
  const ids = (): string[] => shown.map((project) => project.id)
  const commit = (persist: () => Promise<{ success: boolean; error?: string }>) => {
    const persistSpy = vi.fn(persist)
    const done = commitProjectReorder({
      projects: shown,
      target: { from: 2, to: 0 },
      setProjects,
      persist: persistSpy
    })
    return { done, persistSpy }
  }

  beforeEach(() => {
    shown = projectIds.map((id) => ({ id }))
    vi.mocked(toast.error).mockClear()
  })

  it('shows the new order and persists it once', async () => {
    const { done, persistSpy } = commit(async () => ({ success: true }))
    expect(ids()).toEqual(['home', 'work', 'fitness'])
    await done
    expect(persistSpy).toHaveBeenCalledTimes(1)
    expect(persistSpy).toHaveBeenCalledWith(['home', 'work', 'fitness'], [0, 1, 2])
    expect(ids()).toEqual(['home', 'work', 'fitness'])
    expect(toast.error).not.toHaveBeenCalled()
  })

  // The bug: a refused write resolved `{ success: false }`, nobody read it, and
  // the sidebar kept an order the database never stored until the next reload.
  it('restores the previous order and toasts when the write is refused', async () => {
    const { done } = commit(async () => ({ success: false, error: 'Project not found' }))
    await done
    expect(ids()).toEqual(['work', 'fitness', 'home'])
    expect(toast.error).toHaveBeenCalledWith('Project not found')
  })

  it('restores the previous order and toasts when the write throws', async () => {
    const { done } = commit(async () => {
      throw new Error('database is locked')
    })
    await done
    expect(ids()).toEqual(['work', 'fitness', 'home'])
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('keeps a project created while the refused write was in flight', async () => {
    let refuse: (ack: { success: boolean }) => void = () => {}
    const { done } = commit(() => new Promise((resolve) => (refuse = resolve)))
    shown = [...shown, { id: 'new' }]
    refuse({ success: false })
    await done
    expect(ids()).toEqual(['work', 'fitness', 'home', 'new'])
  })
})
