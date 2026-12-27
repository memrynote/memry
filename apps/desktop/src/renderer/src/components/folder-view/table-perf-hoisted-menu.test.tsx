import type React from 'react'
import { cloneElement, isValidElement } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ColumnConfig, NoteWithProperties } from '@memry/contracts/folder-view-api'
import * as ExpressionEvaluator from '@/lib/expression-evaluator'
import { FolderTableView } from './folder-table-view'
import { GroupedTable } from './grouped-table'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params
        ? `${key.split('.').at(-1) ?? key}(${JSON.stringify(params)})`
        : (key.split('.').at(-1) ?? key)
  })
}))

vi.mock('@/hooks/use-property-options', () => ({
  usePropertyOptions: () => ({ options: [], categories: {}, statusOptions: [] })
}))

vi.mock('@/hooks/use-tab-scroll-restore', () => ({
  useTabScrollRestore: () => undefined
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 40,
        size: 40
      })),
    getTotalSize: () => count * 40,
    measureElement: vi.fn(),
    scrollToIndex: vi.fn()
  })
}))

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  closestCenter: vi.fn(),
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn(() => [])
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  arrayMove: <T,>(items: T[]) => items,
  horizontalListSortingStrategy: vi.fn(),
  sortableKeyboardCoordinates: vi.fn()
}))

vi.mock('@dnd-kit/modifiers', () => ({
  restrictToHorizontalAxis: vi.fn()
}))

vi.mock('./sortable-column-header', () => ({
  SortableColumnHeader: ({ header }: any) => (
    <th data-testid={`header-${header.column.id}`}>{String(header.column.columnDef.header)}</th>
  )
}))

const menuHooks = vi.hoisted(() => ({
  triggerHandler: undefined as ((e: React.MouseEvent) => void) | undefined,
  closeAutoFocusHandler: undefined as ((e: Event) => void) | undefined
}))

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({
    children,
    onContextMenu
  }: {
    children: React.ReactNode
    onContextMenu?: (e: React.MouseEvent) => void
  }) => {
    menuHooks.triggerHandler = onContextMenu
    if (isValidElement<{ onContextMenu?: (e: React.MouseEvent) => void }>(children)) {
      const existing = children.props.onContextMenu
      return cloneElement(children, {
        onContextMenu: (e: React.MouseEvent) => {
          onContextMenu?.(e)
          existing?.(e)
        }
      })
    }
    return <>{children}</>
  },
  ContextMenuContent: ({
    children,
    onCloseAutoFocus
  }: {
    children: React.ReactNode
    onCloseAutoFocus?: (e: Event) => void
  }) => {
    menuHooks.closeAutoFocusHandler = onCloseAutoFocus
    return <div data-testid="context-menu">{children}</div>
  },
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuShortcut: ({ children }: { children: React.ReactNode }) => <span>{children}</span>
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="icon-dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>
}))

vi.mock('@/components/note/note-title/EmojiPicker', () => ({
  EmojiPicker: ({
    onSelect,
    currentIcon
  }: {
    onSelect: (icon: string) => void
    currentIcon?: string | null
  }) => (
    <div data-testid="emoji-picker" data-current-icon={currentIcon ?? ''}>
      <button type="button" onClick={() => onSelect('🚀')}>
        pick-rocket
      </button>
    </div>
  )
}))

function makeNotes(count: number): NoteWithProperties[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `note-${i}`,
    path: `Work/note-${i}.md`,
    title: `Note ${i}`,
    emoji: i % 2 === 0 ? '📝' : null,
    folder: 'Work',
    tags: ['work'],
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-02T00:00:00.000Z',
    wordCount: 100 + i,
    properties: {
      status: i % 2 === 0 ? 'Open' : 'Done',
      price: i + 1,
      qty: 2
    }
  }))
}

const columns: ColumnConfig[] = [
  { id: 'title', width: 220 },
  { id: 'formula.total', width: 120 },
  { id: 'formula.broken', width: 120 }
]

describe('Hoisted table context menu & single-eval formula cells', () => {
  afterEach(() => {
    menuHooks.triggerHandler = undefined
    menuHooks.closeAutoFocusHandler = undefined
    vi.restoreAllMocks()
  })

  it.each([
    ['FolderTableView', FolderTableView],
    ['GroupedTable', GroupedTable]
  ] as const)(
    '%s mounts exactly one RowContextMenu across 25 rows, routes right-click and Shift+F10, restores focus, and cleans up dialog when row disappears',
    async (_label, TableComponent) => {
      const notes = makeNotes(25)
      const onDelete = vi.fn()
      const onSetIcon = vi.fn()

      const { container, rerender } = render(
        <TableComponent
          notes={notes}
          columns={columns}
          formulas={{ total: 'price * qty', broken: '1 +' }}
          onDelete={onDelete}
          onSetIcon={onSetIcon}
        />
      )

      // Exactly ONE hoisted context menu for all 25 rows
      expect(screen.getAllByTestId('context-menu')).toHaveLength(1)

      // Right-clicking row 12 targets note-12
      const row12 = container.querySelector('tr[data-row-id="note-12"]') as HTMLElement
      expect(row12).not.toBeNull()
      fireEvent.contextMenu(row12)
      fireEvent.click(screen.getByText('delete2'))
      expect(onDelete).toHaveBeenCalledWith(['note-12'])

      // Right-clicking the table header suppresses the context menu
      const headerCell = screen.getByTestId('header-title')
      const headerCtxEvent = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2
      })
      headerCell.dispatchEvent(headerCtxEvent)
      expect(headerCtxEvent.defaultPrevented).toBe(true)

      // Right-clicking empty grid container with mouse button 2 suppresses the menu
      const grid = screen.getByRole('grid')
      const emptyCtxEvent = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2
      })
      grid.dispatchEvent(emptyCtxEvent)
      expect(emptyCtxEvent.defaultPrevented).toBe(true)

      // Keyboard navigation + Shift+F10 opens context menu targeting the focused row
      grid.focus()
      fireEvent.keyDown(grid, { key: 'ArrowDown' }) // focuses note-0
      fireEvent.keyDown(grid, { key: 'ArrowDown' }) // focuses note-1
      fireEvent.keyDown(grid, { key: 'F10', shiftKey: true })
      fireEvent.click(screen.getByText('delete2'))
      expect(onDelete).toHaveBeenLastCalledWith(['note-1'])

      // Focus returns to grid on menu dismiss when focus dropped to body
      grid.blur()
      expect(document.activeElement).toBe(document.body)
      menuHooks.closeAutoFocusHandler?.(new Event('closeAutoFocus'))
      expect(document.activeElement).toBe(grid)

      // Open Set Icon dialog for note-4, then remove note-4 -> dialog closes cleanly
      const row4 = container.querySelector('tr[data-row-id="note-4"]') as HTMLElement
      fireEvent.contextMenu(row4)
      fireEvent.click(screen.getByText('setIcon'))
      expect(await screen.findByTestId('icon-dialog')).toBeInTheDocument()

      // Closing menu while opening icon picker must not steal focus back to grid
      grid.blur()
      menuHooks.closeAutoFocusHandler?.(new Event('closeAutoFocus'))
      expect(document.activeElement).not.toBe(grid)

      // Target row disappears from notes -> icon picker dialog must immediately close
      const withoutNote4 = notes.filter((n) => n.id !== 'note-4')
      rerender(
        <TableComponent
          notes={withoutNote4}
          columns={columns}
          formulas={{ total: 'price * qty', broken: '1 +' }}
          onDelete={onDelete}
          onSetIcon={onSetIcon}
        />
      )
      expect(screen.queryByTestId('icon-dialog')).toBeNull()
      // And no single-row delete action remains clickable for a disappeared note
      expect(screen.queryByText('delete2')).toBeNull()
    }
  )

  it('suppresses context menu on GroupedTable group header rows while targeting leaf rows', () => {
    const notes = makeNotes(6)
    const onDelete = vi.fn()

    const { container } = render(
      <GroupedTable
        notes={notes}
        columns={columns}
        groupBy={{ property: 'status' }}
        onDelete={onDelete}
      />
    )

    expect(screen.getAllByTestId('context-menu')).toHaveLength(1)

    // Group header row has no data-row-id -> contextmenu is prevented
    const openGroupHeader = screen.getByText('Open').closest('tr') as HTMLElement
    const groupCtxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2
    })
    openGroupHeader.dispatchEvent(groupCtxEvent)
    expect(groupCtxEvent.defaultPrevented).toBe(true)

    // Leaf row inside group still routes cleanly
    const leafRow = container.querySelector('tr[data-row-id="note-2"]') as HTMLElement
    fireEvent.contextMenu(leafRow)
    fireEvent.click(screen.getByText('delete2'))
    expect(onDelete).toHaveBeenCalledWith(['note-2'])
  })

  it.each([
    ['FolderTableView', FolderTableView],
    ['GroupedTable', GroupedTable]
  ] as const)(
    '%s evaluates each formula cell once per row (no duplicate accessorFn + cell evaluation)',
    (_label, TableComponent) => {
      const spy = vi.spyOn(ExpressionEvaluator, 'evaluateFormula')
      const notes = makeNotes(5)

      render(
        <TableComponent
          notes={notes}
          columns={[
            { id: 'title', width: 200 },
            { id: 'formula.total', width: 100 }
          ]}
          formulas={{ total: 'price * qty' }}
        />
      )

      // 5 rows * 1 formula column = 5 evaluations total (previously 10)
      expect(spy).toHaveBeenCalledTimes(5)
      // Verify computed values actually rendered
      expect(screen.getByText('2')).toBeInTheDocument()
      expect(screen.getByText('10')).toBeInTheDocument()
    }
  )
})
