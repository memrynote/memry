import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { commands } from '../../../../generated/bindings'
import { DndContext, type DragEndEvent } from '@dnd-kit/core'
import type * as DndCore from '@dnd-kit/core'
import type * as DndSortable from '@dnd-kit/sortable'
import type * as RadixHoverCard from '@radix-ui/react-hover-card'
import { MotionConfig } from 'motion/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SelectedFolderProvider } from '@/contexts/selected-folder-context'
import { TabProvider, useTabActions, useTabs } from '@/contexts/tabs'
import type { Tab, TabGroup, TabSystemState } from '@/contexts/tabs/types'
import { TabBarWithDrag } from './tab-bar-with-drag'
import { TabDragProvider } from './tab-drag-provider'

const stats = vi.hoisted(() => ({
  hoverCardMounted: 0,
  useSortableCalls: 0,
  dragEndHandler: null as ((event: DragEndEvent) => void) | null
}))

vi.mock('@radix-ui/react-hover-card', async (importOriginal) => {
  const actual = await importOriginal<typeof RadixHoverCard>()
  const React = await import('react')
  const TrackedRoot: typeof actual.Root = (props) => {
    React.useEffect(() => {
      stats.hoverCardMounted += 1
      return () => {
        stats.hoverCardMounted -= 1
      }
    }, [])
    return React.createElement(actual.Root, props)
  }
  return { ...actual, Root: TrackedRoot, HoverCard: TrackedRoot }
})

vi.mock('@dnd-kit/sortable', async (importOriginal) => {
  const actual = await importOriginal<typeof DndSortable>()
  return {
    ...actual,
    useSortable: (...args: Parameters<typeof actual.useSortable>) => {
      stats.useSortableCalls += 1
      return actual.useSortable(...args)
    }
  }
})

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof DndCore>()
  return {
    ...actual,
    useDndMonitor: (callbacks: Parameters<typeof actual.useDndMonitor>[0]) => {
      stats.dragEndHandler = callbacks.onDragEnd ?? null
      actual.useDndMonitor(callbacks)
    }
  }
})

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => ({
    isOpen: false,
    isResizing: false,
    toggle: vi.fn(),
    getWidth: () => 320,
    subscribeWidth: () => () => {}
  })
}))

vi.mock('@/hooks/use-create-new-note', () => ({
  useCreateNewNote: () => vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

const makeTab = (index: number, isPinned: boolean): Tab => ({
  id: `tab-${index}`,
  type: 'note',
  title: `Note ${index}`,
  icon: 'file-text',
  path: `/notes/note-${index}.md`,
  entityId: `note-${index}`,
  isPinned,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: 1000 + index,
  lastAccessedAt: 1000 + index
})

const makeState = (total: number, pinnedCount: number): TabSystemState => {
  const tabs = Array.from({ length: total }, (_, i) => makeTab(i, i < pinnedCount))
  const group: TabGroup = {
    id: 'group-1',
    tabs,
    activeTabId: tabs[pinnedCount].id,
    isActive: true,
    back: [],
    forward: []
  }
  return {
    tabGroups: { 'group-1': group },
    layout: { type: 'leaf', tabGroupId: 'group-1' },
    activeGroupId: 'group-1',
    settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' },
    recentlyClosed: []
  }
}

describe('TabBarWithDrag memoization, overlays, and DnD reorder', () => {
  beforeEach(() => {
    stats.hoverCardMounted = 0
    stats.useSortableCalls = 0
    stats.dragEndHandler = null
  })

  it('reconciles only the 2 changed tabs per active-tab switch and mounts 0 idle HoverCards', () => {
    let actionsRef: ReturnType<typeof useTabActions> | null = null
    const Controller = ({
      onActions
    }: {
      onActions: (actions: ReturnType<typeof useTabActions>) => void
    }): null => {
      onActions(useTabActions())
      return null
    }

    const { container } = render(
      <MotionConfig reducedMotion="always">
        <TooltipProvider>
          <SelectedFolderProvider>
            <TabProvider initialState={makeState(20, 3)}>
              <Controller
                onActions={(actions) => {
                  actionsRef = actions
                }}
              />
              <DndContext>
                <TabBarWithDrag groupId="group-1" />
              </DndContext>
            </TabProvider>
          </SelectedFolderProvider>
        </TooltipProvider>
      </MotionConfig>
    )

    // 17 idle previewable tabs mount 0 Radix HoverCard roots
    expect(stats.hoverCardMounted).toBe(0)
    expect(
      container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab-id')
    ).toBe('tab-3')

    // Reset after initial mount, then perform 5 active-tab switches across regular tabs
    stats.useSortableCalls = 0
    for (const nextId of ['tab-4', 'tab-10', 'tab-19', 'tab-5', 'tab-12']) {
      act(() => {
        actionsRef!.setActiveTab(nextId, 'group-1')
      })
      expect(
        container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab-id')
      ).toBe(nextId)
    }

    // Exactly 2 SortableTab renders per switch (previous active + newly active)
    expect(stats.useSortableCalls).toBe(10)
    expect(stats.hoverCardMounted).toBe(0)

    // Switching to a pinned tab updates aria-selected cleanly
    act(() => {
      actionsRef!.setActiveTab('tab-1', 'group-1')
    })
    expect(
      container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab-id')
    ).toBe('tab-1')

    // Visual tab updates still propagate immediately
    act(() => {
      actionsRef!.updateTabTitle('tab-7', 'Renamed Note 7', 'group-1')
    })
    expect(screen.getByText('Renamed Note 7')).toBeInTheDocument()
  })

  it('reorders regular tabs via TabDragProvider DnD end event', () => {
    const { container } = render(
      <MotionConfig reducedMotion="always">
        <TooltipProvider>
          <SelectedFolderProvider>
            <TabProvider initialState={makeState(5, 1)}>
              <DndContext>
                <TabDragProvider>
                  <TabBarWithDrag groupId="group-1" />
                </TabDragProvider>
              </DndContext>
            </TabProvider>
          </SelectedFolderProvider>
        </TooltipProvider>
      </MotionConfig>
    )

    const getRegularOrder = (): string[] =>
      Array.from(container.querySelectorAll('[data-testid="tab-strip"] [role="tab"]')).map(
        (el) => el.getAttribute('data-tab-id') ?? ''
      )

    expect(getRegularOrder()).toEqual(['tab-1', 'tab-2', 'tab-3', 'tab-4'])
    expect(stats.dragEndHandler).not.toBeNull()

    // Drag tab-1 over tab-3 inside group-1
    act(() => {
      stats.dragEndHandler!({
        active: {
          id: 'tab-1',
          data: { current: { type: 'tab', groupId: 'group-1' } }
        },
        over: {
          id: 'tab-3',
          data: { current: { type: 'tab', groupId: 'group-1' } }
        }
      } as unknown as DragEndEvent)
    })

    expect(getRegularOrder()).toEqual(['tab-2', 'tab-3', 'tab-1', 'tab-4'])
  })

  it('duplicates a memoized tab with fresh viewState and scrollPanes saved via saveTabState', async () => {
    let actionsRef: ReturnType<typeof useTabActions> | null = null
    let latestState: TabSystemState | null = null

    const Controller = ({
      onUpdate
    }: {
      onUpdate: (actions: ReturnType<typeof useTabActions>, state: TabSystemState) => void
    }): null => {
      const actions = useTabActions()
      const { state } = useTabs()
      onUpdate(actions, state)
      return null
    }

    vi.mocked(commands.shellShowContextMenu).mockResolvedValueOnce('duplicate')

    const { container } = render(
      <MotionConfig reducedMotion="always">
        <TooltipProvider>
          <SelectedFolderProvider>
            <TabProvider initialState={makeState(3, 0)}>
              <Controller
                onUpdate={(actions, state) => {
                  actionsRef = actions
                  latestState = state
                }}
              />
              <DndContext>
                <TabBarWithDrag groupId="group-1" />
              </DndContext>
            </TabProvider>
          </SelectedFolderProvider>
        </TooltipProvider>
      </MotionConfig>
    )

    // Save non-visual state (viewState + scrollPanes) — memoized TabBar skips re-rendering tab-1
    act(() => {
      actionsRef!.saveTabState(
        'tab-1',
        {
          viewState: { filter: 'priority-high', sort: 'updated' },
          scrollPanes: { main: { offset: 420, entityId: 'note-1' } }
        },
        'group-1'
      )
    })

    const tabEl = container.querySelector('[role="tab"][data-tab-id="tab-1"]') as HTMLElement
    expect(tabEl).not.toBeNull()
    fireEvent.contextMenu(tabEl)

    await waitFor(() => {
      expect(latestState?.tabGroups['group-1'].tabs).toHaveLength(4)
    })

    const duplicated = latestState!.tabGroups['group-1'].tabs.at(-1)
    expect(duplicated?.entityId).toBe('note-1')
    expect(duplicated?.viewState).toEqual({ filter: 'priority-high', sort: 'updated' })
    expect(duplicated?.scrollPanes).toEqual({ main: { offset: 420, entityId: 'note-1' } })
  })
})
