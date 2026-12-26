import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { notesService } from '@/services/notes-service'
import type { ProjectHubData } from '@/pages/project/use-project-hub'
import { useProjectWidgetHandlers } from './use-project-widget-handlers'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/services/notes-service', () => ({ notesService: { update: vi.fn() } }))
vi.mock('@/contexts/tasks', () => ({
  useTasksContext: () => ({
    tasks: [],
    projects: [],
    addTask: vi.fn(),
    updateTask: vi.fn(),
    deleteTask: vi.fn()
  })
}))
vi.mock('@/contexts/tabs', () => ({ useTabActions: () => ({ openTab: vi.fn() }) }))
vi.mock('@/hooks', () => ({
  useUndoTracker: () => ({ registerUndo: vi.fn(), removeUndoEntry: vi.fn() })
}))

const update = vi.mocked(notesService.update)
const toastError = vi.mocked(toast.error)

function renderHandlers(): { refresh: ReturnType<typeof vi.fn>; setIcon: () => void } {
  const refresh = vi.fn()
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the icon handler reads only `refresh` and `project` off the hub
  const hub = { project: null, refresh } as unknown as ProjectHubData
  const { result } = renderHook(() =>
    useProjectWidgetHandlers({ hub, onGoToTab: vi.fn(), onOpenProjectPage: vi.fn() })
  )
  return { refresh, setIcon: () => result.current.onNoteIconChange('n1', '🌱') }
}

beforeEach(() => {
  update.mockReset()
  toastError.mockReset()
})

describe('useProjectWidgetHandlers onNoteIconChange', () => {
  it('toasts a refused write and does not refresh the widget', async () => {
    update.mockResolvedValue({ success: false, note: null, error: 'Vault is read-only' })
    const { refresh, setIcon } = renderHandlers()

    setIcon()

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Vault is read-only'))
    expect(update).toHaveBeenCalledWith({ id: 'n1', emoji: '🌱' })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('toasts the icon fallback when a refusal carries no message', async () => {
    update.mockResolvedValue({ success: false, note: null })
    const { refresh, setIcon } = renderHandlers()

    setIcon()

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to update icon'))
    expect(refresh).not.toHaveBeenCalled()
  })

  it('toasts a rejected update and does not refresh the widget', async () => {
    update.mockRejectedValue(new Error('disk full'))
    const { refresh, setIcon } = renderHandlers()

    setIcon()

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('disk full'))
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refreshes the widget after a saved icon, with no toast', async () => {
    update.mockResolvedValue({ success: true, note: null })
    const { refresh, setIcon } = renderHandlers()

    setIcon()

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(toastError).not.toHaveBeenCalled()
  })
})
