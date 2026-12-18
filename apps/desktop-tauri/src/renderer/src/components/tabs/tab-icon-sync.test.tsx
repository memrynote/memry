import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { TabProvider, useTabs } from '@/contexts/tabs/context'
import type { Tab, TabGroup, TabSystemState } from '@/contexts/tabs/types'
import { TabIconSync } from './tab-icon-sync'

interface NoteUpdatedPayload {
  id?: string
  changes?: { emoji?: string | null; iconColor?: string | null }
}

interface CanvasUpdatedPayload {
  canvas?: { id?: string; icon?: string | null; iconColor?: string | null }
}

interface FolderConfigUpdatedPayload {
  path?: string
}

const mocks = vi.hoisted(() => ({
  onNoteUpdated: vi.fn(),
  onCanvasUpdated: vi.fn(),
  onFolderConfigUpdated: vi.fn(),
  getFolderConfig: vi.fn()
}))

vi.mock('@/services/notes-service', () => ({
  notesService: { getFolderConfig: mocks.getFolderConfig },
  onNoteUpdated: mocks.onNoteUpdated,
  onFolderConfigUpdated: mocks.onFolderConfigUpdated
}))

vi.mock('@/services/canvas-service', () => ({
  onCanvasUpdated: mocks.onCanvasUpdated
}))

let emitNoteUpdated: ((event: NoteUpdatedPayload) => void) | null = null
let emitCanvasUpdated: ((event: CanvasUpdatedPayload) => void) | null = null
let emitFolderConfigUpdated: ((event: FolderConfigUpdatedPayload) => void) | null = null
const unsubNote = vi.fn()
const unsubCanvas = vi.fn()
const unsubFolder = vi.fn()

const makeTab = (overrides: Partial<Tab> & Pick<Tab, 'id' | 'type' | 'entityId'>): Tab => ({
  title: overrides.title ?? overrides.id,
  icon: overrides.icon ?? 'file-text',
  path: overrides.path ?? `/${overrides.type}/${overrides.entityId}`,
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: 1,
  lastAccessedAt: 1,
  ...overrides
})

const makeGroup = (id: string, tabs: Tab[]): TabGroup => ({
  id,
  tabs,
  activeTabId: tabs[0]?.id ?? null,
  isActive: true,
  back: [],
  forward: []
})

const makeState = (groups: TabGroup[]): TabSystemState => ({
  tabGroups: Object.fromEntries(groups.map((group) => [group.id, group])),
  layout: { type: 'leaf', tabGroupId: groups[0].id },
  activeGroupId: groups[0].id,
  settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' },
  recentlyClosed: []
})

function mount(initialState: TabSystemState) {
  let latest: ReturnType<typeof useTabs> | null = null

  const Probe = (): null => {
    // oxlint-disable-next-line react/globals -- test probe captures hook state for assertions
    latest = useTabs()
    return null
  }

  const view = render(
    <TabProvider initialState={initialState}>
      <TabIconSync />
      <Probe />
    </TabProvider>
  )

  return {
    ...view,
    tabOf: (groupId: string, tabId: string): Tab | undefined =>
      latest?.state.tabGroups[groupId]?.tabs.find((tab) => tab.id === tabId)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  emitNoteUpdated = null
  emitCanvasUpdated = null
  emitFolderConfigUpdated = null
  window.api.onSettingsChanged = vi.fn(() => vi.fn())
  mocks.onNoteUpdated.mockImplementation((cb: (event: NoteUpdatedPayload) => void) => {
    emitNoteUpdated = cb
    return unsubNote
  })
  mocks.onCanvasUpdated.mockImplementation((cb: (event: CanvasUpdatedPayload) => void) => {
    emitCanvasUpdated = cb
    return unsubCanvas
  })
  mocks.onFolderConfigUpdated.mockImplementation(
    (cb: (event: FolderConfigUpdatedPayload) => void) => {
      emitFolderConfigUpdated = cb
      return unsubFolder
    }
  )
})

describe('TabIconSync', () => {
  it('syncs note tab emoji and iconColor and clears iconColor when emoji is removed', () => {
    const view = mount(
      makeState([makeGroup('main', [makeTab({ id: 't-note', type: 'note', entityId: 'n1' })])])
    )

    act(() => emitNoteUpdated?.({ id: 'n1', changes: { emoji: '🚀', iconColor: 'sky' } }))
    expect(view.tabOf('main', 't-note')).toMatchObject({ emoji: '🚀', iconColor: 'sky' })

    act(() => emitNoteUpdated?.({ id: 'n1', changes: { emoji: null } }))
    expect(view.tabOf('main', 't-note')).toMatchObject({ emoji: null, iconColor: null })
  })

  it('syncs canvas tab icon and iconColor on canvas:updated', () => {
    const view = mount(
      makeState([makeGroup('main', [makeTab({ id: 't-canvas', type: 'canvas', entityId: 'c1' })])])
    )

    act(() => emitCanvasUpdated?.({ canvas: { id: 'c1', icon: '🎨', iconColor: 'lavender' } }))
    expect(view.tabOf('main', 't-canvas')).toMatchObject({ emoji: '🎨', iconColor: 'lavender' })
  })

  it('updates only the folder tab and never collides with a tag tab sharing the same entityId', async () => {
    mocks.getFolderConfig.mockResolvedValueOnce({ icon: '📚', iconColor: 'sage' })

    const view = mount(
      makeState([
        makeGroup('main', [
          makeTab({ id: 't-folder', type: 'folder', entityId: 'work', icon: 'folder' }),
          makeTab({ id: 't-tag', type: 'tag', entityId: 'work', icon: 'hash', emoji: '🏷️' })
        ])
      ])
    )

    act(() => emitFolderConfigUpdated?.({ path: 'work' }))

    await waitFor(() => {
      expect(view.tabOf('main', 't-folder')).toMatchObject({ emoji: '📚', iconColor: 'sage' })
    })
    expect(view.tabOf('main', 't-tag')?.emoji).toBe('🏷️')
    expect(view.tabOf('main', 't-tag')?.iconColor).toBeUndefined()
  })

  it('unsubscribes all listeners on unmount', () => {
    const view = mount(
      makeState([makeGroup('main', [makeTab({ id: 't-note', type: 'note', entityId: 'n1' })])])
    )

    view.unmount()

    expect(unsubNote).toHaveBeenCalledTimes(1)
    expect(unsubCanvas).toHaveBeenCalledTimes(1)
    expect(unsubFolder).toHaveBeenCalledTimes(1)
  })
})
