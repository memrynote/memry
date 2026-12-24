import { BlockNoteEditor, type PartialBlock } from '@blocknote/core'
import { afterEach, expect, it } from 'vitest'
import * as Y from 'yjs'

import { withCollaborationIfLive } from './collaboration-options'
import { getLiveProseMirrorView } from './live-prosemirror-view'
import { moveTableLine } from './move-table-line'
import { serializeBlocksPreservingBlanks } from './markdown-utils'
import { adjacentTableReorderTarget, reorderTableLine, tableReorderSource } from './table-reorder'
import type { TableAxis } from './table-bulk-edit'

const mounted: { editor: BlockNoteEditor; element: HTMLElement; doc?: Y.Doc }[] = []
type TableContent = Extract<PartialBlock, { type?: 'table' }>['content']

afterEach(() => {
  for (const { editor, element, doc } of mounted.splice(0)) {
    editor.unmount()
    element.remove()
    doc?.destroy()
  }
})

function mount(doc?: Y.Doc, mode?: 'logical') {
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(doc?.getXmlFragment('prosemirror'), {}, mode)
  )
  const element = document.body.appendChild(document.createElement('div'))
  editor.mount(element)
  mounted.push({ editor, element, doc })
  return editor
}

function seed(editor: BlockNoteEditor, content: TableContent) {
  editor.replaceBlocks(editor.document, [{ id: 'table', type: 'table', content }])
}

function readTable(editor: BlockNoteEditor) {
  const view = getLiveProseMirrorView(editor)
  if (!view) throw new Error('The table editor did not mount')
  const table = view.dom.querySelector('table')
  if (!table) throw new Error('No table in the mounted editor')
  const source = (row: number, column: number, axis: TableAxis) => {
    const picked = tableReorderSource(view, table.rows[row].cells[column], axis, editor)
    if (!picked) throw new Error('No reorder source at the picked cell')
    return picked
  }
  return { editor, view, table, source }
}

function openTable(content: TableContent) {
  const doc = new Y.Doc()
  const editor = mount(doc, 'logical')
  seed(editor, content)
  return { ...readTable(editor), doc }
}

const texts = (table: HTMLTableElement) =>
  Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.textContent))

it('keeps typing after a logical reorder in its own history entry', () => {
  const { editor, view, table, source } = openTable({
    type: 'tableContent',
    headerRows: 1,
    rows: [{ cells: ['Header'] }, { cells: ['cat'] }, { cells: ['dog'] }]
  })
  let documentChanges = 0
  const unsubscribe = editor.onChange(() => {
    documentChanges++
  })
  expect(reorderTableLine(view, source(1, 0, 'row'), 2)).toBe(true)
  expect(documentChanges).toBe(1)
  unsubscribe()
  view.dispatch(view.state.tr.insertText('!'))
  expect(texts(table)).toEqual([['Header'], ['dog'], ['!cat']])
  expect(editor.undo()).toBe(true)
  expect(texts(table)).toEqual([['Header'], ['dog'], ['cat']])
  expect(editor.undo()).toBe(true)
  expect(texts(table)).toEqual([['Header'], ['cat'], ['dog']])
  expect(editor.redo()).toBe(true)
  expect(editor.redo()).toBe(true)
  expect(texts(table)).toEqual([['Header'], ['dog'], ['!cat']])
})

it('keeps the core command’s unbound history fallback separate from gestures', () => {
  const editor = mount()
  seed(editor, {
    type: 'tableContent',
    headerRows: 1,
    rows: [{ cells: ['Header'] }, { cells: ['cat'] }, { cells: ['dog'] }]
  })
  const { view, table } = readTable(editor)
  expect(tableReorderSource(view, table.rows[1].cells[0], 'row', editor)).toBeNull()
  let documentChanges = 0
  const unsubscribe = editor.onChange(() => {
    documentChanges++
  })
  expect(moveTableLine(editor, { blockId: 'table', axis: 'row', from: 1, to: 2 })).toBe(true)
  expect(documentChanges).toBe(1)
  unsubscribe()
  editor.setTextCursorPosition('table', 'end')
  view.dispatch(view.state.tr.insertText('!'))
  expect(texts(table)).toEqual([['Header'], ['dog'], ['cat!']])
  expect(editor.undo()).toBe(true)
  expect(texts(table)).toEqual([['Header'], ['dog'], ['cat']])
  expect(editor.undo()).toBe(true)
  expect(texts(table)).toEqual([['Header'], ['cat'], ['dog']])
  expect(editor.redo()).toBe(true)
  expect(editor.redo()).toBe(true)
  expect(texts(table)).toEqual([['Header'], ['dog'], ['cat!']])
})

it('moves a column to the outside of a colspan and moves its width with it', () => {
  const { editor, view, table, source } = openTable({
    type: 'tableContent',
    headerRows: 1,
    columnWidths: [120, 150, 190],
    rows: [
      { cells: ['A', 'B', 'C'] },
      {
        cells: [
          { type: 'tableCell', content: 'AB', props: { colspan: 2 } },
          { type: 'tableCell', content: 'C1' }
        ]
      }
    ]
  })
  const startedAt = source(1, 1, 'column')
  expect(reorderTableLine(view, startedAt, 1)).toBe(false)
  const left = adjacentTableReorderTarget(view, startedAt, -1)
  if (left === null) throw new Error('No legal move before the merged cells')
  expect(reorderTableLine(view, startedAt, left)).toBe(true)
  expect(texts(table)).toEqual([
    ['C', 'A', 'B'],
    ['C1', 'AB']
  ])
  expect(table.rows[1].cells[1].colSpan).toBe(2)
  const moved = editor.document.find((block) => block.type === 'table')
  expect(moved?.content.columnWidths).toEqual([190, 120, 150])

  const startedOnLeft = source(1, 0, 'column')
  const right = adjacentTableReorderTarget(view, startedOnLeft, 1)
  if (right === null) throw new Error('No legal move past the merged cells')
  expect(reorderTableLine(view, startedOnLeft, right)).toBe(true)
  expect(texts(table)).toEqual([
    ['A', 'B', 'C'],
    ['AB', 'C1']
  ])
  expect(table.rows[1].cells[0].colSpan).toBe(2)
})

it('refuses either row move that would manufacture a blank Markdown header', () => {
  const { view, table, source } = openTable({
    type: 'tableContent',
    headerRows: 1,
    rows: [{ cells: ['Header', 'Label'] }, { cells: [' \u00a0 ', ''] }, { cells: ['cat', 'dog'] }]
  })
  const before = texts(table)
  const header = source(0, 0, 'row')
  expect(reorderTableLine(view, header, 1)).toBe(false)
  expect(adjacentTableReorderTarget(view, header, 1)).toBeNull()
  const blank = source(1, 0, 'row')
  expect(reorderTableLine(view, blank, 0)).toBe(false)
  expect(adjacentTableReorderTarget(view, blank, -1)).toBeNull()
  expect(texts(table)).toEqual(before)
  expect(reorderTableLine(view, blank, 2)).toBe(true)
  expect(texts(table)[0]).toEqual(['Header', 'Label'])
  expect(reorderTableLine(view, source(1, 0, 'column'), 1)).toBe(true)
  expect(texts(table)[0]).toEqual(['Label', 'Header'])
})

it('allows a blank first body row in a headerless table', () => {
  const { view, table, source } = openTable({
    type: 'tableContent',
    rows: [{ cells: ['cat'] }, { cells: [''] }]
  })
  expect(reorderTableLine(view, source(1, 0, 'row'), 0)).toBe(true)
  expect(texts(table)).toEqual([[''], ['cat']])
  expect(table.querySelector('th')).toBeNull()
})

it('allows a header with only a serializable link or code-marked whitespace', () => {
  const { editor, view, table, source } = openTable({
    type: 'tableContent',
    headerRows: 1,
    rows: [
      { cells: ['Header'] },
      {
        cells: [
          [
            {
              type: 'link',
              href: 'https://example.test',
              content: [{ type: 'text', text: ' ', styles: {} }]
            }
          ]
        ]
      },
      { cells: [[{ type: 'text', text: ' ', styles: { code: true } }]] }
    ]
  })
  expect(reorderTableLine(view, source(1, 0, 'row'), 0)).toBe(true)
  expect(table.rows[0].querySelector('a')?.getAttribute('href')).toBe('https://example.test')
  expect(editor.blocksToMarkdownLossy().split('\n')[0]).toContain('https://example.test')
  expect(reorderTableLine(view, source(2, 0, 'row'), 0)).toBe(true)
  expect(editor.blocksToMarkdownLossy().split('\n')[0]).toContain('` `')
})

it('merges an offline deletion across both UI order moves', () => {
  const a = openTable({
    type: 'tableContent',
    headerRows: 1,
    columnWidths: [120, 180],
    rows: [
      { cells: ['Name', 'Status'] },
      {
        cells: [
          {
            type: 'tableCell',
            props: { backgroundColor: 'yellow', textAlignment: 'center' },
            content: [{ type: 'text', text: 'cat', styles: { bold: true } }]
          },
          { type: 'tableCell', content: 'Active' }
        ]
      },
      { cells: ['dog', 'Done'] }
    ]
  })
  const bDoc = new Y.Doc()
  Y.applyUpdate(bDoc, Y.encodeStateAsUpdate(a.doc))
  const b = readTable(mount(bDoc, 'logical'))
  const cat = b.table.rows[1].cells[0].querySelector('strong')?.firstChild
  if (!(cat instanceof Text)) throw new Error('No initial bold cell to edit')
  const start = b.view.posAtDOM(cat, 0)
  b.view.dispatch(b.view.state.tr.delete(start + 1, start + 2))
  expect(texts(b.table)[1]).toEqual(['ct', 'Active'])

  expect(reorderTableLine(a.view, a.source(1, 0, 'row'), 2)).toBe(true)
  expect(reorderTableLine(a.view, a.source(0, 0, 'column'), 1)).toBe(true)
  expect(texts(a.table)).toEqual([
    ['Status', 'Name'],
    ['Done', 'dog'],
    ['Active', 'cat']
  ])
  const fromA = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(bDoc))
  const fromB = Y.encodeStateAsUpdate(bDoc, Y.encodeStateVector(a.doc))
  Y.applyUpdate(bDoc, fromA)
  Y.applyUpdate(a.doc, fromB)
  for (const peer of [a, b]) {
    expect(texts(peer.table)).toEqual([
      ['Status', 'Name'],
      ['Done', 'dog'],
      ['Active', 'ct']
    ])
    expect(peer.table.rows[2].cells[1].querySelector('strong')?.textContent).toBe('ct')
    const block = peer.editor.document.find((value) => value.type === 'table')
    expect(block?.content.columnWidths).toEqual([180, 120])
    expect(block?.content.rows[2].cells[1]).toMatchObject({
      props: { textAlignment: 'center', backgroundColor: 'yellow' }
    })
  }
})

it('distinguishes space-only emphasis from a preserved inline color', async () => {
  const { editor, view, source } = openTable({
    type: 'tableContent',
    headerRows: 1,
    rows: [
      { cells: ['Header'] },
      { cells: [[{ type: 'text', text: ' ', styles: { bold: true } }]] },
      { cells: [[{ type: 'text', text: ' ', styles: { strike: true } }]] },
      { cells: [[{ type: 'text', text: ' ', styles: { textColor: 'red' } }]] }
    ]
  })
  expect(reorderTableLine(view, source(1, 0, 'row'), 0)).toBe(false)
  expect(reorderTableLine(view, source(2, 0, 'row'), 0)).toBe(false)
  expect(reorderTableLine(view, source(3, 0, 'row'), 0)).toBe(true)
  const markdown = await serializeBlocksPreservingBlanks(editor, editor.document)
  expect(markdown.split('\n')[0]).toContain('<span style="color:red"> </span>')
})
