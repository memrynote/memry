import * as Y from 'yjs'

export const TABLE_ORDER_ROOT = 'tableOrderV1'
export type TableAxis = 'rows' | 'columns'

export function elementId(element: Y.XmlElement): string {
  const id = Y.createRelativePositionFromTypeIndex(element, 0).type
  if (!id) throw new Error('Table order requires an attached Y element')
  return `${id.client}:${id.clock}`
}

export function originalItemId(source: Y.Map<unknown>, id: string): string {
  const original = source.get(`${id}/source`)
  return typeof original === 'string' && /^\d+:\d+$/.test(original) ? original : id
}

export function elements(parent: Y.XmlFragment): Y.XmlElement[] {
  return parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement)
}

function cellSpan(cell: Y.XmlElement, attr: 'colspan' | 'rowspan'): number {
  const value = Number(cell.getAttribute(attr) ?? 1)
  return Number.isSafeInteger(value) ? Math.max(1, value) : 1
}

export interface CellSlot {
  type: Y.XmlElement
  start: number
  span: number
}

export interface PhysicalRow {
  type: Y.XmlElement
  cells: CellSlot[]
}

export function inspectGrid(table: Y.XmlElement): PhysicalRow[] | undefined {
  const rows = elements(table).map((type) => {
    let start = 0
    const cells = elements(type).map((cell) => {
      const width = cellSpan(cell, 'colspan')
      const item = { type: cell, start, span: width }
      start += width
      return item
    })
    return { type, cells }
  })
  if (
    rows.some(({ cells }) =>
      cells.some(({ type, span: width }) => cellSpan(type, 'rowspan') !== 1 || width > 1000)
    )
  )
    return undefined
  return rows
}

export function rowWitnesses(rows: PhysicalRow[], key = elementId): string[][] {
  return rows.map(({ type }) => [key(type)])
}

export function columnWitnesses(rows: PhysicalRow[], id = elementId): string[][] | undefined {
  const columns: string[][] = []
  let width: number | undefined
  for (const row of rows) {
    let rowWidth = 0
    for (const cell of row.cells) {
      const key = id(cell.type)
      for (let offset = 0; offset < cell.span; offset++) {
        ;(columns[cell.start + offset] ??= []).push(`${key}:${offset}`)
      }
      rowWidth += cell.span
    }
    if (width !== undefined && width !== rowWidth) return undefined
    width = rowWidth
  }
  return columns
}

export function witnessGroups(value: unknown): string[][] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined
  const valid = value.every(
    (item: unknown): item is string[] =>
      Array.isArray(item) &&
      item.length > 0 &&
      item.every((key: unknown) => typeof key === 'string' && /^\d+:\d+(?::\d+)?$/.test(key))
  )
  return valid ? value : undefined
}

export function resolveOrder(
  value: unknown,
  witnesses: string[][]
): { order: number[]; matched: boolean } {
  const index = new Map(witnesses.flatMap((group, i) => group.map((key) => [key, i] as const)))
  const found = new Set<number>()
  for (const group of witnessGroups(value) ?? []) {
    const surviving = new Set(
      group.flatMap((key) => {
        const physical = index.get(key)
        return physical === undefined ? [] : [physical]
      })
    )
    if (surviving.size === 1) for (const item of surviving) found.add(item)
  }
  const matched = found.size > 0
  witnesses.forEach((_, i) => found.add(i))
  return { order: [...found], matched }
}

export function columnRanks(rows: PhysicalRow[], order: number[]): number[] | undefined {
  const ranks: number[] = []
  order.forEach((physical, logical) => {
    ranks[physical] = logical
  })
  for (const { cells } of rows) {
    for (const { start, span } of cells) {
      for (let offset = 1; offset < span; offset++) {
        if (ranks[start + offset] !== ranks[start] + offset) return undefined
      }
    }
  }
  return ranks
}

export function projectGrid(
  rows: PhysicalRow[],
  rowOrder: number[],
  ranks: number[]
): PhysicalRow[] {
  return rowOrder.map((physical) => ({
    ...rows[physical],
    cells: rows[physical].cells.toSorted((a, b) => ranks[a.start] - ranks[b.start])
  }))
}

export function planMove(
  order: number[],
  from: number,
  to: number,
  count: number
): number[] | undefined {
  if (
    ![from, to, count].every(Number.isSafeInteger) ||
    count < 1 ||
    from < 0 ||
    from + count > order.length ||
    to < 0 ||
    to > order.length - count ||
    from === to
  )
    return undefined
  const moved = [...order]
  moved.splice(to, 0, ...moved.splice(from, count))
  return moved
}
