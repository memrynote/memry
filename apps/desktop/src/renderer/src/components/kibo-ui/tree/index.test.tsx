import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forwardRef, useState } from 'react'

import {
  TreeExpander,
  TreeIcon,
  TreeNode,
  TreeNodeContent,
  TreeNodeTrigger,
  TreeProvider,
  TreeView,
  useTree
} from './index'
import { CANVAS_ITEM_DRAG_MIME } from '@/pages/canvas/canvas-cards'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

vi.mock('motion/react', () => {
  const Div = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ children, ...props }, ref) => {
      const {
        whileHover: _whileHover,
        transition: _transition,
        animate: _animate,
        exit: _exit,
        initial: _initial,
        ...domProps
      } = props as React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>
      return (
        <div ref={ref} {...domProps}>
          {children}
        </div>
      )
    }
  )
  Div.displayName = 'MotionDiv'

  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    LazyMotion: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    domAnimation: {},
    m: { div: Div }
  }
})

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuItem: ({
    children,
    onClick
  }: {
    children: React.ReactNode
    onClick?: (event: React.MouseEvent) => void
  }) => (
    <button type="button" onClick={(event) => onClick?.(event)}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />
}))

vi.mock('@/components/icon-picker', () => ({
  getIconByName: (name: string) =>
    name === 'Missing' ? null : (props: { className?: string }) => <span {...props}>icon</span>,
  IconPicker: ({
    isOpen,
    onClose,
    onSelect,
    currentIcon
  }: {
    isOpen: boolean
    onClose: () => void
    onSelect: (iconName: string) => void
    currentIcon?: string
  }) =>
    isOpen ? (
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test double mirrors the real widget ARIA role
      <div role="listbox" aria-label={`icon-picker-${currentIcon ?? 'none'}`}>
        <button type="button" onClick={() => onSelect('Star')}>
          choose Star
        </button>
        <button type="button" onClick={onClose}>
          close picker
        </button>
      </div>
    ) : null
}))

function Controls() {
  const tree = useTree()
  return (
    <div>
      <span data-testid="selected">{tree.selectedIds.join(',')}</span>
      <span data-testid="focused">{tree.focusedId ?? 'none'}</span>
      <span data-testid="root-icon">{tree.getEffectiveIcon('root') ?? 'none'}</span>
      <button type="button" onClick={() => tree.setNodesExpanded(['root', 'child-a'], false)}>
        collapse all
      </button>
      <button type="button" onClick={() => tree.setNodesExpanded(['root'], true)}>
        expand root
      </button>
      <button type="button" onClick={() => tree.setNodeIcon('missing', 'Star')}>
        set missing
      </button>
    </div>
  )
}

type ExpandedTreeProps = Omit<
  React.ComponentProps<typeof TreeProvider>,
  'expandedIds' | 'onExpandedIdsChange'
> & { initialExpandedIds?: string[] }

const NO_IDS: string[] = []

// The tree's caller owns the expanded set (NotesTree in the app).
function ExpandedTree({ initialExpandedIds = NO_IDS, ...props }: ExpandedTreeProps) {
  const [expandedIds, setExpandedIds] = useState(() => new Set(initialExpandedIds))
  return <TreeProvider expandedIds={expandedIds} onExpandedIdsChange={setExpandedIds} {...props} />
}

function renderTree(
  props: Partial<ExpandedTreeProps> = {},
  rootProps: Partial<React.ComponentProps<typeof TreeNodeTrigger>> = {}
) {
  const onSelectionChange = vi.fn()
  const onMove = vi.fn()
  const onIconChange = vi.fn()

  render(
    <ExpandedTree
      initialExpandedIds={['root']}
      multiSelect
      draggable
      onSelectionChange={onSelectionChange}
      onMove={onMove}
      onIconChange={onIconChange}
      {...props}
    >
      <Controls />
      <TreeView>
        <TreeNode nodeId="root" hasChildren customIcon="Folder">
          <TreeNodeTrigger {...rootProps}>
            <TreeExpander />
            <TreeIcon hasChildren />
            <span>Root</span>
          </TreeNodeTrigger>
          <TreeNodeContent>
            <TreeNode nodeId="child-a" level={1} hasChildren acceptsDropInside>
              <TreeNodeTrigger>
                <TreeExpander />
                <TreeIcon hasChildren iconName="Missing" />
                <span>Child A</span>
              </TreeNodeTrigger>
              <TreeNodeContent>
                <TreeNode nodeId="grandchild" level={2} isLast>
                  <TreeNodeTrigger showIconMenu={false}>
                    <TreeIcon />
                    <span>Grandchild</span>
                  </TreeNodeTrigger>
                </TreeNode>
              </TreeNodeContent>
            </TreeNode>
            <TreeNode nodeId="child-b" level={1} isLast>
              <TreeNodeTrigger contextMenuContent={<button type="button">custom menu</button>}>
                <TreeIcon icon={<span>custom icon</span>} />
                <span>Child B</span>
              </TreeNodeTrigger>
            </TreeNode>
          </TreeNodeContent>
        </TreeNode>
      </TreeView>
    </ExpandedTree>
  )

  return { onSelectionChange, onMove, onIconChange }
}

function dataTransfer(types: string[] = [], stored: Record<string, string> = {}) {
  const data = { ...stored }
  return {
    effectAllowed: '',
    dropEffect: '',
    // A real DataTransfer always exposes `types`; the tree reads it to tell an
    // internal reorder from a file dragged in from the OS.
    types,
    setData: vi.fn((type: string, value: string) => {
      data[type] = value
    }),
    // A real DataTransfer always exposes `getData` too. Omitting it here let the
    // double disagree with the platform, so a drop path that recovers the
    // dragged id from the drag itself blew up only in tests.
    getData: vi.fn((type: string) => data[type] ?? '')
  }
}

/**
 * jsdom's `DragEvent` drops mouse coordinates, so `fireEvent.dragOver(row, {
 * clientY })` hands the tree `undefined` and every drop band comparison fails.
 * Set the coordinate on the event itself to test the geometry for real.
 */
function dragOverAt(row: HTMLElement, clientY: number, transfer: unknown) {
  const event = createEvent.dragOver(row, { dataTransfer: transfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  fireEvent(row, event)
}

describe('TreeProvider and tree primitives', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('selects, multi-selects, expands, and collapses', () => {
    const { onSelectionChange } = renderTree()

    fireEvent.click(screen.getByText('Root'))
    expect(onSelectionChange).toHaveBeenCalledWith(['root'])
    expect(screen.getByTestId('focused')).toHaveTextContent('root')
    expect(screen.queryByText('Child A')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'expand root' }))
    expect(screen.getByText('Child A')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Child A'), { metaKey: true })
    expect(onSelectionChange).toHaveBeenLastCalledWith(['root', 'child-a'])

    fireEvent.click(screen.getByText('Child B'), { shiftKey: true })
    expect(onSelectionChange).toHaveBeenLastCalledWith(['child-a', 'grandchild', 'child-b'])

    fireEvent.click(screen.getByRole('button', { name: 'collapse all' }))
    expect(screen.queryByText('Child A')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'expand root' }))
    fireEvent.click(screen.getByText('Child A'))
    expect(screen.getByText('Grandchild')).toBeInTheDocument()
  })

  it('handles keyboard navigation, drag/drop, icon menu, and icon inheritance', () => {
    const { onMove, onIconChange } = renderTree()

    const root = screen.getByText('Root').closest('[data-tree-node-id]') as HTMLElement
    const childA = screen.getByText('Child A').closest('[data-tree-node-id]') as HTMLElement
    const childB = screen.getByText('Child B').closest('[data-tree-node-id]') as HTMLElement

    root.focus()
    fireEvent.keyDown(root, { key: 'ArrowDown' })
    expect(screen.getByTestId('selected')).toHaveTextContent('child-a')

    // A right-click leaves focus where it was, which used to strand the arrows
    // on the sidebar's scroll container.
    fireEvent.contextMenu(root)
    expect(root).toHaveFocus()

    fireEvent.keyDown(childA, { key: 'ArrowRight' })
    expect(screen.getByText('Grandchild')).toBeInTheDocument()

    fireEvent.keyDown(childA, { key: 'ArrowLeft' })
    expect(screen.queryByText('Grandchild')).not.toBeInTheDocument()

    fireEvent.keyDown(childA, { key: 'ArrowLeft' })
    expect(screen.getByTestId('selected')).toHaveTextContent('root')

    childB.getBoundingClientRect = vi.fn(
      () => ({ top: 0, height: 40, right: 100, left: 0 }) as DOMRect
    )
    const transfer = dataTransfer()
    fireEvent.dragStart(root, { dataTransfer: transfer })
    expect(transfer.setData).toHaveBeenCalledWith('application/x-memry-tree-node', 'root')

    fireEvent.dragOver(childB, { dataTransfer: transfer, clientY: 38 })
    fireEvent.drop(childB, { dataTransfer: transfer })
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'root',
      targetId: 'child-b',
      position: 'after'
    })

    fireEvent.click(screen.getAllByRole('button', { name: /setIcon/ })[0])
    act(() => {
      vi.advanceTimersByTime(100)
    })
    fireEvent.click(screen.getByRole('button', { name: 'choose Star' }))
    expect(onIconChange).toHaveBeenCalledWith({
      nodeId: 'root',
      iconName: 'Star',
      hasChildren: true
    })
    expect(screen.getByTestId('root-icon')).toHaveTextContent('Star')

    fireEvent.click(screen.getAllByRole('button', { name: 'clearIcon' })[0])
    expect(onIconChange).toHaveBeenLastCalledWith({
      nodeId: 'root',
      iconName: null,
      hasChildren: true
    })

    fireEvent.dragLeave(childB, { relatedTarget: document.body })
    fireEvent.dragEnd(root)
  })

  it('mirrors the expand and parent arrows in RTL, where nesting runs leftward', () => {
    renderTree()
    const childA = screen.getByText('Child A').closest('[data-tree-node-id]') as HTMLElement
    // jsdom does not inherit `direction` from an ancestor's `dir`, so set it on the row.
    childA.style.direction = 'rtl'
    childA.focus()

    fireEvent.keyDown(childA, { key: 'ArrowLeft' })
    expect(screen.getByText('Grandchild')).toBeInTheDocument()

    fireEvent.keyDown(childA, { key: 'ArrowLeft' })
    expect(screen.getByTestId('selected')).toHaveTextContent('grandchild')

    fireEvent.keyDown(childA, { key: 'ArrowRight' })
    expect(screen.queryByText('Grandchild')).not.toBeInTheDocument()

    fireEvent.keyDown(childA, { key: 'ArrowRight' })
    expect(screen.getByTestId('selected')).toHaveTextContent('root')
  })

  it('drops a node inside an empty folder row', () => {
    // #given — a folder with nothing in it yet. The virtualized copy of this
    // tree used to infer "takes children" from "has children" and refused the
    // drop; both trees now share `resolveDropPosition`.
    const onMove = vi.fn()
    render(
      <ExpandedTree draggable onMove={onMove}>
        <TreeView>
          <TreeNode nodeId="note">
            <TreeNodeTrigger>
              <span>Loose Note</span>
            </TreeNodeTrigger>
          </TreeNode>
          <TreeNode nodeId="folder-empty" acceptsDropInside>
            <TreeNodeTrigger>
              <span>Empty Folder</span>
            </TreeNodeTrigger>
          </TreeNode>
        </TreeView>
      </ExpandedTree>
    )

    const source = screen.getByText('Loose Note').closest('[data-tree-node-id]') as HTMLElement
    const target = screen.getByText('Empty Folder').closest('[data-tree-node-id]') as HTMLElement
    target.getBoundingClientRect = vi.fn(
      () => ({ top: 0, height: 28, right: 100, left: 0 }) as DOMRect
    )

    // #when — the drag hovers the middle of the row
    const transfer = dataTransfer()
    fireEvent.dragStart(source, { dataTransfer: transfer })
    dragOverAt(target, 14, transfer)
    fireEvent.drop(target, { dataTransfer: transfer })

    // #then
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'note',
      targetId: 'folder-empty',
      position: 'inside'
    })
  })

  it('moves a node when drop lands before React commits the last dragover', () => {
    // #given — #2206. A native drag on Windows runs in a nested OS message loop
    // and `drop` arrives straight after the last `dragover`, so React may not
    // have committed that hover. Reading state in `drop` then saw a null drop
    // target and the move vanished with no error anywhere. Batching both
    // dispatches reproduces exactly that: no render in between.
    const onMove = vi.fn()
    render(
      <ExpandedTree draggable onMove={onMove}>
        <TreeView>
          <TreeNode nodeId="note">
            <TreeNodeTrigger>
              <span>Loose Note</span>
            </TreeNodeTrigger>
          </TreeNode>
          <TreeNode nodeId="folder-empty" acceptsDropInside>
            <TreeNodeTrigger>
              <span>Empty Folder</span>
            </TreeNodeTrigger>
          </TreeNode>
        </TreeView>
      </ExpandedTree>
    )

    const source = screen.getByText('Loose Note').closest('[data-tree-node-id]') as HTMLElement
    const target = screen.getByText('Empty Folder').closest('[data-tree-node-id]') as HTMLElement
    target.getBoundingClientRect = vi.fn(
      () => ({ top: 0, height: 28, right: 100, left: 0 }) as DOMRect
    )

    const transfer = dataTransfer()
    fireEvent.dragStart(source, { dataTransfer: transfer })

    // #when — hover and release with no commit between them
    const over = createEvent.dragOver(target, { dataTransfer: transfer })
    Object.defineProperty(over, 'clientY', { value: 14 })
    const drop = createEvent.drop(target, { dataTransfer: transfer })
    act(() => {
      target.dispatchEvent(over)
      target.dispatchEvent(drop)
    })

    // #then
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'note',
      targetId: 'folder-empty',
      position: 'inside'
    })
  })

  it('recovers the dragged id from the drag itself when start state is gone', () => {
    // #given — #2206. `dragstart` puts the id on the drag, so a drop can always
    // recover it — even if the row that started the drag was unmounted since.
    const onMove = vi.fn()
    render(
      <ExpandedTree draggable onMove={onMove}>
        <TreeView>
          <TreeNode nodeId="folder-empty" acceptsDropInside>
            <TreeNodeTrigger>
              <span>Empty Folder</span>
            </TreeNodeTrigger>
          </TreeNode>
        </TreeView>
      </ExpandedTree>
    )

    const target = screen.getByText('Empty Folder').closest('[data-tree-node-id]') as HTMLElement
    target.getBoundingClientRect = vi.fn(
      () => ({ top: 0, height: 28, right: 100, left: 0 }) as DOMRect
    )

    // #when — no dragstart here, so there is no in-memory draggedId
    const transfer = dataTransfer([], { 'application/x-memry-tree-node': 'note' })
    dragOverAt(target, 14, transfer)
    fireEvent.drop(target, { dataTransfer: transfer })

    // #then
    expect(onMove).toHaveBeenCalledWith({
      draggedId: 'note',
      targetId: 'folder-empty',
      position: 'inside'
    })
  })

  it.each([
    ['OS file', ['Files'], ''],
    ['WebKitGTK file', ['text/uri-list', 'text/html'], ''],
    ['web link', ['text/uri-list', 'text/html'], 'https://example.com/']
  ] as const)('leaves a %s to the sidebar and link guard', (_, types, uriList) => {
    const { onMove } = renderTree()
    const folder = screen.getByText('Child A')
    const transfer = {
      ...dataTransfer([...types], {
        'text/uri-list': uriList,
        'text/html': '<a href="#">file</a>'
      }),
      files: [],
      items: []
    }
    const sidebarDrop = vi.fn()
    document.body.addEventListener('drop', sidebarDrop)
    try {
      const over = createEvent.dragOver(folder, { dataTransfer: transfer })
      fireEvent(folder, over)
      const drop = createEvent.drop(folder, { dataTransfer: transfer })
      fireEvent(folder, drop)

      expect(sidebarDrop).toHaveBeenCalledOnce()
      expect(over.defaultPrevented).toBe(false)
      expect(transfer.dropEffect).not.toBe('move')
      expect(drop.defaultPrevented).toBe(false)
      expect(onMove).not.toHaveBeenCalled()
    } finally {
      document.body.removeEventListener('drop', sidebarDrop)
    }
  })

  it('supports controlled selection, disabled selection, hidden chrome, and outside-context errors', () => {
    const onSelectionChange = vi.fn()
    renderTree({
      selectedIds: ['child-b'],
      onSelectionChange,
      selectable: false,
      showLines: false,
      showIcons: false,
      animateExpand: false
    })

    expect(screen.getByText('Child B').closest('[data-tree-node-id]')).toHaveClass(
      'bg-sidebar-accent'
    )
    fireEvent.click(screen.getByText('Root'))
    expect(onSelectionChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'set missing' }))

    expect(() => render(<TreeView />)).not.toThrow()
    expect(() => render(<TreeNodeTrigger>orphan</TreeNodeTrigger>)).toThrow(
      'Tree components must be used within a TreeProvider'
    )
  })
})

describe('canvas drag payload', () => {
  function renderNode(canvasNoteId?: string) {
    render(
      <ExpandedTree draggable>
        <TreeView>
          <TreeNode nodeId="note-1" canvasNoteId={canvasNoteId}>
            <TreeNodeTrigger>
              <span>Note One</span>
            </TreeNodeTrigger>
          </TreeNode>
        </TreeView>
      </ExpandedTree>
    )
    return screen.getByText('Note One').closest('[draggable]') as HTMLElement
  }

  it('tags a note so the spatial canvas can card it on drop', () => {
    const node = renderNode('note-1')
    const transfer = dataTransfer()

    fireEvent.dragStart(node, { dataTransfer: transfer })

    expect(transfer.setData).toHaveBeenCalledWith(
      CANVAS_ITEM_DRAG_MIME,
      JSON.stringify({ entityType: 'note', entityId: 'note-1' })
    )
    // Chromium refuses a drop whose dropEffect is not permitted by
    // effectAllowed, and the canvas asks for 'copy'. Leaving this at the
    // tree's own 'move' silently kills the drop with no visible error.
    expect(transfer.effectAllowed).toBe('copyMove')
  })

  it('still carries the tree payload its own reordering needs', () => {
    const node = renderNode('note-1')
    const transfer = dataTransfer()

    fireEvent.dragStart(node, { dataTransfer: transfer })

    expect(transfer.setData).toHaveBeenCalledWith('application/x-memry-tree-node', 'note-1')
  })

  it('leaves a node with no canvas entity untouched', () => {
    const node = renderNode(undefined)
    const transfer = dataTransfer()

    fireEvent.dragStart(node, { dataTransfer: transfer })

    expect(transfer.setData).toHaveBeenCalledTimes(1)
    expect(transfer.setData).toHaveBeenCalledWith('application/x-memry-tree-node', 'note-1')
    expect(transfer.effectAllowed).toBe('move')
  })
})
