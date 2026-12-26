import { BlockNoteEditor } from '@blocknote/core'
import { ForkYDocExtension, withCollaboration } from '@blocknote/core/yjs'
import { TextSelection } from '@tiptap/pm/state'
import { goToNextCell } from '@tiptap/pm/tables'
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  redo,
  undo,
  ySyncPluginKey
} from 'y-prosemirror'
import * as Y from 'yjs'
import { afterEach, describe, expect, it } from 'vitest'
import { withCollaborationIfLive } from './collaboration-options'
import { canMoveTableLine, moveTableLine } from './move-table-line'
import { deleteTableLines, insertTableLines } from './table-bulk-edit'

const mounted: Array<{ editor: BlockNoteEditor; element: HTMLElement; doc: Y.Doc }> = []
const initial = [
  ['H1', 'H2'],
  ['cat', 'a'],
  ['dog', 'b'],
  ['dog', 'b']
]

function mount(doc: Y.Doc, mode: 'logical' | 'legacy' | 'default' = 'logical'): BlockNoteEditor {
  const fragment = doc.getXmlFragment('prosemirror')
  const options =
    mode === 'legacy'
      ? withCollaboration({
          collaboration: { fragment, user: { name: 'Legacy', color: '#000000' } }
        })
      : withCollaborationIfLive(fragment, {}, mode === 'logical' ? 'logical' : undefined)
  const editor = BlockNoteEditor.create(options)
  const element = document.body.appendChild(document.createElement('div'))
  editor.mount(element)
  mounted.push({ editor, element, doc })
  return editor
}

afterEach(() => {
  for (const { editor, element, doc } of mounted.splice(0)) {
    editor.unmount()
    element.remove()
    doc.destroy()
  }
})

function seed() {
  const doc = new Y.Doc()
  const editor = mount(doc)
  editor.replaceBlocks(editor.document, [
    {
      id: 'table',
      type: 'table',
      content: {
        type: 'tableContent',
        headerRows: 1,
        columnWidths: [120, 180],
        rows: initial.map((row) => ({ cells: row }))
      }
    }
  ])
  return { doc, editor }
}

function clone(doc: Y.Doc): Y.Doc {
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
  return other
}

function cells(editor: BlockNoteEditor): string[][] {
  return Array.from(editor.prosemirrorView.dom.querySelectorAll('table tr'), (row) =>
    Array.from(row.children, (cell) => cell.textContent ?? '')
  )
}

function textPos(editor: BlockNoteEditor, value: string): number {
  let position: number | undefined
  editor.prosemirrorView.state.doc.descendants((node, pos) => {
    if (position === undefined && node.isText && node.text === value) position = pos
  })
  if (position === undefined) throw new Error(`no cell contains ${value}`)
  return position
}

function deleteA(editor: BlockNoteEditor): void {
  const view = editor.prosemirrorView
  const at = textPos(editor, 'cat')
  view.dispatch(view.state.tr.delete(at + 1, at + 2))
}

function merge(a: Y.Doc, b: Y.Doc): void {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(a, fromB)
  Y.applyUpdate(b, fromA)
}

const move = (editor: BlockNoteEditor, axis: 'row' | 'column', from: number, to: number) =>
  moveTableLine(editor, { blockId: 'table', axis, from, to })

describe('table order at the collaboration boundary', () => {
  it.each(['legacy', 'same-axis', 'other-axis'] as const)(
    'retains an offline deletion across a row move and a %s writer, including a full-state reopen',
    (peer) => {
      const a = seed()
      const b = clone(a.doc)
      const B = mount(b, peer === 'legacy' ? 'legacy' : 'logical')
      expect(move(a.editor, 'row', 1, 3)).toBe(true)
      expect(cells(a.editor)).toEqual([initial[0], initial[2], initial[3], initial[1]])
      const accepted =
        peer === 'same-axis'
          ? move(B, 'row', 1, 2)
          : peer === 'other-axis'
            ? move(B, 'column', 0, 1)
            : true
      expect(accepted).toBe(true)
      deleteA(B)
      merge(a.doc, b)
      const left = cells(a.editor)
      const localOrder = [initial[0], initial[2], initial[3], ['ct', 'a']]
      const allowed = {
        legacy: [localOrder],
        'same-axis': [localOrder, [initial[0], initial[2], ['ct', 'a'], initial[3]]],
        'other-axis': [
          [
            ['H2', 'H1'],
            ['b', 'dog'],
            ['b', 'dog'],
            ['a', 'ct']
          ]
        ]
      }
      expect(allowed[peer]).toContainEqual(left)
      expect(cells(B)).toEqual(
        peer === 'legacy' ? [initial[0], ['ct', 'a'], initial[2], initial[3]] : left
      )
      expect(cells(mount(clone(b)))).toEqual(left)
    }
  )

  it('keeps anchors, keyboard table traversal, widths and independent undo through a column move', () => {
    const { doc, editor } = seed()
    const view = editor.prosemirrorView
    const binding = ySyncPluginKey.getState(view.state).binding
    const anchor = absolutePositionToRelativePosition(
      textPos(editor, 'cat') + 1,
      binding.type,
      binding.mapping
    )
    expect(move(editor, 'column', 0, 1)).toBe(true)
    expect(view.dom.querySelector('table')?.querySelectorAll('col')[0].style.width).toBe('180px')
    expect(relativePositionToAbsolutePosition(doc, binding.type, anchor, binding.mapping)).toBe(
      textPos(editor, 'cat') + 1
    )
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, textPos(editor, 'cat')))
    )
    expect(goToNextCell(1)(view.state, view.dispatch)).toBe(true)
    expect(view.state.selection.$head.parent.textContent).toBe('b')
    deleteA(editor)
    expect(cells(editor)[1]).toEqual(['a', 'ct'])
    expect(undo(view.state)).toBe(true)
    expect(cells(editor)[1]).toEqual(['a', 'cat'])
    expect(undo(view.state)).toBe(true)
    expect(cells(editor)).toEqual(initial)
    expect(redo(view.state)).toBe(true)
    expect(cells(editor)[1]).toEqual(['a', 'cat'])
  })

  it('moves a column around a merged group but never through the group', () => {
    const doc = new Y.Doc()
    const editor = mount(doc)
    editor.replaceBlocks(editor.document, [
      {
        id: 'table',
        type: 'table',
        content: {
          type: 'tableContent',
          headerRows: 1,
          columnWidths: [120, 150, 190],
          rows: [
            { cells: ['A', 'B', 'C'] },
            {
              cells: [
                { type: 'tableCell', props: { colspan: 2 }, content: 'wide' },
                { type: 'tableCell', content: 'last' }
              ]
            }
          ]
        }
      }
    ])
    expect(move(editor, 'column', 2, 1)).toBe(false)
    expect(move(editor, 'column', 2, 0)).toBe(true)
    expect(cells(mount(clone(doc)))).toEqual([
      ['C', 'A', 'B'],
      ['last', 'wide']
    ])
    expect(
      editor.prosemirrorView.dom
        .querySelector('tr:last-child td:last-child')
        ?.getAttribute('colspan')
    ).toBe('2')
  })

  it('restores a deleted row to its logical position on undo and full-state reload', () => {
    const { doc, editor } = seed()
    expect(move(editor, 'row', 1, 3)).toBe(true)
    const reordered = [initial[0], initial[2], initial[3], initial[1]]
    const view = editor.prosemirrorView
    const remove = deleteTableLines(view.state, textPos(editor, 'dog'), 'row')
    if (!remove) throw new Error('row deletion refused the projected cell')
    view.dispatch(remove)
    expect(cells(editor)).toEqual([initial[0], initial[3], initial[1]])
    expect(undo(view.state)).toBe(true)
    expect(cells(editor)).toEqual(reordered)
    expect(cells(mount(clone(doc)))).toEqual(reordered)
    expect(undo(view.state)).toBe(true)
    expect(cells(editor)).toEqual(initial)
    expect(redo(view.state)).toBe(true)
    expect(cells(editor)).toEqual(reordered)
    expect(redo(view.state)).toBe(true)
    expect(cells(mount(clone(doc)))).toEqual([initial[0], initial[3], initial[1]])
  })

  it.each([
    ['row', 0],
    ['column', 5]
  ] as const)('keeps the %s header toggle after a merge and reopen', (axis, headers) => {
    const a = seed()
    expect(move(a.editor, 'row', 0, 2)).toBe(true)
    const b = clone(a.doc)
    const B = mount(b)
    const table = a.editor.document.find((block) => block.type === 'table')
    if (!table) throw new Error('missing table')
    const headerCount = (editor: BlockNoteEditor) =>
      editor.prosemirrorView.dom.querySelectorAll('table th').length
    expect(headerCount(B)).toBe(2)
    a.editor.updateBlock(table, {
      content:
        axis === 'row'
          ? { ...table.content, headerRows: undefined }
          : { ...table.content, headerCols: 1 }
    })
    merge(a.doc, b)
    expect(headerCount(B)).toBe(headers)
    expect(headerCount(mount(clone(b)))).toBe(headers)
    expect(cells(B)).toEqual([initial[1], initial[2], initial[0], initial[3]])
  })

  it.each([false, true])(
    'keeps table binding on fork and return (keep changes: %s)',
    (keepChanges) => {
      const { doc, editor } = seed()
      expect(move(editor, 'row', 1, 3)).toBe(true)
      const fork = editor.getExtension(ForkYDocExtension)
      if (!fork) throw new Error('the editor is missing its fork extension')
      fork.fork({})
      expect(cells(editor)).toEqual([initial[0], initial[2], initial[3], initial[1]])
      deleteA(editor)
      fork.merge({ keepChanges })
      const expected = [initial[0], initial[2], initial[3], keepChanges ? ['ct', 'a'] : initial[1]]
      expect(cells(editor)).toEqual(expected)
      expect(cells(mount(clone(doc)))).toEqual(expected)
    }
  )

  it('keeps an unsupported live session physical but preserves a peer’s order through edits and reopen', () => {
    const author = seed()
    const receiver = clone(author.doc)
    const editor = mount(receiver, 'default')
    const moveRequest = { blockId: 'table', axis: 'row', from: 1, to: 3 } as const
    const before = Y.encodeStateVector(receiver)
    expect(move(author.editor, 'row', 1, 3)).toBe(true)
    expect(move(author.editor, 'column', 0, 1)).toBe(true)
    Y.applyUpdate(receiver, Y.encodeStateAsUpdate(author.doc, before))
    expect(cells(editor)).toEqual(initial)

    const received = receiver.getMap('tableOrderV1').toJSON()
    expect(Object.keys(received)).toHaveLength(2)
    expect(canMoveTableLine(editor, moveRequest)).toBe(false)
    expect(moveTableLine(editor, moveRequest)).toBe(false)

    deleteA(editor)
    const persisted = clone(receiver)
    const reopened = mount(persisted, 'default')
    expect(cells(reopened)).toEqual([initial[0], ['ct', 'a'], initial[2], initial[3]])
    expect(persisted.getMap('tableOrderV1').toJSON()).toEqual(received)
    expect(cells(mount(clone(persisted)))).toEqual([
      ['H2', 'H1'],
      ['b', 'dog'],
      ['b', 'dog'],
      ['a', 'ct']
    ])
  })

  it('does not persist an order root for ordinary legacy edits or their undo', () => {
    const doc = clone(seed().doc)
    const editor = mount(doc)
    const view = editor.prosemirrorView
    const add = insertTableLines(view.state, textPos(editor, 'cat'), 'row', 'before')
    if (!add) throw new Error('row inserter refused legacy table')
    view.dispatch(add)
    expect(cells(editor)[1]).toEqual(['', ''])
    const read = clone(doc)
    expect(read.share.has('tableOrderV1')).toBe(false)
    read.destroy()
    expect(undo(view.state)).toBe(true)
    expect(cells(editor)).toEqual(initial)
    const reopened = clone(doc)
    expect(reopened.share.has('tableOrderV1')).toBe(false)
    reopened.destroy()
  })

  it('adds and deletes at the logical position without disturbing a duplicate backing row', () => {
    const { doc, editor } = seed()
    expect(move(editor, 'row', 1, 3)).toBe(true)
    const view = editor.prosemirrorView
    const append = insertTableLines(view.state, textPos(editor, 'cat'), 'row', 'before')
    if (!append) throw new Error('row inserter refused the projected cell')
    view.dispatch(append)
    expect(cells(editor)).toEqual([initial[0], initial[2], initial[3], ['', ''], initial[1]])
    const remove = deleteTableLines(view.state, textPos(editor, 'dog'), 'row')
    if (!remove) throw new Error('row deletion refused the projected cell')
    view.dispatch(remove)
    expect(cells(mount(clone(doc)))).toEqual([initial[0], initial[3], ['', ''], initial[1]])
  })
})
