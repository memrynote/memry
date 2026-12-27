/**
 * Row list rendering (flat or virtualized) and delete confirmation dialog for
 * the sidebar canvas tree.
 *
 * Extracted from `canvas-tree.tsx` so virtualization, row pinning, and dialog
 * markup stay cohesive and both files stay well below the 800-line ceiling.
 *
 * @module components/sidebar/canvas-tree/canvas-tree-list
 */

import * as React from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import type { SidebarItem } from '@/contexts/tabs/types'
import type { CanvasSummary } from '@/services/canvas-service'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { rowKeyOf, type CanvasTreeFolderNode, type CanvasTreeNode } from './canvas-tree-model'
import { CanvasRow } from './canvas-row'
import { CanvasFolderRow } from './canvas-folder-row'
import type { CanvasRowEdit } from './canvas-row-name-input'
import { CANVAS_ROW_INDENT_PX, type CanvasFolderOption } from './folder-options'

export const CANVAS_VIRTUALIZE_THRESHOLD = 40
const CANVAS_ROW_HEIGHT_PX = 32
const CANVAS_EMPTY_ROW_HEIGHT_PX = 24
const CANVAS_VIRTUAL_OVERSCAN = 6
const CANVAS_VIRTUAL_INITIAL_RECT: Rect = { width: 220, height: 320 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(CANVAS_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

// ============================================================================
// Delete confirmation
// ============================================================================

export interface ConfirmDialogProps {
  title: string
  body: string
  onConfirm: () => Promise<void>
  onCancel: () => void
}

export function CanvasConfirmDialog({
  title,
  body,
  onConfirm,
  onCancel
}: ConfirmDialogProps): React.JSX.Element {
  const { t } = useT('common')
  const [submitting, setSubmitting] = React.useState(false)

  return (
    <AlertDialog open onOpenChange={(open) => !open && !submitting && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {/*
          AlertDialogCancel/Action, never plain buttons. Radix's
          AlertDialogContent preventDefaults its own auto-focus and focuses
          `cancelRef` instead — a ref only AlertDialogCancel populates. A footer
          of plain buttons therefore opens with focus on `document.body`, which
          ends the keyboard delete path at its last step, and is why every other
          AlertDialog in this app is built this way.
        */}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel} disabled={submitting}>
            {t('button.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={submitting}
            onClick={() => {
              setSubmitting(true)
              void onConfirm()
            }}
          >
            {t('button.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ============================================================================
// Flat display rows
// ============================================================================

export type CanvasDisplayRow =
  | { kind: 'folder'; key: string; node: CanvasTreeFolderNode; isExpanded: boolean }
  | { kind: 'empty-folder'; key: string; folderPath: string; depth: number }
  | { kind: 'canvas'; key: string; canvas: CanvasSummary; depth: number }

export function buildCanvasDisplayRows(
  rows: readonly CanvasTreeNode[],
  effectiveExpanded: ReadonlySet<string>
): CanvasDisplayRow[] {
  const displayRows: CanvasDisplayRow[] = []
  for (const node of rows) {
    const key = rowKeyOf(node)
    if (node.kind === 'folder') {
      const isExpanded = effectiveExpanded.has(node.path)
      displayRows.push({ kind: 'folder', key, node, isExpanded })
      // An expanded folder holding nothing rendered as literally nothing, which
      // reads as a folder that failed to open. Insert one quiet row below it.
      if (isExpanded && node.children.length === 0) {
        displayRows.push({
          kind: 'empty-folder',
          key: `empty:${node.path}`,
          folderPath: node.path,
          depth: node.depth
        })
      }
      continue
    }
    displayRows.push({ kind: 'canvas', key, canvas: node.canvas, depth: node.depth })
  }
  return displayRows
}

// ============================================================================
// Row renderer + virtualized list
// ============================================================================

export interface CanvasTreeRowHandlers {
  editFor: (key: string) => CanvasRowEdit | null
  isNaming: boolean
  dropTarget: string | null
  folderOptions: CanvasFolderOption[]
  isActiveItem: (item: SidebarItem) => boolean
  onFolderDragStart: (event: React.DragEvent, target: CanvasTreeFolderNode) => void
  onFolderDragOver: (event: React.DragEvent, target: CanvasTreeFolderNode) => void
  onFolderDrop: (event: React.DragEvent, target: CanvasTreeFolderNode) => void
  onDragEnd: () => void
  onDragLeave: (event: React.DragEvent) => void
  onToggleFolder: (path: string) => void
  onNewCanvas: (path: string | null) => void
  onNewFolder: (parent: string | null) => void
  onSetFolderIcon: (target: CanvasTreeFolderNode, icon: string | null) => void
  onSetFolderIconColor: (target: CanvasTreeFolderNode, iconColor: string | null) => void
  onRenameFolder: (target: CanvasTreeFolderNode) => void
  onMoveFolder: (target: CanvasTreeFolderNode, parent: string | null) => void
  onDeleteFolder: (target: CanvasTreeFolderNode) => void
  onOpenCanvas: (target: CanvasSummary) => void
  onRenameCanvas: (target: CanvasSummary) => void
  onDuplicateCanvas: (target: CanvasSummary) => void
  onSetCanvasIcon: (target: CanvasSummary, icon: string | null) => void
  onSetCanvasIconColor: (target: CanvasSummary, iconColor: string | null) => void
  onMoveCanvas: (target: CanvasSummary, folder: string | null) => void
  onOpenCanvasExternal: (target: CanvasSummary) => void
  onRevealCanvasInFinder: (target: CanvasSummary) => void
  onDeleteCanvas: (target: CanvasSummary) => void
  onCanvasDragStart: (event: React.DragEvent, target: CanvasSummary) => void
}

interface CanvasTreeListLabels {
  folderEmptyHint: string
  newCanvasHere: string
  untitled: string
}

function renderDisplayRow(
  item: CanvasDisplayRow,
  handlers: CanvasTreeRowHandlers,
  labels: CanvasTreeListLabels,
  onOverlayOpenChange?: (rowKey: string, open: boolean) => void
): React.JSX.Element {
  if (item.kind === 'empty-folder') {
    return (
      <div
        data-testid="canvas-folder-empty"
        className="flex items-center gap-2 py-0.5"
        style={{
          paddingInlineStart: `${(item.depth + 1) * CANVAS_ROW_INDENT_PX + 8}px`
        }}
      >
        <span className="text-[11px] leading-3.5 text-muted-foreground">
          {labels.folderEmptyHint}
        </span>
        <button
          type="button"
          onClick={() => handlers.onNewCanvas(item.folderPath)}
          className="rounded-sm text-[11px] leading-3.5 font-medium text-sidebar-section-heading transition-colors text-start hover:text-sidebar-primary"
        >
          {labels.newCanvasHere}
        </button>
      </div>
    )
  }

  if (item.kind === 'folder') {
    return (
      <CanvasFolderRow
        rowKey={item.key}
        node={item.node}
        edit={handlers.editFor(item.key)}
        isNaming={handlers.isNaming}
        isExpanded={item.isExpanded}
        isDropTarget={handlers.dropTarget === item.node.path}
        onDragStart={handlers.onFolderDragStart}
        onDragEnd={handlers.onDragEnd}
        onDragOver={handlers.onFolderDragOver}
        onDragLeave={handlers.onDragLeave}
        onDrop={handlers.onFolderDrop}
        onToggle={handlers.onToggleFolder}
        onNewCanvas={handlers.onNewCanvas}
        onNewFolder={handlers.onNewFolder}
        onSetIcon={handlers.onSetFolderIcon}
        onSetIconColor={handlers.onSetFolderIconColor}
        onRename={handlers.onRenameFolder}
        folderOptions={handlers.folderOptions}
        onMove={handlers.onMoveFolder}
        onDelete={handlers.onDeleteFolder}
        onOverlayOpenChange={onOverlayOpenChange}
      />
    )
  }

  const canvas = item.canvas
  const sidebarItem: SidebarItem = {
    type: 'canvas',
    title: canvas.title || labels.untitled,
    path: `/canvas/${canvas.id}`,
    entityId: canvas.id
  }

  return (
    <CanvasRow
      rowKey={item.key}
      canvas={canvas}
      edit={handlers.editFor(item.key)}
      isNaming={handlers.isNaming}
      depth={item.depth}
      isActive={handlers.isActiveItem(sidebarItem)}
      folderOptions={handlers.folderOptions}
      onOpen={handlers.onOpenCanvas}
      onRename={handlers.onRenameCanvas}
      onDuplicate={handlers.onDuplicateCanvas}
      onSetIcon={handlers.onSetCanvasIcon}
      onSetIconColor={handlers.onSetCanvasIconColor}
      onMove={handlers.onMoveCanvas}
      onOpenExternal={handlers.onOpenCanvasExternal}
      onRevealInFinder={handlers.onRevealCanvasInFinder}
      onDelete={handlers.onDeleteCanvas}
      onDragStart={handlers.onCanvasDragStart}
      onDragEnd={handlers.onDragEnd}
      onOverlayOpenChange={onOverlayOpenChange}
    />
  )
}

export interface CanvasTreeListProps {
  displayRows: readonly CanvasDisplayRow[]
  editingRowKey: string | null
  scrollToKeyRef: React.RefObject<((key: string) => boolean) | null>
  handlers: CanvasTreeRowHandlers
}

function VirtualizedCanvasRows({
  displayRows,
  editingRowKey,
  scrollToKeyRef,
  handlers,
  labels
}: CanvasTreeListProps & { labels: CanvasTreeListLabels }): React.JSX.Element {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [pinnedRowKey, setPinnedRowKey] = React.useState<string | null>(null)
  const getScrollElement = React.useCallback(() => scrollRef.current, [])

  const handleOverlayOpenChange = React.useCallback((rowKey: string, open: boolean) => {
    setPinnedRowKey((current) => {
      if (open) return rowKey
      return current === rowKey ? null : current
    })
  }, [])

  const pinnedIndices = React.useMemo(() => {
    const pinned: number[] = []
    if (editingRowKey !== null) {
      const idx = displayRows.findIndex((row) => row.key === editingRowKey)
      if (idx !== -1) pinned.push(idx)
    }
    if (pinnedRowKey !== null && pinnedRowKey !== editingRowKey) {
      const idx = displayRows.findIndex((row) => row.key === pinnedRowKey)
      if (idx !== -1) pinned.push(idx)
    }
    return pinned
  }, [displayRows, editingRowKey, pinnedRowKey])

  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set(base)
      for (const idx of pinnedIndices) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [pinnedIndices]
  )

  const estimateRowSize = React.useCallback(
    (index: number) =>
      displayRows[index]?.kind === 'empty-folder'
        ? CANVAS_EMPTY_ROW_HEIGHT_PX
        : CANVAS_ROW_HEIGHT_PX,
    [displayRows]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey: (index) => displayRows[index]?.key ?? index,
    overscan: CANVAS_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: CANVAS_VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect,
    measureElement: (element, entry, instance) => {
      const measured = defaultMeasureElement(element, entry, instance)
      if (measured > 0) return measured
      const index = instance.indexFromElement(element)
      return estimateRowSize(index)
    }
  })

  React.useEffect(() => {
    scrollToKeyRef.current = (key: string): boolean => {
      const index = displayRows.findIndex((row) => row.key === key)
      if (index === -1) return false
      virtualizer.scrollToIndex(index, { align: 'auto' })
      return true
    }
    return () => {
      scrollToKeyRef.current = null
    }
  }, [displayRows, scrollToKeyRef, virtualizer])

  return (
    <div
      ref={scrollRef}
      data-testid="canvas-tree-virtual-scroll"
      className="max-h-[40vh] overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
    >
      <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const item = displayRows[virtualRow.index]
          if (!item) return null
          return (
            <div
              key={item.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 start-0 end-0"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              {renderDisplayRow(item, handlers, labels, handleOverlayOpenChange)}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function CanvasTreeList(props: CanvasTreeListProps): React.JSX.Element {
  const { t } = useT('common')
  const labels = React.useMemo<CanvasTreeListLabels>(
    () => ({
      folderEmptyHint: t('canvas.folderEmptyHint'),
      newCanvasHere: t('canvas.actions.newCanvasHere'),
      untitled: t('canvas.untitled')
    }),
    [t]
  )

  if (props.displayRows.length > CANVAS_VIRTUALIZE_THRESHOLD) {
    return <VirtualizedCanvasRows {...props} labels={labels} />
  }

  return (
    <>
      {props.displayRows.map((item) => (
        <React.Fragment key={item.key}>
          {renderDisplayRow(item, props.handlers, labels)}
        </React.Fragment>
      ))}
    </>
  )
}
