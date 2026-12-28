import type { Selection } from '@tiptap/pm/state'

export const CELL_SELECTOR = '[data-content-type="table"] td, [data-content-type="table"] th'

/**
 * `@blocknote/core/dist/style.css`:
 * `.bn-editor [data-content-type=table] th, td { border: 1px solid #ddd }`.
 * The table is `border-collapse: collapse`, so this 1px line is the whole
 * border between two cells and the bar has to cover it, not sit beside it.
 */
const CELL_BORDER = 1

/**
 * Resting bar thickness. Matching the border's own 1px was tried and rejected
 * as too faint to find; the nub is a control, so it reads as a thickening of
 * the line rather than as the line. Kept in step with `base.css`.
 */
export const BAR_THICKNESS = 3

/**
 * How much of a border segment the resting nub covers, centred on it. Clamped
 * to the segment so a short row or a narrow column never grows a bar longer
 * than the line it sits on.
 */
const BAR_LENGTH = 18

type HandleKind = 'row' | 'column' | 'cell'

interface HandleBar {
  key: string
  kind: HandleKind
  orientation: 'vertical' | 'horizontal'
  /** Offset from the wrapper's inline-start padding edge, table content px. */
  inlineStart: number
  /** Offset from the wrapper's block-start padding edge, table content px. */
  blockStart: number
  /** How much of the border line the bar covers. */
  length: number
  /** Seam identity. -1 where the axis does not apply (a row bar has no column). */
  rowIndex: number
  colIndex: number
}

export interface Geometry {
  wrapper: HTMLElement
  /** The one cell all three bars are placed from — the menus' target. */
  cell: HTMLTableCellElement
  bars: HandleBar[]
}

/** The caret's cell, as a box in its wrapper's content coordinates. */
export interface FocusRing {
  wrapper: HTMLElement
  cell: HTMLTableCellElement
  inlineStart: number
  blockStart: number
  inlineSize: number
  blockSize: number
  rowIndex: number
  colIndex: number
}

/**
 * Document position of the enclosing `tableCell` or `tableHeader` node for
 * `selection`, or null when the caret is outside any table. O(depth) with zero
 * DOM calls.
 */
export function findTableCellPos(selection: Selection): number | null {
  const { $from } = selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name
    if (name === 'tableCell' || name === 'tableHeader') {
      return $from.before(depth)
    }
  }
  return null
}

/** Shallow value equality for two measured focus rings. */
export function sameFocusRing(a: FocusRing | null, b: FocusRing | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.wrapper === b.wrapper &&
    a.cell === b.cell &&
    a.inlineStart === b.inlineStart &&
    a.blockStart === b.blockStart &&
    a.inlineSize === b.inlineSize &&
    a.blockSize === b.blockSize &&
    a.rowIndex === b.rowIndex &&
    a.colIndex === b.colIndex
  )
}

/**
 * Maps viewport rects into one wrapper's content coordinates.
 *
 * Logical, not left/top, so an RTL table needs no second code path: Chromium
 * reports RTL scroll as <= 0 with 0 at the inline-start (right) edge, so the
 * magnitude is the logical scroll distance in both directions.
 */
export function wrapperCoords(wrapper: HTMLElement): {
  inlineStartOf: (rect: DOMRect) => number
  blockStartOf: (rect: DOMRect) => number
} {
  const wrapperRect = wrapper.getBoundingClientRect()
  const scrollInline = Math.abs(wrapper.scrollLeft)
  const scrollBlock = wrapper.scrollTop
  const rtl = getComputedStyle(wrapper).direction === 'rtl'
  return {
    inlineStartOf: (rect) =>
      (rtl ? wrapperRect.right - rect.right : rect.left - wrapperRect.left) + scrollInline,
    blockStartOf: (rect) => rect.top - wrapperRect.top + scrollBlock
  }
}

/** A cell's seam identity inside its table, or null if it has none. */
export function locate(
  cell: HTMLTableCellElement
): { wrapper: HTMLElement; table: HTMLTableElement; rowIndex: number; colIndex: number } | null {
  const wrapper = cell.closest<HTMLElement>('.tableWrapper')
  const table = cell.closest('table')
  const row = cell.closest('tr')
  if (!wrapper || !table || !row) return null
  return { wrapper, table, rowIndex: row.rowIndex, colIndex: cell.cellIndex }
}

/**
 * The ring drawn over the cell the caret is in.
 *
 * Drawn rather than set as an attribute on the `<td>`: ProseMirror's DOM
 * observer treats an attribute it did not write as a mutation, marks the cell
 * dirty and redraws it, which takes the attribute straight back off. The
 * wrapper is outside prosemirror-tables' `ignoreMutation` boundary, so a box
 * painted there is invisible to it — the same reason the bars live there.
 */
export function measureFocus(cell: HTMLTableCellElement): FocusRing | null {
  const seam = locate(cell)
  if (!seam) return null

  const { inlineStartOf, blockStartOf } = wrapperCoords(seam.wrapper)
  const rect = cell.getBoundingClientRect()
  return {
    wrapper: seam.wrapper,
    cell,
    inlineStart: inlineStartOf(rect),
    blockStart: blockStartOf(rect),
    inlineSize: rect.width,
    blockSize: rect.height,
    rowIndex: seam.rowIndex,
    colIndex: seam.colIndex
  }
}

/** Centre a bar on the border line that STARTS at `edge`. */
const onLineFrom = (edge: number): number => edge - (BAR_THICKNESS - CELL_BORDER) / 2
/** Centre a bar on the border line that ENDS at `edge`. */
const onLineTo = (edge: number): number => onLineFrom(edge - CELL_BORDER)

/** The nub's own extent, and where it starts, for a segment of `span`. */
const nub = (segmentStart: number, span: number): { start: number; length: number } => {
  const length = Math.min(BAR_LENGTH, span)
  return { start: segmentStart + (span - length) / 2, length }
}

/**
 * Measure the bars for one hovered cell, in the wrapper's content coordinates.
 *
 * Everything is expressed inline-start / block-start rather than left / top so
 * an RTL table puts the row bar on the other side without a second code path.
 */
export function measure(cell: HTMLTableCellElement): Geometry | null {
  const seam = locate(cell)
  if (!seam) return null
  const { wrapper, table, rowIndex, colIndex } = seam

  const { inlineStartOf, blockStartOf } = wrapperCoords(wrapper)

  const tableRect = table.getBoundingClientRect()
  const cellRect = cell.getBoundingClientRect()

  const alongCell = nub(blockStartOf(cellRect), cellRect.height)
  const acrossCell = nub(inlineStartOf(cellRect), cellRect.width)

  const bars: HandleBar[] = [
    {
      key: `row-${rowIndex}`,
      kind: 'row',
      orientation: 'vertical',
      // The TABLE's outer edge, not the cell's own inline-start border: that
      // interior line is shared with the previous cell, so a handle on it
      // points at two cells at once. Only the block extent comes from the
      // hovered cell, which is what names the row.
      inlineStart: onLineFrom(inlineStartOf(tableRect)),
      blockStart: alongCell.start,
      length: alongCell.length,
      rowIndex,
      colIndex: -1
    },
    {
      key: `column-${colIndex}`,
      kind: 'column',
      orientation: 'horizontal',
      // Centred over the hovered cell's own inline extent, not a lookup into
      // row 0: with a colspan there is no single "column width", and this stays
      // over the cell the pointer is actually in.
      inlineStart: acrossCell.start,
      blockStart: onLineFrom(blockStartOf(tableRect)),
      length: acrossCell.length,
      rowIndex: -1,
      colIndex
    },
    {
      key: `cell-${rowIndex}-${colIndex}`,
      kind: 'cell',
      orientation: 'vertical',
      inlineStart: onLineTo(inlineStartOf(cellRect) + cellRect.width),
      blockStart: alongCell.start,
      length: alongCell.length,
      rowIndex,
      colIndex
    }
  ]

  return { wrapper, cell, bars }
}
