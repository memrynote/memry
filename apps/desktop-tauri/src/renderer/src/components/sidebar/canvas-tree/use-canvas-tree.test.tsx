import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useCanvasTree } from './use-canvas-tree'

type SyncedItems = Array<{ itemId: string; type: string; itemOperation: string }>

const mocks = vi.hoisted(() => ({
  canvasList: vi.fn(),
  folderList: vi.fn(),
  synced: null as {
    types: readonly string[] | 'all'
    callback: (items: SyncedItems) => void
  } | null,
  unsubscribe: vi.fn()
}))

vi.mock('@/services/sync-service', () => ({
  onSyncedRecords: (types: readonly string[] | 'all', callback: (items: SyncedItems) => void) => {
    mocks.synced = { types, callback }
    return mocks.unsubscribe
  }
}))

vi.mock('@/services/canvas-service', () => ({
  canvasService: { list: mocks.canvasList },
  onCanvasCreated: () => mocks.unsubscribe,
  onCanvasUpdated: () => mocks.unsubscribe,
  onCanvasDeleted: () => mocks.unsubscribe
}))

vi.mock('@/services/canvas-folder-service', () => ({
  canvasFolderService: { list: mocks.folderList },
  onCanvasFolderCreated: () => mocks.unsubscribe,
  onCanvasFolderUpdated: () => mocks.unsubscribe,
  onCanvasFolderDeleted: () => mocks.unsubscribe
}))

const folder = (id: string, path: string) => ({
  id,
  path,
  icon: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
})

describe('useCanvasTree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.synced = null
    mocks.canvasList.mockResolvedValue({ canvases: [] })
  })

  it('re-reads the folders once when sync pulls a page of canvas folders', async () => {
    mocks.folderList.mockResolvedValue({ folders: [] })
    const { result, unmount } = renderHook(() => useCanvasTree())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(mocks.folderList).toHaveBeenCalledTimes(1)
    expect(mocks.synced?.types).toEqual(['canvas_folder'])

    mocks.folderList.mockResolvedValue({ folders: [folder('cvf_work', 'Work')] })
    act(() =>
      mocks.synced?.callback([
        { itemId: 'cvf_work', type: 'canvas_folder', itemOperation: 'create' },
        { itemId: 'cvf_old', type: 'canvas_folder', itemOperation: 'delete' }
      ])
    )

    await waitFor(() => expect(result.current.folders.map((f) => f.path)).toEqual(['Work']))
    expect(mocks.folderList).toHaveBeenCalledTimes(2)

    unmount()
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(7)
  })

  it('reports a pulled move of a child before its parent, so the parent does not drag it along', async () => {
    mocks.folderList.mockResolvedValue({
      folders: [folder('cvf_a', 'a'), folder('cvf_c', 'a/c')]
    })
    const onFolderPathChanged = vi.fn()
    const { result } = renderHook(() => useCanvasTree({ onFolderPathChanged }))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    mocks.folderList.mockResolvedValue({
      folders: [folder('cvf_a', 'b'), folder('cvf_c', 'x/c')]
    })
    act(() =>
      mocks.synced?.callback([
        { itemId: 'cvf_a', type: 'canvas_folder', itemOperation: 'update' },
        { itemId: 'cvf_c', type: 'canvas_folder', itemOperation: 'update' }
      ])
    )

    await waitFor(() => expect(onFolderPathChanged).toHaveBeenCalledTimes(2))
    expect(onFolderPathChanged.mock.calls).toEqual([
      ['a/c', 'x/c'],
      ['a', 'b']
    ])
  })
})
