import type React from 'react'
import {
  cloneElement,
  createRef,
  isValidElement,
  useEffect,
  type Dispatch,
  type SetStateAction
} from 'react'
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  VirtualizedNotesTree,
  type VirtualizedTreeActions,
  type MoveOperation
} from './virtualized-notes-tree'
import type { TreeStructure } from '@/lib/virtualized-tree-utils'
import { useSidebarTreeExpanded } from '@/hooks/use-sidebar-tree-expanded'
import { isRevealed } from '@tests/utils/reveal'
import { MEMRY_NOTE_DRAG_MIME } from '@/lib/drag-mime'

// The reveal action's label branches on platform. Pin macOS so these
// assertions read the Finder wording whatever host the suite runs on.
Object.defineProperty(navigator, 'platform', {
  value: 'MacIntel',
  configurable: true,
  // Enumerable so it survives the `{ ...navigator }` spreads some suites
  // use to stub the clipboard.
  enumerable: true
})

const mocks = vi.hoisted(() => ({
  openTab: vi.fn(),
  scrollToIndex: vi.fn(),
  openPagesInNewTab: true,
  contextMenuOpenChange: undefined as ((open: boolean) => void) | undefined,
  // Last options the tree handed the virtualizer, so a test can drive the
  // rangeExtractor the real virtualizer would call.
  virtualizerOptions: null as {
    rangeExtractor?: (range: { startIndex: number; endIndex: number }) => number[]
  } | null
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({
    settings: { openPagesInNewTab: mocks.openPagesInNewTab }
  })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    state: {
      tabGroups: { 'pane-1': { id: 'pane-1', tabs: [], activeTabId: null } },
      layout: { type: 'leaf', tabGroupId: 'pane-1' },
      activeGroupId: 'pane-1'
    }
  }),
  useTabActions: () => ({ openTab: mocks.openTab })
}))

vi.mock('@tanstack/react-virtual', () => ({
  defaultRangeExtractor: ({ startIndex, endIndex }: { startIndex: number; endIndex: number }) =>
    Array.from({ length: endIndex - startIndex + 1 }, (_, offset) => startIndex + offset),
  useVirtualizer: (options: {
    count: number
    rangeExtractor?: (range: { startIndex: number; endIndex: number }) => number[]
  }) => {
    mocks.virtualizerOptions = options
    return {
      getVirtualItems: () =>
        Array.from({ length: options.count }, (_, index) => ({
          index,
          key: index,
          start: index * 28,
          size: 28
        })),
      getTotalSize: () => options.count * 28,
      scrollToIndex: mocks.scrollToIndex
    }
  }
}))

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({
    children,
    onOpenChange
  }: {
    children: React.ReactNode
    onOpenChange?: (open: boolean) => void
  }) => {
    mocks.contextMenuOpenChange = onOpenChange
    return <div>{children}</div>
  },
  ContextMenuTrigger: ({
    children,
    onContextMenu
  }: {
    children: React.ReactNode
    onContextMenu?: (e: React.MouseEvent) => void
  }) => {
    if (isValidElement<{ onContextMenu?: (e: React.MouseEvent) => void }>(children)) {
      const existing = children.props.onContextMenu
      return cloneElement(children, {
        onContextMenu: (e: React.MouseEvent) => {
          onContextMenu?.(e)
          existing?.(e)
          if (!e.defaultPrevented) {
            mocks.contextMenuOpenChange?.(true)
          }
        }
      })
    }
    return <>{children}</>
  },
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="context-menu">{children}</div>
  ),
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />
}))

vi.mock('@/components/folder-icon-button', () => ({
  FolderIconButton: ({
    icon,
    onToggleExpand,
    onIconChange
  }: {
    icon: string | null
    onToggleExpand: () => void
    onIconChange: (icon: string | null) => void
  }) => (
    <button
      type="button"
      aria-label="folder icon"
      onClick={(event) => {
        event.stopPropagation()
        onToggleExpand()
        onIconChange(icon ? null : 'folder')
      }}
    >
      {icon ?? 'folder'}
    </button>
  )
}))

vi.mock('@/components/icon-picker-button', () => ({
  IconPickerButton: ({
    children,
    hasIcon,
    onIconChange,
    onPickerOpenChange,
    ariaLabel,
    leading
  }: {
    children: React.ReactNode
    hasIcon: boolean
    onIconChange: (icon: string | null) => void
    onPickerOpenChange?: (open: boolean) => void
    ariaLabel: string
    leading?: React.ReactNode
  }) => (
    <>
      {leading}
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={(event) => {
          event.stopPropagation()
          onIconChange(hasIcon ? null : 'icon:Star')
        }}
      >
        {children}
      </button>
      <button
        type="button"
        aria-label={`open ${ariaLabel}`}
        onClick={(event) => {
          event.stopPropagation()
          onPickerOpenChange?.(true)
        }}
      />
    </>
  )
}))

const note = (id: string, path: string, overrides: Record<string, unknown> = {}) =>
  ({
    id,
    title:
      path
        .split('/')
        .pop()
        ?.replace(/\.[^.]+$/, '') ?? id,
    path,
    fileType: 'markdown',
    emoji: null,
    tags: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    ...overrides
  }) as any

// Vault-relative, matching the folder paths in `tree` below — the same shape
// `buildTreeFromNotes` produces. A fabricated `notes/` prefix here is what let
// a reveal that stripped the first segment look correct in tests while it left
// the folder shut in the app.
const workNote = note('note-work', 'Work/Alpha.md', { emoji: '*' })
const rootNote = note('note-root', 'Root.pdf', { fileType: 'pdf' })

const tree: TreeStructure = {
  folders: [
    {
      name: 'Work',
      path: 'Work',
      icon: null,
      children: [],
      notes: [workNote]
    }
  ],
  rootNotes: [rootNote]
}

const iconTree: TreeStructure = {
  folders: [
    {
      name: 'Work',
      path: 'Work',
      icon: 'briefcase',
      children: [],
      notes: [workNote]
    }
  ],
  rootNotes: [rootNote]
}

const noteMap = new Map([
  [workNote.id, workNote],
  [rootNote.id, rootNote]
])

// A folder with nothing in it yet — the shape a user gets straight out of "New
// folder", and the one that used to refuse every drop.
const emptyFolderTree: TreeStructure = {
  folders: [
    { name: 'Work', path: 'Work', icon: null, children: [], notes: [workNote] },
    { name: 'Archive', path: 'Archive', icon: null, children: [], notes: [] }
  ],
  rootNotes: [rootNote]
}

const ROW_HEIGHT = 28

const stubRowRect = (row: HTMLElement) => {
  Object.defineProperty(row, 'getBoundingClientRect', {
    configurable: true,
    value: () =>
      ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 100,
        bottom: ROW_HEIGHT,
        width: 100,
        height: ROW_HEIGHT,
        toJSON: () => ({})
      }) as DOMRect
  })
}

/**
 * jsdom's `DragEvent` drops mouse coordinates, so `fireEvent.dragOver(row, {
 * clientY })` hands the tree `undefined` — every geometry comparison then fails
 * and whatever the row falls back to wins, which is how a test can "pass" while
 * proving nothing about the drop bands. Set the coordinate on the event itself.
 */
const dragOverAt = (row: HTMLElement, clientY: number, dataTransfer: unknown) => {
  const event = createEvent.dragOver(row, { dataTransfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  fireEvent(row, event)
}

type HarnessProps = Omit<
  React.ComponentProps<typeof VirtualizedNotesTree>,
  'expandedIds' | 'onExpandedIdsChange'
>

// NotesTree owns the expanded set in the app; the harness owns it the same way, under the
// storage key a tree outside a vault workspace uses.
let setExpandedIds: Dispatch<SetStateAction<Set<string>>> = () => {}
function Harness(props: HarnessProps) {
  const [expandedIds, onExpandedIdsChange] = useSidebarTreeExpanded('sidebar-tree-expanded')
  useEffect(() => {
    setExpandedIds = onExpandedIdsChange
  }, [onExpandedIdsChange])
  return (
    <VirtualizedNotesTree
      {...props}
      expandedIds={expandedIds}
      onExpandedIdsChange={onExpandedIdsChange}
    />
  )
}

const renderTree = (overrides: Partial<HarnessProps> = {}) => {
  const props: HarnessProps = {
    tree,
    selectedIds: [],
    onSelectionChange: vi.fn(),
    noteMap,
    onMove: vi.fn(),
    onBulkDelete: vi.fn(),
    selectionActions: {
      onCreateFolderWithSelection: vi.fn(),
      onMoveSelection: vi.fn(),
      onBookmarkSelection: vi.fn(),
      onDeleteSelection: vi.fn()
    },
    onRenameNote: vi.fn(),
    onDeleteNote: vi.fn(),
    onOpenExternal: vi.fn(),
    onRevealInFinder: vi.fn(),
    onRevealFolderInFinder: vi.fn(),
    onCreateNote: vi.fn(),
    onCreateFolder: vi.fn(),
    onRenameFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    onSetFolderTemplate: vi.fn(),
    onClearFolderTemplate: vi.fn(),
    onSetFolderIcon: vi.fn(),
    onSetNoteIcon: vi.fn(),
    folderTemplateNames: new Map([['Work', 'Daily']]),
    ...overrides
  }

  render(<Harness {...props} />)
  return props
}

describe('VirtualizedNotesTree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.openPagesInNewTab = true
    localStorage.clear()
    localStorage.setItem('sidebar-tree-expanded', JSON.stringify(['folder-Work']))
  })

  it('renders expanded folders, selects notes, and opens permanent tabs', async () => {
    const user = userEvent.setup()
    const props = renderTree()

    expect(screen.getByRole('tree')).toBeInTheDocument()
    expect(screen.getByText('Work')).toBeInTheDocument()
    expect(screen.getByText('Alpha')).toBeInTheDocument()

    await user.click(screen.getByText('Alpha'))
    expect(props.onSelectionChange).toHaveBeenLastCalledWith(['note-work'])
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entityId: 'note-work',
        isPreview: false,
        type: 'note'
      })
    )

    fireEvent.doubleClick(screen.getByText('Alpha'))
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entityId: 'note-work',
        isPreview: false,
        type: 'note'
      })
    )

    await user.click(screen.getByText('Root'))
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entityId: 'note-root',
        isPreview: false,
        type: 'file'
      })
    )
  })

  it('offers "New note from this note" on markdown notes only (#2329)', () => {
    const onNewNoteFromNote = vi.fn()
    renderTree({ onNewNoteFromNote })

    // PDF note has no "New note from this note" item
    fireEvent.contextMenu(screen.getByText('Root'))
    expect(screen.queryByRole('button', { name: 'New note from this note' })).toBeNull()

    // Markdown note offers "New note from this note"
    fireEvent.contextMenu(screen.getByText('Alpha'))
    const item = screen.getByRole('button', { name: 'New note from this note' })
    fireEvent.click(item)
    expect(onNewNoteFromNote).toHaveBeenCalledWith(workNote)
  })

  // #1644 — the virtualized tree opens tabs itself, so it must honour the
  // preference the non-virtualized tree gets through useNoteTreeActions.
  it('asks the reducer to reuse the active tab when new-tab opening is off', async () => {
    mocks.openPagesInNewTab = false
    const user = userEvent.setup()
    renderTree()

    await user.click(screen.getByText('Alpha'))
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ entityId: 'note-work', type: 'note' }),
      { reuseActiveTab: true }
    )

    await user.click(screen.getByRole('button', { name: 'Open folder view' }))
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'folder', entityId: 'Work' }),
      { reuseActiveTab: true }
    )
  })

  // Middle-click is an explicit gesture: always a new background tab, even
  // with the preference set to reuse.
  it('middle-click opens rows in a background tab regardless of the preference', () => {
    mocks.openPagesInNewTab = false
    renderTree()

    fireEvent.mouseDown(screen.getByText('Alpha'), { button: 1 })
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ entityId: 'note-work', type: 'note' }),
      { forceNew: true, background: true }
    )

    fireEvent.mouseDown(screen.getByText('Work'), { button: 1 })
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'folder', entityId: 'Work' }),
      { forceNew: true, background: true }
    )
  })

  it('reveals a folder row action on keyboard focus, not only on hover', () => {
    // Same defect as the non-virtual tree: the button is in the tab order but
    // painted at `opacity-0` until hover (WCAG 2.4.7).
    renderTree()

    const openFolderView = screen.getByRole('button', { name: 'Open folder view' })
    const reveal = openFolderView.parentElement
    expect(reveal).not.toBeNull()

    expect(openFolderView.tabIndex).toBeGreaterThanOrEqual(0)
    expect(isRevealed(reveal!)).toBe(false)

    act(() => openFolderView.focus())

    expect(openFolderView).toHaveFocus()
    expect(isRevealed(reveal!)).toBe(true)
  })

  it('offers the selection actions on both the selected folder and the selected note', async () => {
    const user = userEvent.setup()
    const props = renderTree({ selectedIds: ['folder-Work', 'note-root'] })

    // Right-clicking the selected folder opens the bulk selection menu
    fireEvent.contextMenu(screen.getByText('Work'))
    expect(screen.getByText('New folder with selection (2 items)')).toBeInTheDocument()
    expect(screen.getByText('Bookmark 2 items')).toBeInTheDocument()
    expect(screen.getByText('Delete 2 items')).toBeInTheDocument()
    await user.click(screen.getByText('Move 2 items to…'))
    expect(props.selectionActions.onMoveSelection).toHaveBeenCalledTimes(1)

    // Right-clicking the selected note also opens the bulk selection menu
    fireEvent.contextMenu(screen.getByText('Root'))
    expect(screen.getByText('New folder with selection (2 items)')).toBeInTheDocument()
    expect(screen.getByText('Bookmark 2 items')).toBeInTheDocument()
    expect(screen.getByText('Delete 2 items')).toBeInTheDocument()
    expect(screen.getByText('Move 2 items to…')).toBeInTheDocument()

    // Right-clicking an unselected note still shows its single-item menu
    fireEvent.contextMenu(screen.getByText('Alpha'))
    expect(screen.queryByText('Delete 2 items')).toBeNull()
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument()
  })

  it('supports folder actions, owner-driven expansion, and bulk delete keyboard shortcuts', async () => {
    const user = userEvent.setup()
    const props = renderTree({ selectedIds: ['note-work', 'note-root'] })

    await user.click(screen.getByRole('button', { name: /open folder view/i }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'folder',
        entityId: 'Work'
      })
    )

    await user.click(screen.getByRole('button', { name: 'folder icon' }))
    expect(props.onSetFolderIcon).toHaveBeenCalledWith('Work', 'folder')

    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Delete' })
    expect(props.onBulkDelete).toHaveBeenCalledTimes(1)

    act(() => setExpandedIds(new Set()))
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()

    act(() => setExpandedIds(new Set(['folder-Work'])))
    expect(screen.getByText('Alpha')).toBeInTheDocument()
  })

  it('reveals a note by opening its folders and scrolling its row into view', async () => {
    const actionsRef = createRef<VirtualizedTreeActions | null>()
    renderTree({ actionsRef })

    act(() => setExpandedIds(new Set()))
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()

    act(() => actionsRef.current?.revealNote('note-work'))

    // The folder holding it is open, and the virtualizer — not scrollIntoView —
    // does the scrolling, because the row may not have been mounted at all.
    expect(screen.getByText('Alpha')).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })
    expect(mocks.scrollToIndex).toHaveBeenCalledWith(1, { align: 'center' })
  })

  it('does not scroll for a note the tree does not have', async () => {
    const actionsRef = createRef<VirtualizedTreeActions | null>()
    renderTree({ actionsRef })

    act(() => actionsRef.current?.revealNote('note-missing'))

    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })
    expect(mocks.scrollToIndex).not.toHaveBeenCalled()
  })

  it('emits range selections and drag move operations', () => {
    const onMove = vi.fn<(operation: MoveOperation) => void>()
    const props = renderTree({ onMove })

    fireEvent.click(screen.getByText('Alpha'))
    fireEvent.click(screen.getByText('Root'), { shiftKey: true })
    expect(props.onSelectionChange).toHaveBeenLastCalledWith(['note-work', 'note-root'])

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      // A real DataTransfer always exposes `types`; the tree reads it to tell an
      // internal reorder from a file dragged in from the OS.
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn()
    }
    const source = screen.getByText('Alpha').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('Root').closest('[role="treeitem"]') as HTMLElement

    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 100,
      bottom: 30,
      width: 100,
      height: 30,
      toJSON: () => ({})
    })

    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(target, { dataTransfer, clientY: 28 })
    fireEvent.drop(target, { dataTransfer })

    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'note-work',
      targetId: 'note-root',
      position: 'after'
    })
  })

  it('runs folder and note keyboard plus context-menu actions', async () => {
    const user = userEvent.setup()
    const props = renderTree({ tree: iconTree, selectedIds: ['note-work'] })

    const folderRow = screen.getByText('Work').closest('[role="treeitem"]') as HTMLElement
    fireEvent.keyDown(folderRow, { key: ' ' })
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()

    fireEvent.keyDown(folderRow, { key: 'Enter' })
    expect(screen.getByText('Alpha')).toBeInTheDocument()

    const noteRow = screen.getByText('Alpha').closest('[role="treeitem"]') as HTMLElement
    fireEvent.keyDown(noteRow, { key: 'Enter' })
    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entityId: 'note-work',
        isPreview: false
      })
    )

    // Folder context menu actions
    fireEvent.contextMenu(folderRow)

    await user.click(screen.getByRole('button', { name: 'New Note' }))
    expect(props.onCreateNote).toHaveBeenCalledWith('Work')

    await user.click(screen.getByRole('button', { name: 'New Folder' }))
    expect(props.onCreateFolder).toHaveBeenCalledWith('Work')

    await user.click(screen.getByRole('button', { name: /Set Default Template/ }))
    expect(props.onSetFolderTemplate).toHaveBeenCalledWith('Work')

    await user.click(screen.getByRole('button', { name: 'Clear Default Template' }))
    expect(props.onClearFolderTemplate).toHaveBeenCalledWith('Work')

    await user.click(screen.getByRole('button', { name: 'Remove Icon' }))
    expect(props.onSetFolderIcon).toHaveBeenCalledWith('Work', null)

    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(props.onRenameFolder).toHaveBeenCalledWith('Work')

    // The folder row's own "Reveal in Finder" (#2205) reveals the folder itself.
    await user.click(screen.getByRole('button', { name: 'Reveal in Finder' }))
    expect(props.onRevealFolderInFinder).toHaveBeenCalledWith('Work')

    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(props.onDeleteFolder).toHaveBeenCalledWith('Work')

    // Note context menu actions
    fireEvent.contextMenu(noteRow)

    await user.click(screen.getByRole('button', { name: 'Remove Icon' }))
    expect(props.onSetNoteIcon).toHaveBeenCalledWith('note-work', null)

    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(props.onRenameNote).toHaveBeenCalledWith(workNote)

    await user.click(screen.getByRole('button', { name: 'Open in External Editor' }))
    expect(props.onOpenExternal).toHaveBeenCalledWith(workNote)

    await user.click(screen.getByRole('button', { name: 'Reveal in Finder' }))
    expect(props.onRevealInFinder).toHaveBeenCalledWith(workNote)

    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(props.onDeleteNote).toHaveBeenCalledWith(workNote)
  })

  describe('subtree expand and collapse', () => {
    const deepNote = note('note-deep', 'Work/Project/Deep/Leaf.md')
    const projectNote = note('note-project', 'Work/Project/Plan.md')
    const deepTree: TreeStructure = {
      folders: [
        {
          name: 'Work',
          path: 'Work',
          icon: null,
          notes: [workNote],
          children: [
            {
              name: 'Project',
              path: 'Work/Project',
              icon: null,
              notes: [projectNote],
              children: [
                {
                  name: 'Deep',
                  path: 'Work/Project/Deep',
                  icon: null,
                  notes: [deepNote],
                  children: []
                }
              ]
            }
          ]
        },
        { name: 'Other', path: 'Other', icon: null, children: [], notes: [] }
      ],
      rootNotes: [rootNote]
    }
    const folderRow = (name: string) =>
      screen.getByText(name).closest('[role="treeitem"]') as HTMLElement
    const storedExpanded = () =>
      (JSON.parse(localStorage.getItem('sidebar-tree-expanded') ?? '[]') as string[]).toSorted()

    beforeEach(() => {
      localStorage.setItem('sidebar-tree-expanded', JSON.stringify(['folder-Other']))
    })

    it('opens and closes a folder and everything below it from its context menu', async () => {
      const user = userEvent.setup()
      renderTree({ tree: deepTree })

      fireEvent.contextMenu(folderRow('Work'))
      await user.click(screen.getByRole('button', { name: 'Expand All Subfolders' }))
      expect(screen.getByText('Leaf')).toBeInTheDocument()
      expect(storedExpanded()).toEqual([
        'folder-Other',
        'folder-Work',
        'folder-Work/Project',
        'folder-Work/Project/Deep'
      ])

      fireEvent.contextMenu(folderRow('Work'))
      await user.click(screen.getByRole('button', { name: 'Collapse All Subfolders' }))
      expect(screen.queryByText('Project')).not.toBeInTheDocument()
      // Only Work's subtree closed; the unrelated folder kept its state.
      expect(storedExpanded()).toEqual(['folder-Other'])
    })

    it('Alt+click toggles the whole subtree, a plain click only the folder', () => {
      renderTree({ tree: deepTree })

      fireEvent.click(folderRow('Work'), { altKey: true })
      expect(screen.getByText('Leaf')).toBeInTheDocument()

      fireEvent.click(folderRow('Work'), { altKey: true })
      expect(screen.queryByText('Project')).not.toBeInTheDocument()

      // Reopening Work alone finds Project closed too: Alt+click took it along.
      fireEvent.click(folderRow('Work'))
      expect(screen.getByText('Project')).toBeInTheDocument()
      expect(screen.queryByText('Plan')).not.toBeInTheDocument()
      expect(storedExpanded()).toEqual(['folder-Other', 'folder-Work'])
    })
  })

  // Row order is what keyboard navigation walks, so rendering it is the check.
  it("lists a level's notes before its folders when the tree asks for it", () => {
    localStorage.setItem('sidebar-tree-expanded', JSON.stringify(['folder-Work', 'folder-Archive']))
    const rowIds = () =>
      Array.from(document.querySelectorAll('[data-tree-node-id]')).map((row) =>
        row.getAttribute('data-tree-node-id')
      )

    renderTree({ tree: { ...emptyFolderTree, notesFirst: true } })

    expect(rowIds()).toEqual(['note-root', 'folder-Work', 'note-work', 'folder-Archive'])
  })

  // The sidebar's section header sticks over the top of the shared scroll
  // area, so the virtualizer must not count a row under it as "in view".
  it('keeps scrolled-to rows clear of the sticky section header', () => {
    renderTree()
    expect(mocks.virtualizerOptions).toMatchObject({ scrollPaddingStart: 0 })

    const scrollContainerRef = { current: document.createElement('div') }
    renderTree({ scrollContainerRef })
    expect(mocks.virtualizerOptions).toMatchObject({ scrollPaddingStart: 24 })
  })

  it('changes a note icon from its inline icon button', async () => {
    const user = userEvent.setup()
    const props = renderTree({ tree: iconTree, selectedIds: ['note-work'] })

    const noteRow = screen.getByText('Alpha').closest('[role="treeitem"]') as HTMLElement
    // workNote has an emoji, so the icon button reports hasIcon and clears it on click
    await user.click(within(noteRow).getByRole('button', { name: 'Set Icon' }))
    expect(props.onSetNoteIcon).toHaveBeenCalledWith('note-work', null)
  })

  // A row the virtualizer drops takes the open picker popover with it, so the
  // panel vanished mid-pick whenever the sidebar scrolled (#1986).
  it('pins the row whose icon picker is open into the virtual range', async () => {
    const user = userEvent.setup()
    renderTree()

    const rangeOffTheRow = { startIndex: 40, endIndex: 42 }
    expect(mocks.virtualizerOptions?.rangeExtractor?.(rangeOffTheRow)).toEqual([40, 41, 42])

    // Rows are: 0 the "Work" folder, 1 the note inside it, 2 the root note.
    await user.click(screen.getAllByLabelText('open Set Icon')[0])

    expect(mocks.virtualizerOptions?.rangeExtractor?.(rangeOffTheRow)).toEqual([1, 40, 41, 42])
  })

  it('handles storage failures and disabled drag without moving items', () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })
    const onMove = vi.fn<(operation: MoveOperation) => void>()
    const props = renderTree({ isDragDisabled: true, onMove })

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      // A real DataTransfer always exposes `types`; the tree reads it to tell an
      // internal reorder from a file dragged in from the OS.
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn()
    }
    const source = screen.getByText('Work').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('Root').closest('[role="treeitem"]') as HTMLElement

    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(target, { dataTransfer, clientY: 15 })
    fireEvent.drop(target, { dataTransfer })
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Backspace' })

    expect(dataTransfer.setData).not.toHaveBeenCalled()
    expect(onMove).not.toHaveBeenCalled()
    expect(props.onBulkDelete).not.toHaveBeenCalled()

    getItemSpy.mockRestore()
    setItemSpy.mockRestore()
  })

  it('drops a folder inside an empty folder, which has no children to infer it from', () => {
    const onMove = vi.fn<(operation: MoveOperation) => void>()
    renderTree({ tree: emptyFolderTree, onMove })

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn()
    }
    const source = screen.getByText('Work').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('Archive').closest('[role="treeitem"]') as HTMLElement
    stubRowRect(target)

    fireEvent.dragStart(source, { dataTransfer })
    dragOverAt(target, ROW_HEIGHT / 2, dataTransfer)
    fireEvent.drop(target, { dataTransfer })

    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'folder-Work',
      targetId: 'folder-Archive',
      position: 'inside'
    })
  })

  it('moves a folder when drop lands before React commits the last dragover', () => {
    // #given — #2206. A native drag on Windows runs in a nested OS message loop
    // and `drop` is dispatched straight after the last `dragover`, so React may
    // not have committed that hover yet. Reading `dragState` in `drop` then saw
    // `dropTargetId: null` and the move vanished with no error anywhere.
    // Batching both dispatches reproduces exactly that: no render in between.
    const onMove = vi.fn<(operation: MoveOperation) => void>()
    renderTree({ tree: emptyFolderTree, onMove })

    const transfer = {
      effectAllowed: '',
      dropEffect: '',
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn(() => '')
    }
    const source = screen.getByText('Work').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('Archive').closest('[role="treeitem"]') as HTMLElement
    stubRowRect(target)

    fireEvent.dragStart(source, { dataTransfer: transfer })

    // #when — hover and release with no commit between them
    const over = createEvent.dragOver(target, { dataTransfer: transfer })
    Object.defineProperty(over, 'clientY', { value: ROW_HEIGHT / 2 })
    const drop = createEvent.drop(target, { dataTransfer: transfer })
    act(() => {
      target.dispatchEvent(over)
      target.dispatchEvent(drop)
    })

    // #then — the folder lands inside the target, not nowhere
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'folder-Work',
      targetId: 'folder-Archive',
      position: 'inside'
    })
  })

  it('recovers the dragged id from the drag itself when start state is gone', () => {
    // #given — #2206. The id is on the drag the whole time. If `dragstart` state
    // was lost (a re-mount mid-drag, a drag begun in the other tree copy), the
    // drop used to give up silently rather than read what it was handed.
    const onMove = vi.fn<(operation: MoveOperation) => void>()
    renderTree({ tree: emptyFolderTree, onMove })

    const transfer = {
      effectAllowed: '',
      dropEffect: '',
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn((type: string) => (type === 'text/plain' ? 'folder-Work' : ''))
    }
    const target = screen.getByText('Archive').closest('[role="treeitem"]') as HTMLElement
    stubRowRect(target)

    // #when — no dragstart on this instance, so there is no in-memory draggedId
    dragOverAt(target, ROW_HEIGHT / 2, transfer)
    fireEvent.drop(target, { dataTransfer: transfer })

    // #then
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'folder-Work',
      targetId: 'folder-Archive',
      position: 'inside'
    })
  })

  it('keeps the reorder bands at the edges of a folder row and off a note row', () => {
    const onMove = vi.fn<(operation: MoveOperation) => void>()
    renderTree({ tree: emptyFolderTree, onMove })

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn()
    }
    const source = screen.getByText('Work').closest('[role="treeitem"]') as HTMLElement
    const folderTarget = screen.getByText('Archive').closest('[role="treeitem"]') as HTMLElement
    const noteTarget = screen.getByText('Root').closest('[role="treeitem"]') as HTMLElement
    stubRowRect(folderTarget)
    stubRowRect(noteTarget)

    fireEvent.dragStart(source, { dataTransfer })
    dragOverAt(folderTarget, 1, dataTransfer)
    fireEvent.drop(folderTarget, { dataTransfer })
    expect(onMove).toHaveBeenLastCalledWith({
      draggedId: 'folder-Work',
      targetId: 'folder-Archive',
      position: 'before'
    })

    fireEvent.dragStart(source, { dataTransfer })
    dragOverAt(folderTarget, ROW_HEIGHT - 1, dataTransfer)
    fireEvent.drop(folderTarget, { dataTransfer })
    expect(onMove).toHaveBeenLastCalledWith({
      draggedId: 'folder-Work',
      targetId: 'folder-Archive',
      position: 'after'
    })

    // A note takes no children, so its middle is a reorder, never an "inside".
    fireEvent.dragStart(source, { dataTransfer })
    dragOverAt(noteTarget, ROW_HEIGHT / 2, dataTransfer)
    fireEvent.drop(noteTarget, { dataTransfer })
    expect(onMove).toHaveBeenLastCalledWith({
      draggedId: 'folder-Work',
      targetId: 'note-root',
      position: 'after'
    })
  })

  it('handles external scroll, owner-driven node expansion, ctrl selection, and folder drop edges', () => {
    const observed: Element[] = []
    class ResizeObserverStub {
      observe = vi.fn((element: Element) => {
        observed.push(element)
      })
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0)
      return 1
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    const externalScroll = document.createElement('div')
    Object.defineProperty(externalScroll, 'scrollTop', { configurable: true, value: 12 })
    vi.spyOn(externalScroll, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 10,
      left: 0,
      right: 100,
      bottom: 110,
      width: 100,
      height: 100,
      toJSON: () => ({})
    })

    const onMove = vi.fn<(operation: MoveOperation) => void>()
    const props = renderTree({
      onMove,
      selectedIds: ['note-work'],
      scrollContainerRef: { current: externalScroll }
    })

    expect(observed.length).toBeGreaterThan(0)

    act(() => setExpandedIds(new Set()))
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()

    act(() => setExpandedIds(new Set(['folder-Work'])))
    expect(screen.getByText('Alpha')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Root'), { ctrlKey: true })
    expect(props.onSelectionChange).toHaveBeenLastCalledWith(['note-work', 'note-root'])

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      // A real DataTransfer always exposes `types`; the tree reads it to tell an
      // internal reorder from a file dragged in from the OS.
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn()
    }
    const source = screen.getByText('Root').closest('[role="treeitem"]') as HTMLElement
    const folderTarget = screen.getByText('Work').closest('[role="treeitem"]') as HTMLElement
    const folderRect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 100,
      bottom: 300,
      width: 100,
      height: 300,
      toJSON: () => ({})
    } as DOMRect
    Object.defineProperty(folderTarget, 'getBoundingClientRect', {
      configurable: true,
      value: () => folderRect
    })

    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(folderTarget, { dataTransfer, clientY: 1 })
    fireEvent.drop(folderTarget, { dataTransfer })
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'note-root',
      targetId: 'folder-Work',
      position: 'inside'
    })

    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(folderTarget, { dataTransfer, clientY: 15 })
    fireEvent.dragLeave(folderTarget, { relatedTarget: document.body })
    fireEvent.dragEnd(source)

    rafSpy.mockRestore()
    cancelSpy.mockRestore()
  })
  describe('Finder-style arrow navigation', () => {
    const row = (label: string) =>
      screen.getByText(label).closest('[role="treeitem"]') as HTMLElement

    it('walks down and up the visible rows, selecting as it goes', () => {
      const props = renderTree()

      const work = row('Work')
      work.focus()

      fireEvent.keyDown(work, { key: 'ArrowDown' })
      expect(props.onSelectionChange).toHaveBeenLastCalledWith(['note-work'])
      expect(row('Alpha')).toHaveFocus()

      fireEvent.keyDown(row('Alpha'), { key: 'ArrowUp' })
      expect(props.onSelectionChange).toHaveBeenLastCalledWith(['folder-Work'])
      expect(row('Work')).toHaveFocus()
    })

    it('opens a closed folder with Right and closes it with Left', () => {
      localStorage.setItem('sidebar-tree-expanded', JSON.stringify([]))
      renderTree()

      expect(screen.queryByText('Alpha')).not.toBeInTheDocument()

      fireEvent.keyDown(row('Work'), { key: 'ArrowRight' })
      expect(screen.getByText('Alpha')).toBeInTheDocument()

      // Second Right steps into the folder rather than reopening it.
      fireEvent.keyDown(row('Work'), { key: 'ArrowRight' })
      expect(row('Alpha')).toHaveFocus()

      fireEvent.keyDown(row('Work'), { key: 'ArrowLeft' })
      expect(screen.queryByText('Alpha')).not.toBeInTheDocument()
    })

    it('walks Left out of a child onto its folder', () => {
      const props = renderTree()

      fireEvent.keyDown(row('Alpha'), { key: 'ArrowLeft' })
      expect(props.onSelectionChange).toHaveBeenLastCalledWith(['folder-Work'])
      expect(row('Work')).toHaveFocus()
    })

    /**
     * The flow that reported this: right-click a row, dismiss the menu, then
     * press an arrow. Focus is on the row because the row claims it on
     * contextmenu — without that the keystroke reached the scroll container and
     * only scrolled the sidebar.
     */
    it('navigates from the row a right-click landed on', () => {
      const props = renderTree()

      fireEvent.contextMenu(row('Work'))
      expect(row('Work')).toHaveFocus()

      fireEvent.keyDown(row('Work'), { key: 'ArrowDown' })
      expect(props.onSelectionChange).toHaveBeenLastCalledWith(['note-work'])
    })

    it('falls back to the selection when the keystroke misses every row', () => {
      const props = renderTree({ selectedIds: ['folder-Work'] })

      fireEvent.keyDown(screen.getByRole('tree'), { key: 'ArrowDown' })
      expect(props.onSelectionChange).toHaveBeenLastCalledWith(['note-work'])
    })

    it('leaves the arrows to an inline rename input', () => {
      const props = renderTree({
        renamingFolderPath: 'Work',
        folderRenameValue: 'Work'
      })

      const input = screen.getByDisplayValue('Work')
      fireEvent.keyDown(input, { key: 'ArrowDown' })
      expect(props.onSelectionChange).not.toHaveBeenCalled()
    })

    it('ignores an arrow with no row to move to', () => {
      const props = renderTree()

      fireEvent.keyDown(row('Work'), { key: 'ArrowUp' })
      fireEvent.keyDown(row('Root'), { key: 'ArrowDown' })
      fireEvent.keyDown(row('Root'), { key: 'ArrowRight' })
      fireEvent.keyDown(row('Root'), { key: 'ArrowLeft' })
      expect(props.onSelectionChange).not.toHaveBeenCalled()
    })
  })
  // `Page.md` beside `Page/`: one row whose label opens the note and whose
  // chevron opens the folder.
  describe('a note paired with its folder', () => {
    const pageNote = note('note-page', 'Page.md')
    const childNote = note('note-child', 'Page/Child.md')
    const pairedTree: TreeStructure = {
      folders: [
        { name: 'Page', path: 'Page', icon: null, children: [], notes: [childNote], note: pageNote }
      ],
      rootNotes: [rootNote]
    }
    const pairedNoteMap = new Map([
      [pageNote.id, pageNote],
      [childNote.id, childNote],
      [rootNote.id, rootNote]
    ])
    const renderPaired = (
      overrides: Partial<React.ComponentProps<typeof VirtualizedNotesTree>> = {}
    ) => renderTree({ tree: pairedTree, noteMap: pairedNoteMap, ...overrides })
    const pageRow = () => screen.getByText('Page').closest('[role="treeitem"]') as HTMLElement

    it('selects the row on a label click without opening the folder; the chevron opens it', async () => {
      const user = userEvent.setup()
      const props = renderPaired()

      await user.click(screen.getByText('Page'))
      expect(props.onSelectionChange).toHaveBeenLastCalledWith(['folder-Page'])
      expect(screen.queryByText('Child')).not.toBeInTheDocument()

      await user.click(within(pageRow()).getByRole('button', { name: /expand folder/i }))
      expect(screen.getByText('Child')).toBeInTheDocument()
    })

    it('opens the note on Enter and drags it out as the note', () => {
      renderPaired()

      fireEvent.keyDown(pageRow(), { key: 'Enter' })
      expect(mocks.openTab.mock.lastCall?.[0]).toMatchObject({
        type: 'note',
        entityId: 'note-page'
      })

      const dataTransfer = { effectAllowed: '', types: [] as string[], setData: vi.fn() }
      fireEvent.dragStart(pageRow(), { dataTransfer })
      expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'folder-Page')
      expect(dataTransfer.setData).toHaveBeenCalledWith(MEMRY_NOTE_DRAG_MIME, 'note-page')
    })

    // A label click opens the note, so the row's menu has to reach the folder view.
    it('opens the folder view from the row menu', async () => {
      const user = userEvent.setup()
      renderPaired()

      fireEvent.contextMenu(pageRow())
      await user.click(screen.getByRole('button', { name: 'Open Folder View' }))
      expect(mocks.openTab.mock.lastCall?.[0]).toMatchObject({ type: 'folder', entityId: 'Page' })
    })

    it('reveals the note on its folder row', async () => {
      const actionsRef = createRef<VirtualizedTreeActions | null>()
      renderPaired({ actionsRef })

      act(() => actionsRef.current?.revealNote('note-page'))
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      })
      expect(mocks.scrollToIndex).toHaveBeenCalledWith(0, { align: 'center' })
    })
  })

  describe('F2 rename', () => {
    const row = (label: string) =>
      screen.getByText(label).closest('[role="treeitem"]') as HTMLElement

    it('renames the focused note and focused folder with unmodified F2', () => {
      const props = renderTree()

      fireEvent.keyDown(row('Alpha'), { key: 'F2' })
      expect(props.onRenameNote).toHaveBeenCalledWith(workNote)

      fireEvent.keyDown(row('Work'), { key: 'F2' })
      expect(props.onRenameFolder).toHaveBeenCalledWith('Work')
    })

    it('falls back to a single selection when F2 lands on the tree container', () => {
      const props = renderTree({ selectedIds: ['note-root'] })

      fireEvent.keyDown(screen.getByRole('tree'), { key: 'F2' })
      expect(props.onRenameNote).toHaveBeenCalledWith(rootNote)
    })

    it('ignores F2 when multiple items are selected', () => {
      const props = renderTree({ selectedIds: ['note-work', 'note-root'] })
      fireEvent.keyDown(row('Alpha'), { key: 'F2' })
      expect(props.onRenameNote).not.toHaveBeenCalled()
    })

    it('ignores modified F2 chords', () => {
      const props = renderTree({ selectedIds: ['note-work'] })
      fireEvent.keyDown(row('Alpha'), { key: 'F2', metaKey: true })
      fireEvent.keyDown(row('Alpha'), { key: 'F2', ctrlKey: true })
      fireEvent.keyDown(row('Alpha'), { key: 'F2', shiftKey: true })
      fireEvent.keyDown(row('Alpha'), { key: 'F2', altKey: true })
      expect(props.onRenameNote).not.toHaveBeenCalled()
    })

    it('ignores F2 while another item is already renaming', () => {
      const props = renderTree({
        selectedIds: ['note-work'],
        renamingFolderPath: 'Work',
        folderRenameValue: 'Work'
      })
      fireEvent.keyDown(row('Alpha'), { key: 'F2' })
      expect(props.onRenameNote).not.toHaveBeenCalled()
    })
  })
})
