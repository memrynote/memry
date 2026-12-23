import type { Node as PMNode } from '@tiptap/pm/model'
import { Selection } from '@tiptap/pm/state'
import { TableMap, cellAround } from '@tiptap/pm/tables'
import type { EditorView } from '@tiptap/pm/view'
import { ySyncPluginKey } from 'y-prosemirror'

import { canMoveTableLine, moveTableLine } from './move-table-line'
import type { TableAxis } from './table-bulk-edit'
import { TableOrderBinding } from './table-order-binding'
import { canMakeTableHeader, type TableMarkdownWriter } from './table-reorder-header'

export interface TableReorderSource {
  blockId: string
  axis: TableAxis
  from: number
  end: number
  cell: HTMLTableCellElement
  table: PMNode
  permitsHeaderChange: (to: number) => boolean
}

export function hasLogicalTableOrder(view: EditorView | undefined): view is EditorView {
  return Boolean(
    view?.editable &&
    ySyncPluginKey.getState(view.state)?.binding?.projection instanceof TableOrderBinding
  )
}

export function tableReorderSource(
  view: EditorView,
  cell: HTMLTableCellElement,
  axis: TableAxis,
  writer: TableMarkdownWriter
): TableReorderSource | null {
  if (!hasLogicalTableOrder(view) || !view.dom.contains(cell)) return null
  const { doc } = view.state
  const $cell = cellAround(doc.resolve(view.posAtDOM(cell, 0)))
  if (!$cell) return null
  const container = $cell.node(-2)
  const blockId: unknown = container.attrs.id
  if (typeof blockId !== 'string' || !blockId) return null
  const table = $cell.node(-1)
  const rect = TableMap.get(table).findCell($cell.pos - $cell.start(-1))
  const [from, end] = axis === 'row' ? [rect.top, rect.bottom] : [rect.left, rect.right]
  const headed = table.firstChild?.children.some(
    (child) => child.type.spec.tableRole === 'header_cell'
  )
  return {
    blockId,
    axis,
    from,
    end,
    cell,
    table,
    permitsHeaderChange: (to) => {
      if (axis !== 'row' || !headed || (from !== 0 && to !== 0)) return true
      return canMakeTableHeader(writer, container, doc, from === 0 ? 1 : from)
    }
  }
}

function splitsSpan(map: TableMap, axis: TableAxis, seam: number): boolean {
  const rows = axis === 'row'
  if (seam <= 0 || seam >= (rows ? map.height : map.width)) return false
  const stride = rows ? map.width : 1
  for (let across = 0; across < (rows ? map.width : map.height); across++) {
    const index = rows ? seam * map.width + across : across * map.width + seam
    if (map.map[index] === map.map[index - stride]) return true
  }
  return false
}

export function currentSourceCell(view: EditorView, source: TableReorderSource) {
  if (!hasLogicalTableOrder(view) || !view.dom.contains(source.cell)) return null
  const { doc } = view.state
  const cell = cellAround(doc.resolve(view.posAtDOM(source.cell, 0)))
  return cell?.node(-1) === source.table ? cell : null
}

export function canReorderTableLine(
  view: EditorView,
  source: TableReorderSource,
  to: number
): boolean {
  if (!currentSourceCell(view, source)) return false
  const { axis, from, table, blockId, permitsHeaderChange } = source
  const map = TableMap.get(table)
  // One handle is one line, not the group that ProseMirror moves when the source spans lines.
  return (
    from !== to &&
    to >= 0 &&
    to < (axis === 'row' ? map.height : map.width) &&
    !splitsSpan(map, axis, from) &&
    !splitsSpan(map, axis, from + 1) &&
    !splitsSpan(map, axis, to + (from < to ? 1 : 0)) &&
    permitsHeaderChange(to) &&
    canMoveTableLine({ prosemirrorView: view }, { blockId, axis, from, to })
  )
}

export function adjacentTableReorderTarget(
  view: EditorView,
  source: TableReorderSource,
  direction: -1 | 1
) {
  const map = TableMap.get(source.table)
  const count = source.axis === 'row' ? map.height : map.width
  for (let to = source.from + direction; to >= 0 && to < count; to += direction) {
    if (canReorderTableLine(view, source, to)) return to
  }
  return null
}

export function reorderTableLine(
  view: EditorView,
  source: TableReorderSource,
  to: number
): boolean {
  if (!canReorderTableLine(view, source, to)) return false
  const $cell = currentSourceCell(view, source)
  if (!$cell) return false
  const tableStart = $cell.start(-1)
  const original = TableMap.get(source.table).findCell($cell.pos - tableStart)
  const { blockId, axis, from } = source
  if (!moveTableLine({ prosemirrorView: view }, { blockId, axis, from, to })) return false

  const { state } = view
  const table = state.doc.nodeAt(tableStart - 1)
  if (table?.type.spec.tableRole === 'table') {
    const row = axis === 'row' ? to : original.top
    const column = axis === 'column' ? to : original.left
    const map = TableMap.get(table)
    const movedCell = map.map[row * map.width + column]
    view.dispatch(
      state.tr.setSelection(Selection.near(state.doc.resolve(tableStart + movedCell + 1)))
    )
  }
  view.focus()
  return true
}
