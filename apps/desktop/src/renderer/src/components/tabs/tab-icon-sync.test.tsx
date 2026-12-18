import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import type { FolderConfigUpdatedEvent, NoteUpdatedEvent } from '@memry/rpc/notes'
import type { CanvasUpdatedEvent } from '@memry/contracts/canvas-api'

const mocks = vi.hoisted(() => ({
  updateTabIconByEntityId: vi.fn(),
  getFolderConfig: vi.fn(),
  noteHandlers: [] as Array<(event: NoteUpdatedEvent) => void>,
  canvasHandlers: [] as Array<(event: CanvasUpdatedEvent) => void>,
  folderHandlers: [] as Array<(event: FolderConfigUpdatedEvent) => void>
}))

vi.mock('@/contexts/tabs', () => ({
  useTabActions: () => ({
    updateTabIconByEntityId: mocks.updateTabIconByEntityId
  })
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getFolderConfig: mocks.getFolderConfig
  },
  onNoteUpdated: (cb: (event: NoteUpdatedEvent) => void) => {
    mocks.noteHandlers.push(cb)
    return () => {
      const idx = mocks.noteHandlers.indexOf(cb)
      if (idx >= 0) mocks.noteHandlers.splice(idx, 1)
    }
  },
  onFolderConfigUpdated: (cb: (event: FolderConfigUpdatedEvent) => void) => {
    mocks.folderHandlers.push(cb)
    return () => {
      const idx = mocks.folderHandlers.indexOf(cb)
      if (idx >= 0) mocks.folderHandlers.splice(idx, 1)
    }
  }
}))

vi.mock('@/services/canvas-service', () => ({
  onCanvasUpdated: (cb: (event: CanvasUpdatedEvent) => void) => {
    mocks.canvasHandlers.push(cb)
    return () => {
      const idx = mocks.canvasHandlers.indexOf(cb)
      if (idx >= 0) mocks.canvasHandlers.splice(idx, 1)
    }
  }
}))

import { TabIconSync } from './tab-icon-sync'

describe('TabIconSync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.noteHandlers.length = 0
    mocks.canvasHandlers.length = 0
    mocks.folderHandlers.length = 0
    mocks.getFolderConfig.mockResolvedValue({ icon: '📁', iconColor: 'amber' })
  })

  it('updates folder tabs directly from event payload without reading .folder.md when icon/iconColor are carried', () => {
    render(<TabIconSync />)

    mocks.folderHandlers[0]({ path: 'work', icon: '🚀', iconColor: 'teal' })

    expect(mocks.getFolderConfig).not.toHaveBeenCalled()
    expect(mocks.updateTabIconByEntityId).toHaveBeenCalledWith('work', 'folder', {
      emoji: '🚀',
      iconColor: 'teal'
    })
  })

  it('falls back to getFolderConfig when folder config event omits icon and iconColor', async () => {
    render(<TabIconSync />)

    mocks.folderHandlers[0]({ path: 'work' })

    expect(mocks.getFolderConfig).toHaveBeenCalledWith('work')
    await waitFor(() => {
      expect(mocks.updateTabIconByEntityId).toHaveBeenCalledWith('work', 'folder', {
        emoji: '📁',
        iconColor: 'amber'
      })
    })
  })

  it('scopes note and canvas updates to their respective tab types', () => {
    render(<TabIconSync />)

    mocks.noteHandlers[0]({
      id: 'note-1',
      changes: { emoji: '🔥', iconColor: 'coral' },
      source: 'internal'
    })
    mocks.canvasHandlers[0]({
      canvas: {
        id: 'canvas-1',
        title: 'Board',
        folder: null,
        icon: '🎨',
        iconColor: 'sky',
        ownerNoteId: null,
        createdAt: 1,
        updatedAt: 2
      }
    })

    expect(mocks.updateTabIconByEntityId).toHaveBeenCalledWith('note-1', 'note', {
      emoji: '🔥',
      iconColor: 'coral'
    })
    expect(mocks.updateTabIconByEntityId).toHaveBeenCalledWith('canvas-1', 'canvas', {
      emoji: '🎨',
      iconColor: 'sky'
    })
  })
})
