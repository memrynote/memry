import type React from 'react'
import { createRef, Profiler, useState } from 'react'
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VirtualizedNotesTree, type VirtualizedTreeActions } from './virtualized-notes-tree'
import * as VirtualizedTreeUtils from '@/lib/virtualized-tree-utils'
import {
  flattenTree,
  orderFolderEntries,
  type FolderNode,
  type TreeStructure,
  type TreeVirtualItem
} from '@/lib/virtualized-tree-utils'
import { buildTreeFromNotes } from '@/components/notes-tree-utils'
import type { NoteListItem } from '@/hooks/use-notes-query'

// NOTE: Intentionally does NOT mock `@/components/ui/context-menu` so every
// context-menu test exercises real Radix `@radix-ui/react-context-menu` portal,
// DismissableLayer, pointer-events cleanup, and keyboard handling.

const mocks = vi.hoisted(() => ({
  openTab: vi.fn(),
  splitView: vi.fn(),
  scrollToIndex: vi.fn()
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({
    settings: { openPagesInNewTab: true }
  })
}))

const mockTabState = {
  tabGroups: { 'pane-1': { id: 'pane-1', tabs: [], activeTabId: null } },
  layout: { type: 'leaf', tabGroupId: 'pane-1' },
  activeGroupId: 'pane-1'
}

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    state: mockTabState
  }),
  useTabActions: () => ({
    openTab: mocks.openTab,
    splitView: mocks.splitView,
    getState: () => mockTabState
  })
}))

vi.mock('@/components/sidebar/bookmark-menu-item', () => ({
  BookmarkMenuItem: () => null
}))

vi.mock('@/components/sidebar/vault-lock-menu-item', () => ({
  VaultLockMenuItem: () => null
}))

vi.mock('@/components/sidebar/show-tasks-menu-item', () => ({
  ShowTasksMenuItem: () => null
}))

vi.mock('@/components/folder-icon-button', () => ({
  FolderIconButton: ({ onToggleExpand }: { onToggleExpand: () => void }) => (
    <button type="button" aria-label="folder icon" onClick={onToggleExpand}>
      folder
    </button>
  )
}))

vi.mock('@/components/icon-picker-button', () => ({
  IconPickerButton: ({
    children,
    ariaLabel,
    leading
  }: {
    children: React.ReactNode
    ariaLabel: string
    leading?: React.ReactNode
  }) => (
    <>
      {leading}
      <button type="button" aria-label={ariaLabel}>
        {children}
      </button>
    </>
  )
}))

vi.mock('@tanstack/react-virtual', () => ({
  defaultRangeExtractor: ({ startIndex, endIndex }: { startIndex: number; endIndex: number }) =>
    Array.from({ length: endIndex - startIndex + 1 }, (_, offset) => startIndex + offset),
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: Math.min(count, 60) }, (_, index) => ({
        index,
        key: index,
        start: index * 28,
        size: 28
      })),
    getTotalSize: () => count * 28,
    scrollToIndex: mocks.scrollToIndex
  })
}))

const baseDate = new Date('2026-01-01T00:00:00.000Z')

const makeNote = (
  id: string,
  path: string,
  overrides: Partial<NoteListItem> = {}
): NoteListItem => ({
  id,
  path,
  title:
    path
      .split('/')
      .pop()
      ?.replace(/\.[^.]+$/, '') ?? id,
  emoji: null,
  fileType: 'markdown',
  tags: [],
  wordCount: 10,
  created: baseDate,
  modified: baseDate,
  ...overrides
})

function buildSampleData() {
  const workAlpha = makeNote('note-alpha', 'Work/Alpha.md')
  const workBeta = makeNote('note-beta', 'Work/Beta.md')
  const pageNote = makeNote('note-page', 'Page.md')
  const pageChild = makeNote('note-page-child', 'Page/Child.md')
  const rootOne = makeNote('note-root-1', 'RootOne.md')
  const rootTwo = makeNote('note-root-2', 'RootTwo.md')

  const tree: TreeStructure = {
    folders: [
      { name: 'Work', path: 'Work', icon: null, children: [], notes: [workAlpha, workBeta] },
      {
        name: 'Page',
        path: 'Page',
        icon: null,
        children: [],
        notes: [pageChild],
        note: pageNote
      }
    ],
    rootNotes: [rootOne, rootTwo]
  }

  const noteMap = new Map<string, NoteListItem>([
    [workAlpha.id, workAlpha],
    [workBeta.id, workBeta],
    [pageNote.id, pageNote],
    [pageChild.id, pageChild],
    [rootOne.id, rootOne],
    [rootTwo.id, rootTwo]
  ])

  return { tree, noteMap, workAlpha, workBeta, pageNote, pageChild, rootOne, rootTwo }
}

const defaultSelectionActions = () => ({
  onCreateFolderWithSelection: vi.fn(),
  onMoveSelection: vi.fn(),
  onBookmarkSelection: vi.fn(),
  onDeleteSelection: vi.fn()
})

function stubRowRect(row: HTMLElement, height = 28): void {
  Object.defineProperty(row, 'getBoundingClientRect', {
    configurable: true,
    value: () =>
      ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 200,
        bottom: height,
        width: 200,
        height,
        toJSON: () => ({})
      }) as DOMRect
  })
}

function dispatchDragOverAt(row: HTMLElement, clientY: number, dataTransfer: unknown): Event {
  const event = createEvent.dragOver(row, { dataTransfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  fireEvent(row, event)
  return event
}

describe('VirtualizedNotesTree hoisted Radix ContextMenu & performance invariants', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.style.pointerEvents = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.style.pointerEvents = ''
  })

  it('mounts a single tree-level Radix ContextMenu trigger and zero menus when idle, then routes folder, paired-folder, and note right-clicks', () => {
    const { tree, noteMap, workAlpha } = buildSampleData()
    const onFolderMenuOpen = vi.fn()
    const onCreateNote = vi.fn()
    const onDeleteNote = vi.fn()
    const onRenameFolder = vi.fn()

    const { container } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work', 'folder-Page'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={[]}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
        onFolderMenuOpen={onFolderMenuOpen}
        onCreateNote={onCreateNote}
        onDeleteNote={onDeleteNote}
        onRenameFolder={onRenameFolder}
      />
    )

    // Single hoisted trigger, zero open menus on idle render
    expect(container.querySelectorAll('[data-slot="context-menu-trigger"]')).toHaveLength(1)
    expect(screen.queryByRole('menu')).toBeNull()

    // Right-click folder row -> opens Radix menu and lazily hydrates folder template
    const workRow = container.querySelector('[data-row-id="folder-Work"]') as HTMLElement
    expect(workRow.getAttribute('data-row-kind')).toBe('folder')
    fireEvent.contextMenu(workRow)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(onFolderMenuOpen).toHaveBeenCalledWith('Work')
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Note' }))
    expect(onCreateNote).toHaveBeenCalledWith('Work')

    // Right-click paired folder row -> offers paired folder view + rename routes to folder
    const pageRow = container.querySelector('[data-row-id="folder-Page"]') as HTMLElement
    fireEvent.contextMenu(pageRow)
    expect(screen.getByRole('menuitem', { name: 'Open Folder View' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(onRenameFolder).toHaveBeenCalledWith('Page')

    // Right-click note row -> opens single-note menu
    const alphaRow = container.querySelector('[data-row-id="note-alpha"]') as HTMLElement
    expect(alphaRow.getAttribute('data-row-kind')).toBe('note')
    fireEvent.contextMenu(alphaRow)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(onDeleteNote).toHaveBeenCalledWith(workAlpha)
  })

  it('preserves native browser Cut/Copy/Paste context menu and Shift+F10 inside inline rename inputs', () => {
    const { tree, noteMap } = buildSampleData()

    const { rerender } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={['folder-Work']}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
        renamingFolderPath="Work"
        folderRenameValue="Work"
      />
    )

    const folderInput = screen.getByRole('textbox', { name: 'Rename' })
    const folderCtxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2
    })
    folderInput.dispatchEvent(folderCtxEvent)
    // Native menu preserved: preventDefault() must NOT be called, and Radix menu must NOT open
    expect(folderCtxEvent.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()

    const shiftF10 = new KeyboardEvent('keydown', {
      key: 'F10',
      shiftKey: true,
      bubbles: true,
      cancelable: true
    })
    folderInput.dispatchEvent(shiftF10)
    expect(shiftF10.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()

    const ctxKey = new KeyboardEvent('keydown', {
      key: 'ContextMenu',
      bubbles: true,
      cancelable: true
    })
    folderInput.dispatchEvent(ctxKey)
    expect(ctxKey.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()

    // Same guarantee for note inline rename input
    rerender(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={['note-alpha']}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
        renamingNoteId="note-alpha"
        renameValue="Alpha"
      />
    )

    const noteInput = screen.getByRole('textbox', { name: 'Rename' })
    const noteCtxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2
    })
    noteInput.dispatchEvent(noteCtxEvent)
    expect(noteCtxEvent.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('supports macOS Ctrl+Click on rows while suppressing Ctrl+Click and right-click on empty tree whitespace', () => {
    const { tree, noteMap } = buildSampleData()

    const { container } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={['note-alpha']}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )

    const treeEl = screen.getByRole('tree')

    // macOS Ctrl+Left-Click (button: 0, ctrlKey: true) on empty tree container -> suppressed
    const emptyCtrlClick = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true
    })
    treeEl.dispatchEvent(emptyCtrlClick)
    expect(emptyCtrlClick.defaultPrevented).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()

    // Standard right-click on empty tree container -> suppressed
    const emptyRightClick = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2
    })
    treeEl.dispatchEvent(emptyRightClick)
    expect(emptyRightClick.defaultPrevented).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()

    // macOS Ctrl+Left-Click (button: 0, ctrlKey: true) on an actual row -> OPENS menu!
    const alphaRow = container.querySelector('[data-row-id="note-alpha"]') as HTMLElement
    const rowCtrlClick = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true
    })
    act(() => {
      alphaRow.dispatchEvent(rowCtrlClick)
    })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument()
  })

  it('supports Shift+F10 and ContextMenu key on focused or selected rows', () => {
    const { tree, noteMap, workBeta } = buildSampleData()
    const onDeleteNote = vi.fn()

    const { container } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={['note-beta']}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
        onDeleteNote={onDeleteNote}
      />
    )

    // Focus tree container and press Shift+F10 -> targets selected row note-beta
    const treeEl = screen.getByRole('tree')
    treeEl.focus()
    fireEvent.keyDown(treeEl, { key: 'F10', shiftKey: true })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(onDeleteNote).toHaveBeenCalledWith(workBeta)

    // Focus a folder row and press ContextMenu key -> targets that folder row
    const workRow = container.querySelector('[data-row-id="folder-Work"]') as HTMLElement
    workRow.focus()
    fireEvent.keyDown(workRow, { key: 'ContextMenu' })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'New Folder' })).toBeInTheDocument()
  })

  it('cleanly unmounts Radix ContextMenuContent if the targeted row disappears while open and suppresses reopening until next right-click', () => {
    const { tree, noteMap } = buildSampleData()

    const { container, rerender } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={[]}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )

    // Open menu on note-alpha
    const alphaRow = container.querySelector('[data-row-id="note-alpha"]') as HTMLElement
    fireEvent.contextMenu(alphaRow)
    expect(screen.getByRole('menu')).toBeInTheDocument()

    // Remove note-alpha while menu is open -> menu unmounts & body pointer-events released
    const treeWithoutAlpha: TreeStructure = {
      ...tree,
      folders: tree.folders.map((folder) =>
        folder.path === 'Work'
          ? { ...folder, notes: folder.notes.filter((n) => n.id !== 'note-alpha') }
          : folder
      )
    }
    const mapWithoutAlpha = new Map(noteMap)
    mapWithoutAlpha.delete('note-alpha')

    rerender(
      <VirtualizedNotesTree
        tree={treeWithoutAlpha}
        noteMap={mapWithoutAlpha}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={[]}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )

    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.body.style.pointerEvents).not.toBe('none')

    // Re-add note-alpha (e.g. undo) -> suppressedWhileOpen prevents spontaneous reopen
    rerender(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={[]}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )
    expect(screen.queryByRole('menu')).toBeNull()

    // Explicit next right-click opens cleanly again
    const betaRow = container.querySelector('[data-row-id="note-beta"]') as HTMLElement
    fireEvent.contextMenu(betaRow)
    expect(screen.getByRole('menu')).toBeInTheDocument()

    // Same guarantee when a targeted FOLDER disappears while its menu is open
    const workRow = container.querySelector('[data-row-id="folder-Work"]') as HTMLElement
    fireEvent.contextMenu(workRow)
    expect(screen.getByRole('menuitem', { name: 'New Folder' })).toBeInTheDocument()

    const treeWithoutWork: TreeStructure = {
      ...tree,
      folders: tree.folders.filter((f) => f.path !== 'Work')
    }
    rerender(
      <VirtualizedNotesTree
        tree={treeWithoutWork}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={[]}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.body.style.pointerEvents).not.toBe('none')

    // Reappearing folder must not spontaneously reopen the menu
    rerender(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={[]}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('shows bulk actions when right-clicking a selected row and single-item actions when right-clicking an unselected row', () => {
    const { tree, noteMap, rootTwo } = buildSampleData()
    const selectionActions = defaultSelectionActions()
    const onDeleteNote = vi.fn()

    const { container } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={['folder-Work', 'note-alpha']}
        onSelectionChange={vi.fn()}
        selectionActions={selectionActions}
        onDeleteNote={onDeleteNote}
      />
    )

    // Right-click selected row -> bulk actions
    const alphaRow = container.querySelector('[data-row-id="note-alpha"]') as HTMLElement
    fireEvent.contextMenu(alphaRow)
    expect(screen.getByRole('menuitem', { name: 'Delete 2 items' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move 2 items to…' }))
    expect(selectionActions.onMoveSelection).toHaveBeenCalledTimes(1)

    // Right-click unselected row -> single-item menu for that row
    const rootTwoRow = container.querySelector('[data-row-id="note-root-2"]') as HTMLElement
    fireEvent.contextMenu(rootTwoRow)
    expect(screen.queryByRole('menuitem', { name: 'Delete 2 items' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(onDeleteNote).toHaveBeenCalledWith(rootTwo)
  })

  it('deduplicates 60fps same-target dragover updates without breaking band switches or drop', () => {
    const { tree, noteMap } = buildSampleData()
    const onMove = vi.fn()
    let commits = 0

    const { container } = render(
      <Profiler
        id="vnt"
        onRender={() => {
          commits += 1
        }}
      >
        <VirtualizedNotesTree
          tree={tree}
          noteMap={noteMap}
          expandedIds={new Set(['folder-Work'])}
          onExpandedIdsChange={vi.fn()}
          selectedIds={[]}
          onSelectionChange={vi.fn()}
          selectionActions={defaultSelectionActions()}
          onMove={onMove}
        />
      </Profiler>
    )

    const source = container.querySelector('[data-row-id="note-alpha"]') as HTMLElement
    const target = container.querySelector('[data-row-id="folder-Page"]') as HTMLElement
    stubRowRect(target, 28)

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      types: [] as string[],
      setData: vi.fn(),
      getData: vi.fn(() => '')
    }

    fireEvent.dragStart(source, { dataTransfer })
    const commitsAfterDragStart = commits

    // Frame 0 enters target ('inside', clientY=14) -> updates drop indicator
    const firstEv = dispatchDragOverAt(target, 14, dataTransfer)
    expect(firstEv.defaultPrevented).toBe(true)
    expect(dataTransfer.dropEffect).toBe('move')
    const commitsAfterFirstHover = commits
    expect(commitsAfterFirstHover).toBeGreaterThan(commitsAfterDragStart)

    // Frames 1..59 on the exact same target + band -> 0 commits while still accepting drop!
    for (let i = 1; i < 60; i++) {
      dataTransfer.dropEffect = ''
      const ev = dispatchDragOverAt(target, 14, dataTransfer)
      expect(ev.defaultPrevented).toBe(true)
      expect(dataTransfer.dropEffect).toBe('move')
    }
    expect(commits).toBe(commitsAfterFirstHover)

    // Crossing into the 'before' band triggers an update, then 59 more identical frames commit 0 times
    dispatchDragOverAt(target, 1, dataTransfer)
    const commitsAfterBandSwitch = commits
    expect(commitsAfterBandSwitch).toBeGreaterThan(commitsAfterFirstHover)
    for (let i = 1; i < 60; i++) {
      dispatchDragOverAt(target, 1, dataTransfer)
    }
    expect(commits).toBe(commitsAfterBandSwitch)

    // Drop commits the exact latest band
    fireEvent.drop(target, { dataTransfer })
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'note-alpha',
      targetId: 'folder-Page',
      position: 'before'
    })
  })

  it('avoids double-flattening in revealRow when expanding collapsed ancestors and skips flattenTree when already expanded', async () => {
    const { tree, noteMap } = buildSampleData()
    const actionsRef = createRef<VirtualizedTreeActions | null>()
    const flattenSpy = vi.spyOn(VirtualizedTreeUtils, 'flattenTree')

    function RevealHarness() {
      const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
      return (
        <VirtualizedNotesTree
          actionsRef={actionsRef}
          tree={tree}
          noteMap={noteMap}
          expandedIds={expandedIds}
          onExpandedIdsChange={setExpandedIds}
          selectedIds={[]}
          onSelectionChange={vi.fn()}
          selectionActions={defaultSelectionActions()}
        />
      )
    }

    render(<RevealHarness />)
    flattenSpy.mockClear()

    // Case 1: collapsed ancestor -> expands folder-Work and flattens ONCE (not twice!)
    act(() => {
      actionsRef.current?.revealNote('note-beta')
    })
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })

    expect(flattenSpy).toHaveBeenCalledTimes(1)
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center' })

    // Case 2: ancestor already expanded -> 0 flattenTree calls (O(1) index lookup)
    flattenSpy.mockClear()
    mocks.scrollToIndex.mockClear()
    act(() => {
      actionsRef.current?.revealNote('note-alpha')
    })
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })

    expect(flattenSpy).toHaveBeenCalledTimes(0)
    expect(mocks.scrollToIndex).toHaveBeenLastCalledWith(1, { align: 'center' })
  })

  it('sets complete ARIA tree attributes (aria-level, aria-setsize, aria-posinset, aria-expanded, aria-selected)', () => {
    const { tree, noteMap } = buildSampleData()

    const { container } = render(
      <VirtualizedNotesTree
        tree={tree}
        noteMap={noteMap}
        expandedIds={new Set(['folder-Work'])}
        onExpandedIdsChange={vi.fn()}
        selectedIds={['note-alpha']}
        onSelectionChange={vi.fn()}
        selectionActions={defaultSelectionActions()}
      />
    )

    // Root level has 4 siblings: Work, Page, RootOne, RootTwo
    const work = container.querySelector('[data-row-id="folder-Work"]') as HTMLElement
    expect(work).toHaveAttribute('role', 'treeitem')
    expect(work).toHaveAttribute('aria-level', '1')
    expect(work).toHaveAttribute('aria-setsize', '4')
    expect(work).toHaveAttribute('aria-posinset', '1')
    expect(work).toHaveAttribute('aria-expanded', 'true')
    expect(work).toHaveAttribute('aria-selected', 'false')

    // Children of Work have 2 siblings: Alpha, Beta at level 2
    const alpha = container.querySelector('[data-row-id="note-alpha"]') as HTMLElement
    expect(alpha).toHaveAttribute('role', 'treeitem')
    expect(alpha).toHaveAttribute('aria-level', '2')
    expect(alpha).toHaveAttribute('aria-setsize', '2')
    expect(alpha).toHaveAttribute('aria-posinset', '1')
    expect(alpha).toHaveAttribute('aria-selected', 'true')
    expect(alpha).not.toHaveAttribute('aria-expanded')

    const beta = container.querySelector('[data-row-id="note-beta"]') as HTMLElement
    expect(beta).toHaveAttribute('aria-level', '2')
    expect(beta).toHaveAttribute('aria-setsize', '2')
    expect(beta).toHaveAttribute('aria-posinset', '2')

    // Root notes come after the 2 root folders -> posinset 3 and 4 of 4
    const rootTwo = container.querySelector('[data-row-id="note-root-2"]') as HTMLElement
    expect(rootTwo).toHaveAttribute('aria-level', '1')
    expect(rootTwo).toHaveAttribute('aria-setsize', '4')
    expect(rootTwo).toHaveAttribute('aria-posinset', '4')
  })

  it('preserves exact flattenTree and buildTreeFromNotes parity across grouped, notesFirst, and mixedOrder trees', () => {
    const notes: NoteListItem[] = [
      makeNote('r1', 'RootA.md'),
      makeNote('r2', 'RootB.md'),
      ...Array.from({ length: 60 }, (_, i) =>
        makeNote(`n-${i}`, `Folder${i % 6}/Sub${i % 3}/Note${i}.md`)
      )
    ]
    const folders = [
      { path: 'EmptyFolder', icon: null },
      ...Array.from({ length: 6 }, (_, i) => ({ path: `Folder${i}`, icon: null }))
    ]

    const referenceFlatten = (
      tree: TreeStructure,
      expandedIds: Set<string>
    ): Array<
      Pick<TreeVirtualItem, 'id' | 'type' | 'level' | 'isLast' | 'setSize' | 'posInSet'>
    > => {
      const out: Array<
        Pick<TreeVirtualItem, 'id' | 'type' | 'level' | 'isLast' | 'setSize' | 'posInSet'>
      > = []
      const walk = (parentPath: string, fs: FolderNode[], ns: NoteListItem[], level: number) => {
        const entries = orderFolderEntries(tree, parentPath, fs, ns)
        entries.forEach((entry, idx) => {
          const isLast = idx === entries.length - 1
          const setSize = entries.length
          const posInSet = idx + 1
          if (entry.type === 'folder') {
            const id = `folder-${entry.folder.path}`
            out.push({ id, type: 'folder', level, isLast, setSize, posInSet })
            if (expandedIds.has(id)) {
              walk(entry.folder.path, entry.folder.children, entry.folder.notes, level + 1)
            }
          } else {
            out.push({ id: entry.note.id, type: 'note', level, isLast, setSize, posInSet })
          }
        })
      }
      walk('', tree.folders, tree.rootNotes, 0)
      return out
    }

    const allExpanded = new Set<string>([
      'folder-EmptyFolder',
      ...Array.from({ length: 6 }, (_, i) => `folder-Folder${i}`),
      ...Array.from({ length: 6 }, (_unused, i) =>
        Array.from({ length: 3 }, (_inner, j) => `folder-Folder${i}/Sub${j}`)
      ).flat()
    ])

    for (const notesFirst of [false, true]) {
      const tree = buildTreeFromNotes(
        notes,
        folders,
        {
          '/': 0,
          'RootB.md': 0,
          Folder0: 1,
          'RootA.md': 2
        },
        'manual',
        notesFirst
      )

      const actual = flattenTree(tree, allExpanded).map(
        ({ id, type, level, isLast, setSize, posInSet }) => ({
          id,
          type,
          level,
          isLast,
          setSize,
          posInSet
        })
      )
      expect(actual).toEqual(referenceFlatten(tree, allExpanded))
    }
  })
})
