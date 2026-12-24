import { Fragment, type Node } from 'prosemirror-model'
import { Plugin, type Transaction } from 'prosemirror-state'
import { yUndoPluginKey, type ProsemirrorBinding, type YSyncProjection } from 'y-prosemirror'
import * as Y from 'yjs'
import {
  columnRanks,
  columnWitnesses,
  elementId,
  elements,
  inspectGrid,
  originalItemId,
  projectGrid,
  resolveOrder,
  rowWitnesses,
  TABLE_ORDER_ROOT,
  witnessGroups,
  type PhysicalRow,
  type TableAxis
} from './table-order-model'

interface Anchor {
  type: Y.XmlElement
  position: number
}

interface PositionRange {
  backing: number
  view: number
  size: number
}

function mapped(binding: ProsemirrorBinding, type: Y.XmlElement): Node | undefined {
  const node = binding.mapping.get(type)
  return Array.isArray(node) ? undefined : node
}

function physicalHeaderRows(rows: PhysicalRow[]): number {
  const firstBody = rows.findIndex(({ cells }) =>
    cells.some(({ type }) => type.nodeName !== 'tableHeader')
  )
  return firstBody < 0 ? rows.length : firstBody
}

function role(node: Node, name: string): Node {
  return node.type.name === name
    ? node
    : node.type.schema.nodes[name].create(node.attrs, node.content, node.marks)
}

function sameWidths(left: unknown, right: unknown): boolean {
  return (
    left === right ||
    (Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((width, i) => (width ?? 0) === (right[i] ?? 0)))
  )
}

function withWidths(node: Node, colwidth: unknown): Node {
  return node.type.create({ ...node.attrs, colwidth }, node.content, node.marks)
}

function mapTables(
  fragment: Fragment,
  start: number,
  map: (table: Node, pos: number, id?: string) => Node
): Fragment {
  const visit = (children: Fragment, pos: number, container?: Node): Fragment => {
    let changed = false
    const next: Node[] = []
    children.forEach((node, offset) => {
      const at = pos + offset
      const id: unknown = container?.type.name === 'blockContainer' ? container.attrs.id : undefined
      let projected = node
      if (node.type.name === 'table')
        projected = map(node, at, typeof id === 'string' ? id : undefined)
      else if (!node.isLeaf && !node.isTextblock)
        projected = node.copy(visit(node.content, at + 1, node))
      changed ||= projected !== node
      next.push(projected)
    })
    return changed ? Fragment.fromArray(next) : children
  }
  return visit(fragment, start)
}

export class TableOrderBinding implements YSyncProjection {
  readonly source: Y.Map<unknown>
  private anchors: Anchor[] = []
  private ranges: PositionRange[] = []
  private tables = new Map<string, Y.XmlElement>()
  private displayedWidths = new Map<Y.XmlElement, { logical: unknown; physical: unknown }>()
  private displayedRoles = new Map<Y.XmlElement, string>()

  constructor(private readonly doc: Y.Doc) {
    this.source = doc.getMap(TABLE_ORDER_ROOT)
  }

  historyPlugin(): Plugin {
    return new Plugin({
      view: (view) => {
        const undo: Y.UndoManager | undefined = yUndoPluginKey.getState(view.state)?.undoManager
        const restore = () => this.restoreWitnesses()
        undo?.addToScope(this.source)
        undo?.on('stack-item-popped', restore)
        return {
          destroy: () => {
            undo?.off('stack-item-popped', restore)
          }
        }
      }
    })
  }

  // A resurrected item gets a new ID. Publish its old identity without
  // replacing any axis entry still owned by an earlier undo stack item.
  private restoreWitnesses(): void {
    const candidates = new Set<string>()
    for (const [key, value] of this.source) {
      const match = /^(\d+:\d+)\/(rows|columns|headers|source)$/.exec(key)
      if (!match) continue
      const groups = witnessGroups(value)
      const understood =
        match[2] === 'source'
          ? typeof value === 'string' && /^\d+:\d+$/.test(value)
          : match[2] === 'headers'
            ? headerOverride(value) !== undefined
            : groups !== undefined
      if (!understood) continue
      candidates.add(match[1])
      for (const group of groups ?? []) {
        for (const witness of group) candidates.add(witness.split(':', 2).join(':'))
      }
    }
    const aliases = new Map<string, string>()
    for (const id of candidates) {
      const [client, clock] = id.split(':').map(Number)
      if (!Number.isSafeInteger(client) || client < 0 || !Number.isSafeInteger(clock) || clock < 0)
        continue
      const relative = new Y.RelativePosition(Y.createID(client, clock), null, null)
      const found = Y.createAbsolutePositionFromRelativePosition(relative, this.doc)?.type
      if (!(found instanceof Y.XmlElement)) continue
      const next = elementId(found)
      if (next !== id && !this.source.has(`${next}/source`)) {
        aliases.set(`${next}/source`, originalItemId(this.source, id))
      }
    }
    if (aliases.size)
      this.doc.transact(() => {
        for (const [key, id] of aliases) this.source.set(key, id)
      }, this)
  }

  toBacking(position: number): number {
    return this.translate(position, 'view', 'backing')
  }

  toView(position: number): number {
    return this.translate(position, 'backing', 'view')
  }

  private translate(position: number, from: 'view' | 'backing', to: 'view' | 'backing'): number {
    const range = this.ranges.find(
      (part) => position >= part[from] && position < part[from] + part.size
    )
    return range ? position - range[from] + range[to] : position
  }

  private remember(type: Y.XmlElement, view: number, backing: number, size: number): void {
    this.ranges.push({ view, backing, size })
    this.anchors.push({ type, position: view })
  }

  table(id: string): Y.XmlElement | undefined {
    return this.tables.get(id)
  }

  private identity = (type: Y.XmlElement) => originalItemId(this.source, elementId(type))

  key(table: Y.XmlElement, part: TableAxis | 'headers'): string {
    return `${this.identity(table)}/${part}`
  }

  witnesses(rows: PhysicalRow[], axis: TableAxis): string[][] | undefined {
    return axis === 'rows'
      ? rowWitnesses(rows, this.identity)
      : columnWitnesses(rows, this.identity)
  }

  order(table: Y.XmlElement, axis: TableAxis, witnesses: string[][]): number[] {
    return this.resolved(table, axis, witnesses).order
  }

  private resolved(table: Y.XmlElement, axis: TableAxis, witnesses: string[][]) {
    return resolveOrder(this.source.get(this.key(table, axis)), witnesses)
  }

  render(fragment: Fragment, binding: ProsemirrorBinding): Fragment {
    this.anchors = []
    this.ranges = []
    this.tables.clear()
    this.displayedWidths.clear()
    this.displayedRoles.clear()
    const types = new Map<Node, Y.XmlElement>()
    for (const [type, node] of binding.mapping) {
      if (
        type instanceof Y.XmlElement &&
        type.nodeName === 'table' &&
        node &&
        !Array.isArray(node)
      ) {
        types.set(node, type)
      }
    }
    if (!types.size) return fragment
    return mapTables(fragment, 0, (node, pos, id) => {
      const table = types.get(node)
      if (!table) return node
      if (id) this.tables.set(id, table)
      if (!this.source.size) return node
      return this.projectTable(binding, table, node, pos)
    })
  }

  private grid(table: Y.XmlElement) {
    const physical = inspectGrid(table)
    if (!physical) return undefined
    const columns = columnWitnesses(physical, this.identity)
    const rows = this.resolved(table, 'rows', rowWitnesses(physical, this.identity))
    const cols = columns && this.resolved(table, 'columns', columns)
    const ranks = cols && columnRanks(physical, cols.order)
    const logical = ranks
      ? projectGrid(physical, rows.order, ranks)
      : rows.order.map((index) => physical[index])
    return {
      physical,
      logical,
      rowOrder: rows.order,
      colOrder: ranks ? cols?.order : undefined,
      activeRows: rows.matched,
      activeColumns: Boolean(ranks && cols?.matched),
      headerOverride: headerOverride(this.source.get(this.key(table, 'headers')))
    }
  }

  private projectTable(
    binding: ProsemirrorBinding,
    table: Y.XmlElement,
    node: Node,
    pos: number
  ): Node {
    const grid = this.grid(table)
    if (
      !grid ||
      !(grid.activeRows || grid.activeColumns || grid.headerOverride) ||
      grid.physical.length !== node.childCount
    )
      return node
    const { physical, logical, rowOrder } = grid
    const offsets = new Map<Y.XmlElement, number>()
    let nextRow = pos + 1
    for (const row of physical) {
      const rowNode = mapped(binding, row.type)
      if (!rowNode || rowNode.childCount !== row.cells.length) return node
      offsets.set(row.type, nextRow)
      let nextCell = nextRow + 1
      for (const cell of row.cells) {
        const cellNode = mapped(binding, cell.type)
        if (!cellNode) return node
        offsets.set(cell.type, nextCell)
        nextCell += cellNode.nodeSize
      }
      nextRow += rowNode.nodeSize
    }
    const rowMoves = rowOrder.some((index, logicalIndex) => index !== logicalIndex)
    const headers = rowMoves ? physicalHeaderRows(physical) : 0
    const body = physical.slice(headers)
    const headerSlots = new Set<Y.XmlElement>()
    if (rowMoves) {
      body[0]?.cells.forEach((_, index) => {
        if (body.every((row) => row.cells[index]?.type.nodeName === 'tableHeader')) {
          physical.forEach((row) => {
            const cell = row.cells[index]
            if (cell) headerSlots.add(cell.type)
          })
        }
      })
    }
    const physicalHeader =
      rowOrder[0] !== 0 && logical.find((row) => row.type === physical[0]?.type)
    const widths = physicalHeader
      ? physicalHeader.cells.flatMap(({ type, span }) => {
          const value: unknown = mapped(binding, type)?.attrs.colwidth
          return Array.from({ length: span }, (_, i) => (Array.isArray(value) ? value[i] : 0))
        })
      : []
    const keepWidths =
      widths.some((width) => typeof width === 'number' && width > 0) &&
      widths.length === logical[0]?.cells.reduce((sum, { span }) => sum + span, 0)
    nextRow = pos + 1
    this.anchors.push({ type: table, position: pos })
    const projected = logical.map((row, index) => {
      const rowNode = mapped(binding, row.type)!
      const rowPosition = offsets.get(row.type)!
      this.anchors.push({ type: row.type, position: nextRow })
      this.ranges.push({ view: nextRow, backing: rowPosition, size: 1 })
      let nextCell = nextRow + 1
      let column = 0
      const cells = row.cells.map(({ type, span }, cellIndex) => {
        let cell = mapped(binding, type)!
        this.remember(type, nextCell, offsets.get(type)!, cell.nodeSize)
        nextCell += cell.nodeSize
        if (index === 0 && keepWidths) {
          const old: unknown = cell.attrs.colwidth
          const carried = widths.slice(column, column + span)
          if (!sameWidths(old, carried)) {
            this.displayedWidths.set(type, { physical: old, logical: carried })
            cell = withWidths(cell, carried)
          }
        }
        column += span
        const override = grid.headerOverride
        const header = override
          ? index < override[0] || cellIndex < override[1]
          : rowMoves
            ? index < headers || headerSlots.has(type)
            : cell.type.name === 'tableHeader'
        const name = header ? 'tableHeader' : 'tableCell'
        this.displayedRoles.set(type, name)
        return role(cell, name)
      })
      this.ranges.push({ view: nextCell, backing: rowPosition + rowNode.nodeSize - 1, size: 1 })
      nextRow += rowNode.nodeSize
      return rowNode.copy(Fragment.fromArray(cells))
    })
    return node.copy(Fragment.fromArray(projected))
  }

  track(tr: Transaction): void {
    if (!tr.docChanged) return
    this.anchors = this.anchors.flatMap(({ type, position }) => {
      const before = tr.before.nodeAt(position)
      const mappedStart = tr.mapping.mapResult(position + 1, 1)
      if (mappedStart.deletedAcross) return []
      const next = mappedStart.pos - 1
      const after = tr.doc.nodeAt(next)
      if (!before || !after || (before.type !== after.type && !(isCell(before) && isCell(after))))
        return []
      return [{ type, position: next }]
    })
  }

  write(doc: Node): Node {
    if (!this.source.size) return doc
    const byPosition = new Map(this.anchors.map(({ position, type }) => [position, type]))
    return doc.copy(
      mapTables(doc.content, 0, (node, pos, id) => {
        const table = byPosition.get(pos)
        if (table?.nodeName === 'table') return this.writeTable(table, node, pos, byPosition)
        const replaced = id && this.tables.get(id)
        if (!replaced) return node
        const layout = this.grid(replaced)
        if (!layout || !(layout.activeRows || layout.activeColumns || layout.headerOverride))
          return node
        // updateBlock can replace the table node even for a same-shape edit.
        // Preserve its logical slots; a different shape is a new physical grid.
        const restored = restoredAnchors(node, pos, layout.logical)
        if (restored) return this.writeTable(replaced, node, pos, restored)
        if (layout.activeRows) this.source.delete(this.key(replaced, 'rows'))
        if (layout.activeColumns) this.source.delete(this.key(replaced, 'columns'))
        if (layout.headerOverride) this.source.delete(this.key(replaced, 'headers'))
        return node
      })
    )
  }

  private writeTable(
    table: Y.XmlElement,
    node: Node,
    pos: number,
    anchors: Map<number, Y.XmlElement>
  ): Node {
    const rowKey = this.key(table, 'rows')
    const colKey = this.key(table, 'columns')
    const grid = this.grid(table)
    if (!grid) return node
    const sameShape = restoredAnchors(node, pos, grid.logical)
    const hasRoleChange =
      sameShape &&
      [...sameShape].some(([position, type]) => {
        const previous = this.displayedRoles.get(type)
        return previous !== undefined && previous !== node.nodeAt(position - pos - 1)?.type.name
      })
    // BlockNote implements a header toggle by replacing row/cell nodes even
    // though the grid has not changed. The logical slots still own their text.
    const positions = hasRoleChange && sameShape ? sameShape : anchors
    const logicalRows = bindChildren(table, node, pos, positions)
    let columnsChanged = false
    let rolesChanged = false
    const groupsByRow = logicalRows.logical.map((row) => {
      const existing = positions.get(row.pos) === row.type
      const cells = bindChildren(
        row.type,
        row.node,
        row.pos,
        positions,
        existing ? undefined : grid.colOrder && backingCellStarts(row.node, grid.colOrder)
      )
      columnsChanged ||= cells.changed && existing
      rolesChanged ||= cells.logical.some(({ type, node: cell }) => {
        const displayed = this.displayedRoles.get(type)
        return displayed !== undefined && displayed !== cell.type.name
      })
      row.node = row.node.copy(
        Fragment.fromArray(
          cells.physical.map(({ type, node: cell }) => {
            const width = this.displayedWidths.get(type)
            const physical =
              width && sameWidths(width.logical, cell.attrs.colwidth)
                ? withWidths(cell, width.physical)
                : cell
            return role(physical, type.nodeName)
          })
        )
      )
      return cells.logical.flatMap(({ type, node: cell }) => {
        const size = Math.min(Number(cell.attrs.colspan) || 1, 1000)
        const key = this.identity(type)
        return Array.from({ length: size }, (_, offset) => `${key}:${offset}`)
      })
    })
    if (rolesChanged && !columnsChanged && !logicalRows.changed) {
      this.source.set(this.key(table, 'headers'), headerCounts(node))
    }
    const backing = node.copy(Fragment.fromArray(logicalRows.physical.map((row) => row.node)))
    if (logicalRows.changed) {
      this.source.set(
        rowKey,
        logicalRows.logical.map(({ type }) => [this.identity(type)])
      )
    }
    if (columnsChanged) {
      const groups = groupsByRow[0]?.map((_, index) =>
        groupsByRow.flatMap((row) => row[index] ?? [])
      )
      if (groups) this.source.set(colKey, groups)
    }
    return backing
  }
}

function restoredAnchors(
  table: Node,
  pos: number,
  old: PhysicalRow[]
): Map<number, Y.XmlElement> | undefined {
  if (table.childCount !== old.length) return undefined
  const anchors = new Map<number, Y.XmlElement>()
  let rowPos = pos + 1
  for (const [index, row] of old.entries()) {
    const node = table.child(index)
    if (node.childCount !== row.cells.length) return undefined
    anchors.set(rowPos, row.type)
    let cellPos = rowPos + 1
    for (const [column, cell] of row.cells.entries()) {
      const next = node.child(column)
      if (next.attrs.colspan !== cell.span || next.attrs.rowspan !== 1) return undefined
      anchors.set(cellPos, cell.type)
      cellPos += next.nodeSize
    }
    rowPos += node.nodeSize
  }
  return anchors
}

function backingCellStarts(row: Node, columns: number[]): number[] | undefined {
  const physical: number[] = []
  let start = 0
  for (let index = 0; index < row.childCount; index++) {
    const span = Number(row.child(index).attrs.colspan) || 1
    const slot = columns[start]
    if (
      slot === undefined ||
      columns.slice(start, start + span).some((column, offset) => column !== slot + offset)
    )
      return undefined
    physical.push(slot)
    start += span
  }
  return start === columns.length ? physical : undefined
}

function headerOverride(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined
  const [rows, cols]: unknown[] = value
  return typeof rows === 'number' &&
    Number.isSafeInteger(rows) &&
    rows >= 0 &&
    typeof cols === 'number' &&
    Number.isSafeInteger(cols) &&
    cols >= 0
    ? [rows, cols]
    : undefined
}

function headerCounts(table: Node): [number, number] {
  let rows = 0
  let columns = 0
  const allRows: Node[] = []
  table.forEach((row) => allRows.push(row))
  for (const row of allRows) {
    let allHeaders = true
    row.forEach((cell) => {
      allHeaders &&= cell.type.name === 'tableHeader'
    })
    if (!allHeaders) break
    rows++
  }
  while (
    allRows.length > 0 &&
    allRows.every((row) => row.maybeChild(columns)?.type.name === 'tableHeader')
  )
    columns++
  return [rows, columns]
}

function isCell(node: Node): boolean {
  return node.type.name === 'tableHeader' || node.type.name === 'tableCell'
}

interface BoundNode {
  type: Y.XmlElement
  node: Node
  pos: number
}

// PM step maps identify surviving nodes even if their cells are equal. Delete
// exact backing items and append only truly new ones before the normal binding
// edits the contents. Sorting this temporary list never moves a Y item.
function bindChildren(
  parent: Y.XmlElement,
  node: Node,
  pos: number,
  anchors: Map<number, Y.XmlElement>,
  backingStarts?: number[]
): {
  logical: BoundNode[]
  physical: BoundNode[]
  changed: boolean
} {
  const original = elements(parent)
  const unused = new Set(original)
  const logical: BoundNode[] = []
  node.forEach((child, offset) => {
    const start = pos + 1 + offset
    const anchor = anchors.get(start)
    const type = anchor && unused.delete(anchor) ? anchor : new Y.XmlElement(child.type.name)
    logical.push({ type, node: child, pos: start })
  })
  const inserted = logical.flatMap(({ type }, index) =>
    type.doc === null ? [{ type, index }] : []
  )
  if (backingStarts) inserted.sort((a, b) => backingStarts[a.index] - backingStarts[b.index])
  if (inserted.length) parent.push(inserted.map(({ type }) => type))
  // While deleting in reverse, original indices are still valid.
  for (let index = original.length - 1; index >= 0; index--) {
    if (unused.has(original[index])) parent.delete(index, 1)
  }
  const rank = new Map(elements(parent).map((type, index) => [type, index]))
  return {
    logical,
    physical: logical.toSorted((a, b) => rank.get(a.type)! - rank.get(b.type)!),
    changed: inserted.length > 0 || unused.size > 0
  }
}
