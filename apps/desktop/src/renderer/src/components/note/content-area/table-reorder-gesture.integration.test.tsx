import { BlockNoteEditor } from '@blocknote/core'
import { BlockNoteView } from '@blocknote/shadcn'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Profiler, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'

import { blockNoteShadCNComponents } from '@/lib/blocknote-shadcn-components'
import { withCollaborationIfLive } from './collaboration-options'
import { TableBorderHandles } from './table-border-handles'

const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
const originalHitStack = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')

afterEach(() => {
  cleanup()
  if (originalHitTest) Object.defineProperty(document, 'elementFromPoint', originalHitTest)
  else Reflect.deleteProperty(document, 'elementFromPoint')
  if (originalHitStack) Object.defineProperty(document, 'elementsFromPoint', originalHitStack)
  else Reflect.deleteProperty(document, 'elementsFromPoint')
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const texts = (table: HTMLTableElement) =>
  Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.textContent))

const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 }

function mountHandles(mode?: 'logical') {
  const onRender = vi.fn()
  const doc = new Y.Doc()
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(
      doc.getXmlFragment('prosemirror'),
      {
        tables: { headers: true, cellBackgroundColor: true, cellTextColor: true }
      },
      mode
    )
  )
  function Surface() {
    const [element, setElement] = useState<HTMLDivElement | null>(null)
    return (
      <div ref={setElement}>
        <BlockNoteView
          editor={editor}
          shadCNComponents={blockNoteShadCNComponents}
          tableHandles={false}
        >
          <Profiler id="table-handles" onRender={onRender}>
            <TableBorderHandles containerEl={element} />
          </Profiler>
        </BlockNoteView>
      </div>
    )
  }
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] })
  const { container, unmount } = render(<Surface />)
  const close = () => {
    unmount()
    doc.destroy()
  }
  try {
    editor.replaceBlocks(editor.document, [
      {
        type: 'table',
        content: {
          type: 'tableContent',
          headerRows: 1,
          columnWidths: [120, 150, 190],
          rows: [
            { cells: ['L', 'M', 'R'] },
            {
              cells: [
                { type: 'tableCell', props: { colspan: 2 }, content: 'Joined' },
                { type: 'tableCell', content: 'Solo' }
              ]
            }
          ]
        }
      }
    ])
    const table = container.querySelector('table')
    if (!table) throw new Error('The table did not mount')
    // jsdom owns pointer dispatch but does not paint cell boxes or hit-test coordinates.
    vi.spyOn(table, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 64))
    Array.from(table.rows).forEach((row, index) => {
      let column = 0
      for (const cell of row.cells) {
        const span = cell.colSpan
        vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(
          new DOMRect(column * 100, index * 32, span * 100, 32)
        )
        column += span
      }
    })
    return { container, editor, doc, table, close, onRender }
  } catch (error) {
    close()
    throw error
  }
}

function paintFrame() {
  act(() => {
    vi.advanceTimersToNextFrame()
  })
}

it('coalesces the merged-column drag guide and moves the column back through the keyboard menu', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const { container, editor, table, close, onRender } = mountHandles('logical')
  try {
    const [joined, solo] = Array.from(table.rows[1].cells)
    fireEvent.pointerOver(solo)
    const handle = container.querySelector('[data-memry-table-handle="column"]')
    if (!handle) throw new Error('No column handle for Solo')
    const hitTest = vi.fn((x: number) => (x < 200 ? joined : solo))
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest })
    fireEvent.pointerDown(handle, { ...pointer, buttons: 1, clientX: 250, clientY: 1 })
    const move = (x: number) =>
      fireEvent.pointerMove(x < 200 ? joined : solo, {
        ...pointer,
        buttons: 1,
        clientX: x,
        clientY: 48
      })
    for (const x of [230, 110, 220, 100]) move(x)
    expect(hitTest).not.toHaveBeenCalled()
    expect(container.querySelector('.memry-table-drop-line')).toBeNull()
    paintFrame()
    expect(hitTest.mock.calls).toEqual([[100, 48]])
    const guide = container.querySelector<HTMLElement>('.memry-table-drop-line')
    expect(Number.parseFloat(guide?.style.insetInlineStart ?? '')).toBe(0)
    expect(texts(table)).toEqual([
      ['L', 'M', 'R'],
      ['Joined', 'Solo']
    ])
    onRender.mockClear()
    move(120)
    move(150)
    paintFrame()
    expect(hitTest.mock.calls).toEqual([
      [100, 48],
      [150, 48]
    ])
    expect(onRender).not.toHaveBeenCalled()

    move(230)
    paintFrame()
    expect(container.querySelector('.memry-table-drop-line')).toBeNull()
    move(240)
    fireEvent.pointerUp(joined, { ...pointer, buttons: 0, clientX: 100, clientY: 48 })
    expect(texts(table)).toEqual([
      ['R', 'L', 'M'],
      ['Solo', 'Joined']
    ])
    expect(table.rows[1].cells[1].colSpan).toBe(2)
    hitTest.mockClear()
    paintFrame()
    expect(hitTest).not.toHaveBeenCalled()
    expect(container.querySelector('.memry-table-drop-line')).toBeNull()

    fireEvent.keyDown(editor.prosemirrorView.dom, {
      key: 'Enter',
      code: 'Enter',
      shiftKey: true,
      ctrlKey: true,
      metaKey: true
    })
    fireEvent.click(await screen.findByText('Move column right'))
    expect(texts(table)).toEqual([
      ['L', 'M', 'R'],
      ['Joined', 'Solo']
    ])
    expect(table.rows[1].cells[0].colSpan).toBe(2)
  } finally {
    close()
  }
})

it.each(['outside release', 'Escape', 'unmount'] as const)(
  'discards the pending guide on %s without moving the column',
  (stop) => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { container, table, close } = mountHandles('logical')
    let closed = false
    try {
      const [joined, solo] = Array.from(table.rows[1].cells)
      fireEvent.pointerOver(solo)
      const handle = container.querySelector('[data-memry-table-handle="column"]')
      if (!handle) throw new Error('No column handle for Solo')
      const hitTest = vi.fn((x: number) => (x < 200 ? joined : null))
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest })
      fireEvent.pointerDown(handle, { ...pointer, buttons: 1, clientX: 250, clientY: 1 })
      fireEvent.pointerMove(joined, { ...pointer, buttons: 1, clientX: 100, clientY: 48 })
      paintFrame()
      expect(container.querySelector('.memry-table-drop-line')).not.toBeNull()
      fireEvent.pointerMove(joined, { ...pointer, buttons: 1, clientX: 110, clientY: 48 })
      if (stop === 'outside release') {
        fireEvent.pointerUp(document.body, { ...pointer, buttons: 0, clientX: 320, clientY: 48 })
      } else if (stop === 'Escape') {
        fireEvent.keyDown(handle, { key: 'Escape' })
      } else {
        close()
        closed = true
      }
      expect(container.querySelector('.memry-table-drop-line')).toBeNull()
      hitTest.mockClear()
      fireEvent.pointerMove(window, { ...pointer, buttons: 1, clientX: 120, clientY: 48 })
      fireEvent.pointerUp(window, { ...pointer, buttons: 0, clientX: 120, clientY: 48 })
      paintFrame()
      expect(hitTest).not.toHaveBeenCalled()
      expect(container.querySelector('.memry-table-drop-line')).toBeNull()
      expect(texts(table)).toEqual([
        ['L', 'M', 'R'],
        ['Joined', 'Solo']
      ])
    } finally {
      if (!closed) close()
    }
  }
)

it.each(['row', 'cell'] as const)(
  'only opens a physical %s handle on a completed click',
  async (kind) => {
    const { container, table, close } = mountHandles()
    try {
      const [joined, solo] = Array.from(table.rows[1].cells)
      const source = kind === 'cell' ? table.rows[0].cells[0] : solo
      fireEvent.pointerOver(source)
      const handle = container.querySelector(`[data-memry-table-handle="${kind}"]`)
      if (!handle) throw new Error('No table handle')
      const held = { ...pointer, buttons: 1 }
      fireEvent.pointerDown(handle, held)
      fireEvent.mouseDown(handle, held)
      await act(() => new Promise((resolve) => setTimeout(resolve, 250)))
      expect(handle.getAttribute('aria-expanded')).toBe('false')
      fireEvent.pointerMove(joined, held)
      fireEvent.pointerUp(joined, pointer)
      fireEvent.mouseUp(joined, pointer)
      expect(texts(table)).toEqual([
        ['L', 'M', 'R'],
        ['Joined', 'Solo']
      ])

      fireEvent.pointerOver(source)
      const tap = container.querySelector(`[data-memry-table-handle="${kind}"]`)
      if (!tap) throw new Error('No table handle after drag')
      fireEvent.pointerDown(tap, held)
      fireEvent.mouseDown(tap, held)
      fireEvent.pointerUp(tap, pointer)
      fireEvent.mouseUp(tap, pointer)
      fireEvent.click(tap, pointer)
      expect(await screen.findByText(kind === 'row' ? 'Delete row' : 'Colors')).toBeTruthy()
    } finally {
      close()
    }
  }
)

it('does not open a held handle’s menu when a peer removes its cell', async () => {
  const { container, doc, table, close } = mountHandles('logical')
  const peerDoc = new Y.Doc()
  Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc))
  const peer = BlockNoteEditor.create(
    withCollaborationIfLive(peerDoc.getXmlFragment('prosemirror'), {}, 'logical')
  )
  const peerElement = document.body.appendChild(document.createElement('div'))
  peer.mount(peerElement)
  try {
    const solo = table.rows[1].cells[1]
    fireEvent.pointerOver(solo)
    const handle = container.querySelector('[data-memry-table-handle="row"]')
    if (!handle) throw new Error('No row handle for Solo')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => handle })
    fireEvent.pointerDown(handle, { ...pointer, buttons: 1, clientX: 1, clientY: 48 })
    const block = peer.document.find((candidate) => candidate.type === 'table')
    if (!block) throw new Error('No table on peer')
    peer.updateBlock(block, { content: { ...block.content, rows: [block.content.rows[0]] } })
    act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peerDoc, Y.encodeStateVector(doc))))
    expect(solo.isConnected).toBe(false)
    expect(handle.isConnected).toBe(true)
    fireEvent.pointerUp(handle, { ...pointer, buttons: 0, clientX: 1, clientY: 48 })
    expect(handle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Delete row')).toBeNull()
    expect(texts(table)).toEqual([['L', 'M', 'R']])

    fireEvent.pointerOver(table.rows[0].cells[0])
    const tap = container.querySelector('[data-memry-table-handle="row"]')
    if (!tap) throw new Error('No row handle after the peer update')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => tap })
    fireEvent.pointerDown(tap, { ...pointer, buttons: 1, clientX: 1, clientY: 16 })
    fireEvent.pointerUp(tap, { ...pointer, buttons: 0, clientX: 1, clientY: 16 })
    expect(await screen.findByText('Delete row')).toBeTruthy()
  } finally {
    close()
    peer.unmount()
    peerElement.remove()
    peerDoc.destroy()
  }
})
