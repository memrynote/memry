import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditorState, Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { TableBorderHandles } from './table-border-handles'
import { findTableCellPos, sameFocusRing, type FocusRing } from './table-handle-geometry'

const selectionCallbacks: Array<() => void> = []
const changeCallbacks: Array<() => void> = []
const resizeCallbacks: Array<ResizeObserverCallback> = []

let currentView: EditorView | null = null

const mockEditor = {
  focus: vi.fn(),
  portalElement: document.body,
  _tiptapEditor: {
    get editorView() {
      return currentView
    },
    get view() {
      return currentView
    }
  }
}

vi.mock('@blocknote/react', () => ({
  ColorPickerButton: () => null,
  ComponentsContext: { Provider: ({ children }: { children: unknown }) => children },
  SplitButton: () => null,
  TableCellMenu: () => null,
  TableHandleMenu: () => null,
  useBlockNoteEditor: () => mockEditor,
  useComponentsContext: () => null,
  useEditorChange: (cb: () => void) => {
    changeCallbacks.push(cb)
  },
  useEditorSelectionChange: (cb: () => void) => {
    selectionCallbacks.push(cb)
  },
  useExtension: () => ({
    freezeHandles: vi.fn(),
    unfreezeHandles: vi.fn()
  })
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

function makeSelection(cellPos: number | null, from = 10): Selection {
  const nodes =
    cellPos === null
      ? [
          { type: { name: 'doc' } },
          { type: { name: 'blockGroup' } },
          { type: { name: 'paragraph' } }
        ]
      : [
          { type: { name: 'doc' } },
          { type: { name: 'table' } },
          { type: { name: 'tableRow' } },
          { type: { name: 'tableCell' } },
          { type: { name: 'paragraph' } }
        ]
  return {
    from,
    $from: {
      depth: nodes.length - 1,
      node: (d: number) => nodes[d],
      before: (d: number) => (d === 3 && cellPos !== null ? cellPos : d)
    }
  } as unknown as Selection
}

function makeTableDom() {
  const container = document.createElement('div')
  const content = document.createElement('div')
  content.dataset.contentType = 'table'
  const wrapper = document.createElement('div')
  wrapper.className = 'tableWrapper'
  const table = document.createElement('table')
  const row = document.createElement('tr')
  const cellA = document.createElement('td')
  const cellB = document.createElement('td')
  cellA.textContent = 'A'
  cellB.textContent = 'B'
  row.append(cellA, cellB)
  table.append(row)
  wrapper.append(table)
  content.append(wrapper)
  container.append(content)
  document.body.append(container)

  let cellAHeight = 32
  wrapper.getBoundingClientRect = vi.fn(
    () => ({ top: 0, left: 0, right: 400, bottom: 100, width: 400, height: 100 }) as DOMRect
  )
  cellA.getBoundingClientRect = vi.fn(
    () =>
      ({
        top: 10,
        left: 20,
        right: 120,
        bottom: 10 + cellAHeight,
        width: 100,
        height: cellAHeight
      }) as DOMRect
  )
  cellB.getBoundingClientRect = vi.fn(
    () => ({ top: 10, left: 120, right: 220, bottom: 42, width: 100, height: 32 }) as DOMRect
  )

  return {
    container,
    wrapper,
    table,
    cellA,
    cellB,
    setCellAHeight: (h: number) => {
      cellAHeight = h
    }
  }
}

describe('TableBorderHandles', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    selectionCallbacks.length = 0
    changeCallbacks.length = 0
    resizeCallbacks.length = 0
    currentView = null

    class MockResizeObserver {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        resizeCallbacks.push(cb)
      }
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
  })

  it('skips domAtPos and layout reads when typing outside a table and within the same cell', () => {
    const { container, wrapper, cellA, cellB, setCellAHeight } = makeTableDom()
    let activeCell: HTMLTableCellElement | null = null
    const domAtPos = vi.fn(() => ({ node: activeCell ?? container, offset: 0 }))

    const setState = (cellPos: number | null, from: number): void => {
      currentView = {
        state: { selection: makeSelection(cellPos, from) } as unknown as EditorState,
        domAtPos
      } as unknown as EditorView
    }

    const fireKeystroke = (): void => {
      act(() => {
        selectionCallbacks.at(-1)?.()
        changeCallbacks.at(-1)?.()
      })
    }

    // Start outside any table.
    setState(null, 3)
    render(<TableBorderHandles containerEl={container} />)
    expect(domAtPos).not.toHaveBeenCalled()
    expect(wrapper.querySelector('[data-memry-table-cell-focus]')).toBeNull()

    // Type 10 keystrokes in a normal paragraph: zero domAtPos or getBoundingClientRect calls.
    for (let i = 0; i < 10; i++) {
      setState(null, 4 + i)
      fireKeystroke()
    }
    expect(domAtPos).not.toHaveBeenCalled()
    expect(cellA.getBoundingClientRect).not.toHaveBeenCalled()

    // Move caret into cellA (pos 20): measures once and renders focus ring + shield.
    activeCell = cellA
    setState(20, 22)
    fireKeystroke()
    expect(domAtPos).toHaveBeenCalledTimes(1)
    expect(cellA.getBoundingClientRect).toHaveBeenCalledTimes(1)
    const focusEl = wrapper.querySelector<HTMLElement>('[data-memry-table-cell-focus]')
    expect(focusEl).not.toBeNull()
    expect(focusEl?.style.blockSize).toBe('32px')

    // Type 20 keystrokes inside the same cellA: zero extra domAtPos or layout reads.
    domAtPos.mockClear()
    ;(cellA.getBoundingClientRect as ReturnType<typeof vi.fn>).mockClear()
    for (let i = 0; i < 20; i++) {
      setState(20, 23 + i)
      fireKeystroke()
    }
    expect(domAtPos).not.toHaveBeenCalled()
    expect(cellA.getBoundingClientRect).not.toHaveBeenCalled()

    // ResizeObserver remeasures when the cell grows vertically.
    setCellAHeight(56)
    act(() => {
      for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    })
    expect(
      wrapper.querySelector<HTMLElement>('[data-memry-table-cell-focus]')?.style.blockSize
    ).toBe('56px')

    // Move caret to cellB (pos 40): measures cellB and updates colIndex.
    activeCell = cellB
    setState(40, 42)
    fireKeystroke()
    expect(domAtPos).toHaveBeenCalledTimes(1)
    expect(
      wrapper.querySelector<HTMLElement>('[data-memry-table-cell-focus]')?.dataset.colIndex
    ).toBe('1')

    // Leave the table: clears focus ring cleanly.
    activeCell = null
    setState(null, 60)
    fireKeystroke()
    expect(wrapper.querySelector('[data-memry-table-cell-focus]')).toBeNull()
  })

  it('resolves table cell positions and compares focus rings by value', () => {
    expect(findTableCellPos(makeSelection(null))).toBeNull()
    expect(findTableCellPos(makeSelection(42))).toBe(42)

    const { wrapper, cellA, cellB } = makeTableDom()
    const ring: FocusRing = {
      wrapper,
      cell: cellA,
      inlineStart: 20,
      blockStart: 10,
      inlineSize: 100,
      blockSize: 32,
      rowIndex: 0,
      colIndex: 0
    }
    expect(sameFocusRing(null, null)).toBe(true)
    expect(sameFocusRing(ring, null)).toBe(false)
    expect(sameFocusRing(ring, { ...ring })).toBe(true)
    expect(sameFocusRing(ring, { ...ring, blockSize: 48 })).toBe(false)
    expect(sameFocusRing(ring, { ...ring, cell: cellB })).toBe(false)
  })
})
