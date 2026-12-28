import { commands } from '../../../../generated/bindings'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { TabProvider, useTabs } from '@/contexts/tabs'
import type { SplitLayout, Tab, TabGroup, TabSystemState } from '@/contexts/tabs/types'
import { TabContextMenu } from './tab-context-menu'

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  logError: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError }
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => {
      if (key.endsWith('splitDown')) return 'Split Down'
      if (key.endsWith('splitRight')) return 'Split Right'
      return key
    }
  })
}))

const makeTab = (overrides: Partial<Tab> = {}): Tab => ({
  id: `tab-${Math.random().toString(36).slice(2, 8)}`,
  type: 'note',
  title: 'Test Note',
  icon: 'file-text',
  path: '/note/test',
  entityId: `entity-${Math.random().toString(36).slice(2, 8)}`,
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: Date.now(),
  lastAccessedAt: Date.now(),
  ...overrides
})

const makeGroup = (tabs: Tab[]): TabGroup => ({
  id: `group-${Math.random().toString(36).slice(2, 8)}`,
  tabs,
  activeTabId: tabs[0]?.id ?? null,
  isActive: true,
  back: [],
  forward: []
})

const makeState = (groups: TabGroup[], layout?: SplitLayout): TabSystemState => {
  const tabGroups: Record<string, TabGroup> = {}
  groups.forEach((group) => {
    tabGroups[group.id] = group
  })
  return {
    tabGroups,
    layout: layout ?? { type: 'leaf', tabGroupId: groups[0].id },
    activeGroupId: groups[0].id,
    settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' }
  }
}

const Capture = ({ onState }: { onState: (state: TabSystemState) => void }): null => {
  const { state } = useTabs()
  onState(state)
  return null
}

describe('TabContextMenu', () => {
  it('creates a vertical split for Split Down', async () => {
    const firstTab = makeTab({ title: 'First' })
    const secondTab = makeTab({ title: 'Second' })
    const group = makeGroup([firstTab, secondTab])
    const initialState = makeState([group])
    let latestState = initialState

    vi.mocked(commands.shellShowContextMenu).mockResolvedValue('split-down')

    render(
      <TabProvider initialState={initialState}>
        <Capture onState={(state) => (latestState = state)} />
        <TabContextMenu tab={secondTab} groupId={group.id}>
          <button type="button">Second</button>
        </TabContextMenu>
      </TabProvider>
    )

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Second' }))

    await waitFor(() => {
      expect(latestState.layout.type).toBe('split')
      if (latestState.layout.type !== 'split') throw new Error('expected a split layout')
      expect(latestState.layout.direction).toBe('vertical')
    })
  })

  it.each([
    ['pin', 'pins the right-clicked tab, not the active one', true],
    ['duplicate', 'duplicates the right-clicked tab with its view state', false]
  ])('%s: %s', async (choice, _name, isPin) => {
    const activeTab = makeTab({ title: 'Active' })
    const clickedTab = makeTab({ title: 'Clicked', viewState: { filter: 'done' } })
    const group = makeGroup([activeTab, clickedTab])
    const initialState = makeState([group])
    let latestState = initialState

    vi.mocked(commands.shellShowContextMenu).mockResolvedValue(choice)

    render(
      <TabProvider initialState={initialState}>
        <Capture onState={(state) => (latestState = state)} />
        <TabContextMenu tab={clickedTab} groupId={group.id}>
          <button type="button">Clicked</button>
        </TabContextMenu>
      </TabProvider>
    )

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Clicked' }))

    await waitFor(() => {
      const tabs = latestState.tabGroups[group.id].tabs
      if (isPin) {
        /* oxlint-disable vitest/no-conditional-expect -- platform-specific behavior: the contract differs per OS, so only the running OS's branch can be asserted */
        expect(tabs.find((tab) => tab.id === clickedTab.id)?.isPinned).toBe(true)
        expect(tabs.find((tab) => tab.id === activeTab.id)?.isPinned).toBe(false)
      } else {
        expect(tabs).toHaveLength(3)
        expect(tabs.filter((tab) => tab.entityId === clickedTab.entityId)).toHaveLength(2)
        expect(tabs.at(-1)?.viewState).toEqual({ filter: 'done' })
        /* oxlint-enable vitest/no-conditional-expect */
      }
    })
  })

  describe('copy-path', () => {
    const renderCopyPath = (writeText: ReturnType<typeof vi.fn>): Tab => {
      const tab = makeTab({ title: 'Copied', path: '/note/copied' })
      const group = makeGroup([tab])
      mocks.toastSuccess.mockClear()
      mocks.toastError.mockClear()
      mocks.logError.mockClear()
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      vi.mocked(commands.shellShowContextMenu).mockResolvedValue('copy-path')

      render(
        <TabProvider initialState={makeState([group])}>
          <TabContextMenu tab={tab} groupId={group.id}>
            <button type="button">Copied</button>
          </TabContextMenu>
        </TabProvider>
      )
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Copied' }))
      return tab
    }

    it('shows an error toast and logs the tab id when the clipboard write rejects', async () => {
      const failure = new DOMException('Document is not focused.', 'NotAllowedError')
      const tab = renderCopyPath(vi.fn().mockRejectedValue(failure))

      await waitFor(() => {
        expect(mocks.toastError).toHaveBeenCalledWith('page.toast.copyPathFailed')
      })
      expect(mocks.logError).toHaveBeenCalledWith(
        'Failed to copy tab path',
        { tabId: tab.id },
        failure
      )
      expect(mocks.toastSuccess).not.toHaveBeenCalled()
    })

    it('copies the tab path and confirms with a success toast', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      renderCopyPath(writeText)

      await waitFor(() => {
        expect(mocks.toastSuccess).toHaveBeenCalledWith('page.toast.pathCopied')
      })
      expect(writeText).toHaveBeenCalledWith('/note/copied')
      expect(mocks.toastError).not.toHaveBeenCalled()
    })
  })

  describe('lazy menu item disabled state (hasOtherTabs / hasTabsToRight)', () => {
    const readMenuDisabledState = async (
      tabs: Tab[],
      targetIndex: number
    ): Promise<{ closeOthersDisabled: boolean; closeRightDisabled: boolean }> => {
      const group = makeGroup(tabs)
      vi.mocked(commands.shellShowContextMenu).mockClear()
      vi.mocked(commands.shellShowContextMenu).mockResolvedValueOnce(null)

      const { unmount } = render(
        <TabProvider initialState={makeState([group])}>
          <TabContextMenu tab={tabs[targetIndex]} groupId={group.id}>
            <button type="button">target-tab</button>
          </TabContextMenu>
        </TabProvider>
      )

      fireEvent.contextMenu(screen.getByRole('button', { name: 'target-tab' }))

      await waitFor(() => {
        expect(commands.shellShowContextMenu).toHaveBeenCalledTimes(1)
      })

      const items = vi.mocked(commands.shellShowContextMenu).mock.calls[0][0]
      const closeOthers = items.find((item) => item.id === 'close-others')
      const closeRight = items.find((item) => item.id === 'close-right')
      unmount()
      return {
        closeOthersDisabled: Boolean(closeOthers?.disabled),
        closeRightDisabled: Boolean(closeRight?.disabled)
      }
    }

    it('computes disabled flags accurately for only, first, middle, last, and pinned tabs', async () => {
      const onlyTab = [makeTab({ title: 'Only' })]
      expect(await readMenuDisabledState(onlyTab, 0)).toEqual({
        closeOthersDisabled: true,
        closeRightDisabled: true
      })

      const threeTabs = [
        makeTab({ title: 'First' }),
        makeTab({ title: 'Middle' }),
        makeTab({ title: 'Last' })
      ]
      expect(await readMenuDisabledState(threeTabs, 0)).toEqual({
        closeOthersDisabled: false,
        closeRightDisabled: false
      })
      expect(await readMenuDisabledState(threeTabs, 1)).toEqual({
        closeOthersDisabled: false,
        closeRightDisabled: false
      })
      expect(await readMenuDisabledState(threeTabs, 2)).toEqual({
        closeOthersDisabled: false,
        closeRightDisabled: true
      })

      const pinnedAndRegular = [
        makeTab({ title: 'Pinned', isPinned: true }),
        makeTab({ title: 'Regular' })
      ]
      expect(await readMenuDisabledState(pinnedAndRegular, 0)).toEqual({
        closeOthersDisabled: false,
        closeRightDisabled: false
      })

      const onlyPinned = [makeTab({ title: 'OnlyPinned', isPinned: true })]
      expect(await readMenuDisabledState(onlyPinned, 0)).toEqual({
        closeOthersDisabled: true,
        closeRightDisabled: true
      })
    })
  })

  it('opens the context menu via Shift+F10, ContextMenu key, and macOS Ctrl+Click', async () => {
    const tab = makeTab({ title: 'Keyboard Tab' })
    const group = makeGroup([tab, makeTab({ title: 'Other' })])

    vi.mocked(commands.shellShowContextMenu).mockClear()
    vi.mocked(commands.shellShowContextMenu).mockResolvedValue(null)

    render(
      <TabProvider initialState={makeState([group])}>
        <TabContextMenu tab={tab} groupId={group.id}>
          <button type="button">Keyboard Tab</button>
        </TabContextMenu>
      </TabProvider>
    )

    const trigger = screen.getByRole('button', { name: 'Keyboard Tab' })

    fireEvent.keyDown(trigger, { key: 'F10', shiftKey: true })
    await waitFor(() => expect(commands.shellShowContextMenu).toHaveBeenCalledTimes(1))

    fireEvent.keyDown(trigger, { key: 'ContextMenu' })
    await waitFor(() => expect(commands.shellShowContextMenu).toHaveBeenCalledTimes(2))

    fireEvent.contextMenu(trigger, { button: 0, ctrlKey: true })
    await waitFor(() => expect(commands.shellShowContextMenu).toHaveBeenCalledTimes(3))
  })

  it('ignores menu selection when the target tab was closed while the menu was open', async () => {
    const firstTab = makeTab({ title: 'First' })
    const secondTab = makeTab({ title: 'Second' })
    const group = makeGroup([firstTab, secondTab])
    const initialState = makeState([group])
    let latestState = initialState
    let closeTabFn: ((tabId: string, groupId?: string) => void) | null = null

    const Controller = ({
      onUpdate
    }: {
      onUpdate: (state: TabSystemState, closeTab: (tabId: string, groupId?: string) => void) => void
    }): null => {
      const { state, closeTab } = useTabs()
      onUpdate(state, closeTab)
      return null
    }

    let resolveMenu!: (choice: string | null) => void
    vi.mocked(commands.shellShowContextMenu).mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolveMenu = resolve
        })
    )

    render(
      <TabProvider initialState={initialState}>
        <Controller
          onUpdate={(state, closeTab) => {
            latestState = state
            closeTabFn = closeTab
          }}
        />
        <TabContextMenu tab={secondTab} groupId={group.id}>
          <button type="button">Second</button>
        </TabContextMenu>
      </TabProvider>
    )

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Second' }))

    // Close the target tab while the native menu is still open
    closeTabFn!(secondTab.id, group.id)
    await waitFor(() => {
      expect(latestState.tabGroups[group.id].tabs.map((t) => t.id)).toEqual([firstTab.id])
    })

    // User clicks "Duplicate" on the stale menu — must not resurrect the closed tab
    resolveMenu('duplicate')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(latestState.tabGroups[group.id].tabs.map((t) => t.id)).toEqual([firstTab.id])
  })

  it('does not invert pin intent when pin state flips while the context menu is open', async () => {
    const tab = makeTab({ title: 'Pin Race', isPinned: false })
    const group = makeGroup([tab])
    const initialState = makeState([group])
    let latestState = initialState
    let pinTabFn: ((tabId: string, groupId?: string) => void) | null = null

    const Controller = ({
      onUpdate
    }: {
      onUpdate: (state: TabSystemState, pinTab: (tabId: string, groupId?: string) => void) => void
    }): null => {
      const { state, pinTab } = useTabs()
      onUpdate(state, pinTab)
      return null
    }

    let resolveMenu!: (choice: string | null) => void
    vi.mocked(commands.shellShowContextMenu).mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolveMenu = resolve
        })
    )

    render(
      <TabProvider initialState={initialState}>
        <Controller
          onUpdate={(state, pinTab) => {
            latestState = state
            pinTabFn = pinTab
          }}
        />
        <TabContextMenu tab={tab} groupId={group.id}>
          <button type="button">Pin Race</button>
        </TabContextMenu>
      </TabProvider>
    )

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Pin Race' }))

    // Another trigger pins the tab while the "Pin" menu item is still open
    pinTabFn!(tab.id, group.id)
    await waitFor(() => {
      expect(latestState.tabGroups[group.id].tabs[0]?.isPinned).toBe(true)
    })

    // User clicks "Pin" on the menu — must stay pinned, not toggle back to unpinned
    resolveMenu('pin')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(latestState.tabGroups[group.id].tabs[0]?.isPinned).toBe(true)
  })
})
