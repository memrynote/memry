import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { ySyncPluginKey, yUndoPluginKey, type ProsemirrorBinding } from 'y-prosemirror'
import type { UndoManager } from 'yjs'
import { TableOrderBinding } from './table-order-binding'
import { columnRanks, inspectGrid, planMove } from './table-order-model'
import type { TableAxis } from './table-bulk-edit'

/** All coordinates are logical; `to` is the new start after removing `count` items. */
export interface TableLineMove {
  blockId: string
  axis: TableAxis
  from: number
  to: number
  count?: number
}

type Editor = { prosemirrorView: EditorView }

type Move = () => void

function prepare(editor: Editor, move: TableLineMove): Move | undefined {
  const { prosemirrorView: view } = editor
  if (!view.editable) return undefined
  const sync = ySyncPluginKey.getState(view.state)
  if (!sync) return plainMove(view, move)
  const binding: ProsemirrorBinding | undefined = sync.binding
  const projection = binding?.projection
  if (!(projection instanceof TableOrderBinding)) return undefined
  const table = projection.table(move.blockId)
  const rows = table && inspectGrid(table)
  if (!table || !rows) return undefined
  const axis = move.axis === 'row' ? 'rows' : 'columns'
  const witnesses = projection.witnesses(rows, axis)
  if (!witnesses) return undefined
  const resolved = projection.order(table, axis, witnesses)
  const order =
    axis === 'columns' && !columnRanks(rows, resolved)
      ? witnesses.map((_, index) => index)
      : resolved
  const next = planMove(order, move.from, move.to, move.count ?? 1)
  if (!next || (axis === 'columns' && !columnRanks(rows, next))) return undefined
  const undo: UndoManager | undefined = yUndoPluginKey.getState(view.state)?.undoManager
  const doc = table.doc
  if (!doc || !undo) return undefined
  return () => {
    undo.stopCapturing()
    doc.transact(() => {
      projection.source.set(
        projection.key(table, axis),
        next.map((index) => witnesses[index])
      )
    }, ySyncPluginKey)
    undo.stopCapturing()
  }
}

export function canMoveTableLine(editor: Editor, move: TableLineMove): boolean {
  return prepare(editor, move) !== undefined
}

export function moveTableLine(editor: Editor, move: TableLineMove): boolean {
  const apply = prepare(editor, move)
  if (!apply) return false
  apply()
  return true
}

function plainMove(view: EditorView, move: TableLineMove): Move | undefined {
  let table: Node | undefined
  let at = -1
  view.state.doc.descendants((node, pos) => {
    if (
      node.type.name === 'blockContainer' &&
      node.attrs.id === move.blockId &&
      node.firstChild?.type.name === 'table'
    ) {
      table = node.firstChild
      at = pos + 1
      return false
    }
    return table === undefined
  })
  if (!table) return undefined
  const rows: Node[] = []
  const grid: { node: Node; start: number; span: number }[][] = []
  table.forEach((row) => {
    rows.push(row)
    let start = 0
    const cells: (typeof grid)[number] = []
    row.forEach((node) => {
      const span = Number(node.attrs.colspan) || 1
      cells.push({ node, start, span })
      start += span
    })
    grid.push(cells)
  })
  if (grid.some((row) => row.some(({ node }) => Number(node.attrs.rowspan) > 1))) return undefined
  const width = grid[0]?.reduce((total, { span }) => total + span, 0) ?? 0
  const order = Array.from({ length: move.axis === 'row' ? rows.length : width }, (_, i) => i)
  const next = planMove(order, move.from, move.to, move.count ?? 1)
  if (!next) return undefined
  const rank = new Map(next.map((physical, logical) => [physical, logical]))
  let projected: Node[]
  if (move.axis === 'row') {
    const isHeader = (row: Node) => allCells(row, (cell) => cell.type.name === 'tableHeader')
    const headerCols =
      grid[0]?.map((_, col) =>
        rows.every((row) => row.maybeChild(col)?.type.name === 'tableHeader')
      ) ?? []
    projected = next.map((physical, index) => {
      const cells: Node[] = []
      rows[physical].forEach((cell, _offset, col) => {
        const name = isHeader(rows[index]) || headerCols[col] ? 'tableHeader' : 'tableCell'
        cells.push(
          cell.type.name === name
            ? cell
            : cell.type.schema.nodes[name].create(cell.attrs, cell.content, cell.marks)
        )
      })
      return rows[physical].copy(Fragment.fromArray(cells))
    })
  } else {
    for (const row of grid) {
      if (row.reduce((total, { span }) => total + span, 0) !== width) return undefined
      for (const { start, span } of row) {
        for (let offset = 1; offset < span; offset++) {
          if (rank.get(start + offset) !== rank.get(start)! + offset) return undefined
        }
      }
    }
    projected = rows.map((row, index) =>
      row.copy(
        Fragment.fromArray(
          grid[index]
            .toSorted((a, b) => rank.get(a.start)! - rank.get(b.start)!)
            .map(({ node }) => node)
        )
      )
    )
  }
  const tr = closeHistory(
    view.state.tr.replaceWith(at, at + table.nodeSize, table.copy(Fragment.fromArray(projected)))
  )
  return () => {
    view.dispatch(tr)
    // Don't group subsequent typing into the reorder's undo event.
    view.dispatch(closeHistory(view.state.tr))
  }
}

function allCells(row: Node, predicate: (node: Node) => boolean): boolean {
  for (let col = 0; col < row.childCount; col++) if (!predicate(row.child(col))) return false
  return true
}
