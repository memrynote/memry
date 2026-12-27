// @vitest-environment jsdom
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import { BlockNoteEditor, type PartialBlock } from '@blocknote/core'
import { Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  AllSelection,
  EditorState,
  NodeSelection,
  TextSelection,
  type Transaction
} from '@tiptap/pm/state'
import type * as PMModel from 'prosemirror-model'
import type * as PMState from 'prosemirror-state'
import type * as PMView from 'prosemirror-view'
import type { EditorView } from '@tiptap/pm/view'
import { redo, undo, ySyncPluginKey, type ySyncPlugin } from 'y-prosemirror'
import * as Y from 'yjs'
import { withCollaborationIfLive } from '../components/note/content-area/collaboration-options'
import { moveTableLine } from '../components/note/content-area/move-table-line'
import {
  getTransactionChangedRange,
  isFullDocRange
} from '../components/note/content-area/pm-changed-range'

interface MountedEditor {
  editor: BlockNoteEditor
  element: HTMLElement
  doc: Y.Doc
}

const mounted: MountedEditor[] = []
const rawViews: EditorView[] = []

afterEach(() => {
  for (const view of rawViews.splice(0)) view.destroy()
  for (const { editor, element, doc } of mounted.splice(0)) {
    editor.unmount()
    element.remove()
    doc.destroy()
  }
})

function mountCollab(doc: Y.Doc, mode: 'logical' | 'default' = 'logical'): BlockNoteEditor {
  const fragment = doc.getXmlFragment('prosemirror')
  const options = withCollaborationIfLive(fragment, {}, mode === 'logical' ? 'logical' : undefined)
  const editor = BlockNoteEditor.create(options)
  const element = document.body.appendChild(document.createElement('div'))
  editor.mount(element)
  mounted.push({ editor, element, doc })
  return editor
}

function makeParagraphs(count: number, prefix = 'Block'): PartialBlock[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `blk-${i}`,
    type: 'paragraph',
    content: `${prefix} ${i} content line`
  }))
}

function findTextPos(doc: ProseMirrorNode, needle: string, atEnd = true): number {
  let found = -1
  doc.descendants((node, pos) => {
    if (found !== -1) return false
    if (node.isText && node.text?.includes(needle)) {
      const idx = node.text.indexOf(needle)
      found = pos + idx + (atEnd ? needle.length : 0)
      return false
    }
    return true
  })
  if (found === -1) throw new Error(`Text not found: ${needle}`)
  return found
}

function collectYTexts(fragment: Y.XmlFragment): Y.XmlText[] {
  const out: Y.XmlText[] = []
  const walk = (el: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) out.push(child)
      else if (child instanceof Y.XmlElement) walk(child)
    }
  }
  walk(fragment)
  return out
}

function recordDispatchedTrs(editor: BlockNoteEditor): {
  trs: Transaction[]
  restore: () => void
} {
  const view = editor.prosemirrorView
  const orig = view.dispatch.bind(view)
  const trs: Transaction[] = []
  view.dispatch = (tr: Transaction) => {
    if (tr.getMeta(ySyncPluginKey)?.isChangeOrigin) trs.push(tr)
    orig(tr)
  }
  return {
    trs,
    restore: () => {
      view.dispatch = orig
    }
  }
}

function syncDocs(from: Y.Doc, to: Y.Doc): void {
  const update = Y.encodeStateAsUpdate(from, Y.encodeStateVector(to))
  if (update.byteLength > 2) Y.applyUpdate(to, update, 'remote')
}

function assertMatchesFreshRebuild(doc: Y.Doc, actual: ProseMirrorNode): void {
  const freshDoc = new Y.Doc()
  Y.applyUpdate(freshDoc, Y.encodeStateAsUpdate(doc))
  const freshEditor = mountCollab(freshDoc)
  expect(actual.toJSON()).toEqual(freshEditor.prosemirrorView.state.doc.toJSON())
}

function assertMatchesFullReplace(
  beforeDoc: ProseMirrorNode,
  actualDoc: ProseMirrorNode,
  expectedJSON: Record<string, unknown>
): void {
  const expectedDoc = beforeDoc.type.schema.nodeFromJSON(expectedJSON)
  const state = EditorState.create({ doc: beforeDoc })
  const fullTr = state.tr.replace(0, beforeDoc.content.size, new Slice(expectedDoc.content, 0, 0))
  expect(actualDoc.toJSON()).toEqual(fullTr.doc.toJSON())
}

function requireDefined<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`Expected ${label} to be defined`)
  return value
}

function getUndoManager(editor: BlockNoteEditor): Y.UndoManager {
  const view = editor.prosemirrorView
  const plugin = view.state.plugins.find((p) =>
    ((p as { key?: string }).key ?? '').startsWith('y-undo')
  )
  const state = plugin?.getState(view.state) as { undoManager?: Y.UndoManager } | undefined
  if (!state?.undoManager) throw new Error('missing y-undo undoManager')
  return state.undoManager
}

describe('y-prosemirror _typeChanged minimal diff patch', () => {
  it('replaces only the changed span on remote 1-char edits at start, middle, and end', () => {
    const doc = new Y.Doc()
    const editor = mountCollab(doc)
    editor.replaceBlocks(editor.document, makeParagraphs(200))
    const view = editor.prosemirrorView
    const docSize = view.state.doc.content.size
    expect(docSize).toBeGreaterThan(4000)

    const texts = collectYTexts(doc.getXmlFragment('prosemirror'))
    expect(texts.length).toBe(200)

    const { trs, restore } = recordDispatchedTrs(editor)
    try {
      for (const idx of [0, 100, 199]) {
        const beforeDoc = view.state.doc
        doc.transact(() => {
          texts[idx].insert(texts[idx].length, '!')
        }, 'remote')
        const tr = requireDefined(trs.at(-1), 'remote transaction')
        expect(tr.docChanged).toBe(true)
        expect(tr.steps).toHaveLength(1)
        const range = requireDefined(getTransactionChangedRange(tr, beforeDoc), 'changed range')
        expect(isFullDocRange(range, tr.doc)).toBe(false)
        expect(range.oldTo - range.oldFrom).toBeLessThanOrEqual(4)
        expect(range.newTo - range.newFrom).toBeLessThanOrEqual(4)
      }
    } finally {
      restore()
    }
    assertMatchesFreshRebuild(doc, view.state.doc)
  })

  it('scopes Undo and Redo transactions to the edited block instead of the whole document', () => {
    const doc = new Y.Doc()
    const editor = mountCollab(doc)
    editor.replaceBlocks(editor.document, makeParagraphs(150))
    const view = editor.prosemirrorView
    const um = getUndoManager(editor)

    const { trs, restore } = recordDispatchedTrs(editor)
    try {
      for (const needle of [
        'Block 0 content line',
        'Block 75 content line',
        'Block 149 content line'
      ]) {
        um.stopCapturing()
        const docBeforeEdit = view.state.doc
        const pos = findTextPos(docBeforeEdit, needle, true)
        view.dispatch(view.state.tr.insertText('Z', pos))
        const docAfterEdit = view.state.doc
        expect(docAfterEdit.eq(docBeforeEdit)).toBe(false)
        um.stopCapturing()

        // Undo
        trs.length = 0
        expect(undo(view.state)).toBe(true)
        expect(view.state.doc.eq(docBeforeEdit)).toBe(true)
        expect(trs).toHaveLength(1)
        const undoRange = requireDefined(
          getTransactionChangedRange(trs[0], docAfterEdit),
          'undo range'
        )
        expect(isFullDocRange(undoRange, trs[0].doc)).toBe(false)
        expect(undoRange.oldTo - undoRange.oldFrom).toBeLessThanOrEqual(4)
        expect(undoRange.newTo - undoRange.newFrom).toBeLessThanOrEqual(4)

        // Redo
        trs.length = 0
        expect(redo(view.state)).toBe(true)
        expect(view.state.doc.eq(docAfterEdit)).toBe(true)
        expect(trs).toHaveLength(1)
        const redoRange = requireDefined(
          getTransactionChangedRange(trs[0], docBeforeEdit),
          'redo range'
        )
        expect(isFullDocRange(redoRange, trs[0].doc)).toBe(false)
        expect(redoRange.oldTo - redoRange.oldFrom).toBeLessThanOrEqual(4)
        expect(redoRange.newTo - redoRange.newFrom).toBeLessThanOrEqual(4)
      }
    } finally {
      restore()
    }
  })

  it('scopes remote attribute changes and single-block insert/delete to the affected block', () => {
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const editorA = mountCollab(docA)
    editorA.replaceBlocks(editorA.document, makeParagraphs(120))
    syncDocs(docA, docB)
    const editorB = mountCollab(docB)
    const viewB = editorB.prosemirrorView

    const { trs, restore } = recordDispatchedTrs(editorB)
    try {
      // 1. Remote block attr change on block 60
      const beforeAttr = viewB.state.doc
      editorA.updateBlock('blk-60', { props: { backgroundColor: 'red' } })
      syncDocs(docA, docB)
      const attrTr = requireDefined(trs.at(-1), 'attr transaction')
      const attrRange = requireDefined(getTransactionChangedRange(attrTr, beforeAttr), 'attr range')
      expect(isFullDocRange(attrRange, attrTr.doc)).toBe(false)
      expect(attrRange.newTo - attrRange.newFrom).toBeLessThan(80)
      expect(viewB.state.doc.toJSON()).toEqual(editorA.prosemirrorView.state.doc.toJSON())

      // 2. Remote single-block insert after block 60
      const beforeIns = viewB.state.doc
      editorA.insertBlocks(
        [{ id: 'inserted-mid', type: 'paragraph', content: 'Mid insert' }],
        'blk-60',
        'after'
      )
      syncDocs(docA, docB)
      const insTr = requireDefined(trs.at(-1), 'insert transaction')
      const insRange = requireDefined(getTransactionChangedRange(insTr, beforeIns), 'insert range')
      expect(isFullDocRange(insRange, insTr.doc)).toBe(false)
      expect(insRange.newTo - insRange.newFrom).toBeLessThan(80)
      expect(viewB.state.doc.toJSON()).toEqual(editorA.prosemirrorView.state.doc.toJSON())

      // 3. Remote single-block delete of inserted-mid
      const beforeDel = viewB.state.doc
      editorA.removeBlocks(['inserted-mid'])
      syncDocs(docA, docB)
      const delTr = requireDefined(trs.at(-1), 'delete transaction')
      const delRange = requireDefined(getTransactionChangedRange(delTr, beforeDel), 'delete range')
      expect(isFullDocRange(delRange, delTr.doc)).toBe(false)
      expect(delRange.oldTo - delRange.oldFrom).toBeLessThan(80)
      expect(viewB.state.doc.toJSON()).toEqual(editorA.prosemirrorView.state.doc.toJSON())
    } finally {
      restore()
    }
  })

  it('skips document replacement when a remote Yjs transaction leaves content identical', () => {
    const doc = new Y.Doc()
    const editor = mountCollab(doc)
    editor.replaceBlocks(editor.document, makeParagraphs(50))
    const view = editor.prosemirrorView
    const texts = collectYTexts(doc.getXmlFragment('prosemirror'))
    const { trs, restore } = recordDispatchedTrs(editor)
    try {
      const before = view.state.doc
      doc.transact(() => {
        texts[25].insert(0, 'X')
        texts[25].delete(0, 1)
      }, 'remote')
      const tr = trs.at(-1)
      expect(tr).toBeDefined()
      expect(tr?.docChanged).toBe(false)
      expect(tr?.steps).toHaveLength(0)
      expect(view.state.doc).toBe(before)
    } finally {
      restore()
    }
  })

  it('scopes edits inside a projected TableOrderBinding table to the table, not the whole doc', () => {
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const editorA = mountCollab(docA)
    editorA.replaceBlocks(editorA.document, [
      ...makeParagraphs(40, 'Before'),
      {
        id: 'tbl-1',
        type: 'table',
        content: {
          type: 'tableContent',
          headerRows: 1,
          rows: [{ cells: ['H1', 'H2'] }, { cells: ['cat', 'a'] }, { cells: ['dog', 'b'] }]
        }
      },
      ...makeParagraphs(40, 'After')
    ])
    expect(moveTableLine(editorA, { blockId: 'tbl-1', axis: 'row', from: 1, to: 2 })).toBe(true)
    syncDocs(docA, docB)
    const editorB = mountCollab(docB)
    const viewB = editorB.prosemirrorView

    const { trs, restore } = recordDispatchedTrs(editorB)
    try {
      // Edit a single cell remotely
      const beforeCell = viewB.state.doc
      const catPos = findTextPos(editorA.prosemirrorView.state.doc, 'cat', true)
      editorA.prosemirrorView.dispatch(editorA.prosemirrorView.state.tr.insertText('s', catPos))
      syncDocs(docA, docB)
      const cellTr = requireDefined(trs.at(-1), 'cell transaction')
      const cellRange = requireDefined(getTransactionChangedRange(cellTr, beforeCell), 'cell range')
      expect(isFullDocRange(cellRange, cellTr.doc)).toBe(false)
      expect(cellRange.newTo - cellRange.newFrom).toBeLessThanOrEqual(4)
      expect(viewB.state.doc.toJSON()).toEqual(editorA.prosemirrorView.state.doc.toJSON())

      // Move rows again remotely (projection-only Y.Map update -> _observeProjection)
      const beforeMove = viewB.state.doc
      expect(moveTableLine(editorA, { blockId: 'tbl-1', axis: 'row', from: 1, to: 2 })).toBe(true)
      syncDocs(docA, docB)
      const moveTr = requireDefined(trs.at(-1), 'move transaction')
      const moveRange = requireDefined(getTransactionChangedRange(moveTr, beforeMove), 'move range')
      expect(isFullDocRange(moveRange, moveTr.doc)).toBe(false)
      expect(moveRange.newTo - moveRange.newFrom).toBeLessThan(200)
      expect(viewB.state.doc.toJSON()).toEqual(editorA.prosemirrorView.state.doc.toJSON())
    } finally {
      restore()
    }
  })

  it('preserves TextSelection, NodeSelection, and AllSelection across remote edits and undo', () => {
    const doc = new Y.Doc()
    const editor = mountCollab(doc)
    editor.replaceBlocks(editor.document, makeParagraphs(30))
    const view = editor.prosemirrorView
    const texts = collectYTexts(doc.getXmlFragment('prosemirror'))

    // 1. TextSelection in middle stays put on edit at end, shifts +1 on edit at start
    const midPos = findTextPos(view.state.doc, 'Block 15 content', true)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, midPos)))
    doc.transact(() => {
      texts[29].insert(texts[29].length, '!')
    }, 'remote')
    expect(view.state.selection.from).toBe(midPos)

    doc.transact(() => {
      texts[0].insert(0, 'A')
    }, 'remote')
    expect(view.state.selection.from).toBe(midPos + 1)

    // 2. AllSelection preserved across remote edit
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)))
    doc.transact(() => {
      texts[29].insert(texts[29].length, '?')
    }, 'remote')
    expect(view.state.selection instanceof AllSelection).toBe(true)

    // 3. NodeSelection preserved across remote edit
    const blockStart = view.state.doc
      .resolve(findTextPos(view.state.doc, 'Block 10 content', false))
      .before(2)
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, blockStart)))
    doc.transact(() => {
      texts[29].insert(texts[29].length, '#')
    }, 'remote')
    expect(view.state.selection instanceof NodeSelection).toBe(true)
    expect(view.state.selection.from).toBe(blockStart)
  })

  it('handles overlap clamping for repeated chars, repeated identical blocks, and UTF-16 emojis', () => {
    const doc = new Y.Doc()
    const editor = mountCollab(doc)
    editor.replaceBlocks(editor.document, [
      { id: 'r1', type: 'paragraph', content: 'aa' },
      { id: 'r2', type: 'paragraph', content: '😀😀' },
      { id: 'r3', type: 'paragraph', content: 'same' },
      { id: 'r4', type: 'paragraph', content: 'same' }
    ])
    const view = editor.prosemirrorView
    const texts = collectYTexts(doc.getXmlFragment('prosemirror'))

    // Repeated char insert and delete ("aa" -> "aaa" -> "aa")
    doc.transact(() => texts[0].insert(2, 'a'), 'remote')
    expect(view.state.doc.textContent).toContain('aaa')
    doc.transact(() => texts[0].delete(1, 1), 'remote')
    expect(view.state.doc.textContent).not.toContain('aaa')

    // Repeated surrogate-pair emoji insert and delete ("😀😀" -> "😀😀😀" -> "😀😀")
    doc.transact(() => texts[1].insert(4, '😀'), 'remote')
    expect(view.state.doc.textContent).toContain('😀😀😀')
    doc.transact(() => texts[1].delete(2, 2), 'remote')
    expect(view.state.doc.textContent).toContain('😀😀')
    expect(view.state.doc.textContent).not.toContain('😀😀😀')

    // Insert identical repeated paragraph block via peer
    const docB = new Y.Doc()
    syncDocs(doc, docB)
    const editorB = mountCollab(docB)
    editorB.insertBlocks([{ id: 'r5', type: 'paragraph', content: 'same' }], 'r4', 'after')
    syncDocs(docB, doc)
    expect(view.state.doc.toJSON()).toEqual(editorB.prosemirrorView.state.doc.toJSON())
    assertMatchesFreshRebuild(doc, view.state.doc)
  })

  it('matches full-document replace across 150 randomized collaborative BlockNote mutations', () => {
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const editorA = mountCollab(docA)
    editorA.replaceBlocks(editorA.document, [
      { id: 'init-0', type: 'paragraph', content: 'Alpha beta' },
      { id: 'init-1', type: 'heading', props: { level: 2 }, content: 'Heading' },
      {
        id: 'init-2',
        type: 'bulletListItem',
        content: 'Bullet parent',
        children: [{ id: 'init-2a', type: 'bulletListItem', content: 'Nested child' }]
      },
      { id: 'init-3', type: 'paragraph', content: '😀 emoji text' },
      { id: 'init-4', type: 'paragraph', content: 'aa' },
      { id: 'init-5', type: 'paragraph', content: 'aa' }
    ])
    syncDocs(docA, docB)
    const editorB = mountCollab(docB)
    const umA = getUndoManager(editorA)

    let seed = 1337
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(nextRand() * arr.length)]
    const tokens = ['a', 'x', '😀', '😁', ' hello', 'aa', 'b']
    const colors = ['default', 'red', 'blue', 'green'] as const

    const safeTextOffsets = (node: ProseMirrorNode, nodePos: number): number[] => {
      const offsets: number[] = []
      const text = node.textContent
      let i = 0
      while (i <= text.length) {
        offsets.push(nodePos + 1 + i)
        if (i === text.length) break
        const cp = text.codePointAt(i)
        i += cp !== undefined && cp > 0xffff ? 2 : 1
      }
      return offsets
    }

    for (let step = 0; step < 150; step++) {
      umA.stopCapturing()
      const blocks = editorA.document
      const viewA = editorA.prosemirrorView
      const viewB = editorB.prosemirrorView
      const beforeB = viewB.state.doc
      const op = step % 12

      if (op === 0 || op === 1) {
        // Random text insert at a valid UTF-16 code-point boundary inside a textblock
        const textPositions: number[] = []
        viewA.state.doc.descendants((node, pos) => {
          if (node.isTextblock) textPositions.push(...safeTextOffsets(node, pos))
        })
        if (textPositions.length > 0) {
          const p = pick(textPositions)
          viewA.dispatch(viewA.state.tr.insertText(pick(tokens), p))
        }
      } else if (op === 2) {
        // Delete 1-2 code points in a non-empty textblock
        const ranges: Array<[number, number]> = []
        viewA.state.doc.descendants((node, pos) => {
          if (node.isTextblock && node.content.size > 0) {
            const pts = safeTextOffsets(node, pos)
            if (pts.length >= 2) {
              const i = Math.floor(nextRand() * (pts.length - 1))
              const j = Math.min(pts.length - 1, i + 1 + Math.floor(nextRand() * 2))
              ranges.push([pts[i], pts[j]])
            }
          }
        })
        if (ranges.length > 0) {
          const [from, to] = pick(ranges)
          viewA.dispatch(viewA.state.tr.delete(from, to))
        }
      } else if (op === 3) {
        // Toggle bold or italic mark on a text span
        const bold = viewA.state.schema.marks.bold
        const italic = viewA.state.schema.marks.italic
        const markType = nextRand() < 0.5 ? bold : italic
        if (markType) {
          const spans: Array<[number, number]> = []
          viewA.state.doc.descendants((node, pos) => {
            if (node.isTextblock && node.content.size >= 2) {
              const pts = safeTextOffsets(node, pos)
              if (pts.length >= 3) spans.push([pts[0], pts[Math.min(pts.length - 1, 2)]])
            }
          })
          if (spans.length > 0) {
            const [from, to] = pick(spans)
            const has = viewA.state.doc.rangeHasMark(from, to, markType)
            viewA.dispatch(
              has
                ? viewA.state.tr.removeMark(from, to, markType)
                : viewA.state.tr.addMark(from, to, markType.create())
            )
          }
        }
      } else if (op === 4) {
        // Change block props (backgroundColor)
        const target = pick(blocks)
        editorA.updateBlock(target, { props: { backgroundColor: pick(colors) } })
      } else if (op === 5) {
        // Convert block type (paragraph <-> heading <-> bulletListItem)
        const target = pick(blocks)
        if (target.type === 'paragraph') {
          editorA.updateBlock(target, { type: 'heading', props: { level: pick([1, 2, 3]) } })
        } else if (target.type === 'heading') {
          editorA.updateBlock(target, { type: 'bulletListItem' })
        } else {
          editorA.updateBlock(target, { type: 'paragraph' })
        }
      } else if (op === 6) {
        // Insert a new block (sometimes identical to neighbor)
        const anchor = pick(blocks)
        editorA.insertBlocks(
          [
            {
              id: `fuzz-${step}`,
              type: pick(['paragraph', 'bulletListItem', 'heading'] as const),
              content: nextRand() < 0.4 ? 'aa' : `Fuzz ${step} ${pick(tokens)}`
            }
          ],
          anchor,
          nextRand() < 0.5 ? 'before' : 'after'
        )
      } else if (op === 7 && blocks.length > 2) {
        // Remove a block
        const target = pick(blocks)
        editorA.removeBlocks([target])
      } else if (op === 8 && blocks.length >= 2) {
        // Nest or unnest a block via children update
        const parent = blocks[0]
        if (parent.children.length > 0) {
          editorA.updateBlock(parent, { children: [] })
        } else {
          editorA.updateBlock(parent, {
            children: [{ id: `nest-${step}`, type: 'bulletListItem', content: `Child ${step}` }]
          })
        }
      } else if (op === 9) {
        // Split a paragraph at a safe midpoint code-point boundary
        const splitPos: number[] = []
        viewA.state.doc.descendants((node, pos) => {
          if (node.type.name === 'paragraph' && node.content.size >= 2) {
            const pts = safeTextOffsets(node, pos)
            if (pts.length >= 3) splitPos.push(pts[Math.floor(pts.length / 2)])
          }
        })
        if (splitPos.length > 0) {
          const p = pick(splitPos)
          if (viewA.state.tr.doc.resolve(p).depth >= 2) {
            try {
              viewA.dispatch(viewA.state.tr.split(p, 2))
            } catch {
              // ignore un-splittable positions
            }
          }
        }
      } else if (op === 10) {
        // Undo on A
        undo(viewA.state)
      } else if (op === 11) {
        // Redo on A
        redo(viewA.state)
      }

      syncDocs(docA, docB)
      assertMatchesFullReplace(
        beforeB,
        viewB.state.doc,
        viewA.state.doc.toJSON() as Record<string, unknown>
      )
      expect(viewB.state.doc.toJSON()).toEqual(viewA.state.doc.toJSON())
    }

    assertMatchesFreshRebuild(docB, editorB.prosemirrorView.state.doc)
  })

  it('applies the same minimal diff replacement in the CJS entry point (dist/y-prosemirror.cjs)', async () => {
    const require = createRequire(import.meta.url)
    const cjs = require('y-prosemirror') as {
      ySyncPlugin: typeof ySyncPlugin
      ySyncPluginKey: typeof ySyncPluginKey
    }
    const Ycjs = require('yjs') as typeof Y
    const pmModel = require('prosemirror-model') as typeof PMModel
    const pmState = require('prosemirror-state') as typeof PMState
    const pmView = require('prosemirror-view') as typeof PMView

    const schema = new pmModel.Schema({
      nodes: {
        doc: { content: 'blockGroup' },
        blockGroup: { content: 'blockContainer+', toDOM: () => ['div', 0] },
        blockContainer: {
          attrs: { id: { default: '' } },
          content: 'paragraph',
          toDOM: () => ['div', 0]
        },
        paragraph: { content: 'text*', toDOM: () => ['p', 0] },
        text: {}
      }
    })

    const doc = new Ycjs.Doc()
    const frag = doc.getXmlFragment('prosemirror')
    const group = new Ycjs.XmlElement('blockGroup')
    for (let i = 0; i < 40; i++) {
      const bc = new Ycjs.XmlElement('blockContainer')
      bc.setAttribute('id', `cjs-${i}`)
      const p = new Ycjs.XmlElement('paragraph')
      p.insert(0, [new Ycjs.XmlText(`Row ${i} text`)])
      bc.insert(0, [p])
      group.insert(i, [bc])
    }
    frag.insert(0, [group])

    const dispatched: Transaction[] = []
    const view = new pmView.EditorView(document.createElement('div'), {
      state: pmState.EditorState.create({
        schema,
        plugins: [cjs.ySyncPlugin(frag)]
      }),
      dispatchTransaction(this: PMView.EditorView, tr) {
        if (tr.getMeta(cjs.ySyncPluginKey)?.isChangeOrigin) dispatched.push(tr)
        this.updateState(this.state.apply(tr))
      }
    })
    rawViews.push(view)
    await new Promise((resolve) => setTimeout(resolve, 0))

    dispatched.length = 0
    const beforeDoc = view.state.doc
    const targetP = (group.get(20) as Y.XmlElement).get(0) as Y.XmlElement
    const targetText = targetP.get(0) as Y.XmlText
    doc.transact(() => {
      targetText.insert(targetText.length, '!')
    }, 'remote')

    expect(dispatched).toHaveLength(1)
    const range = requireDefined(getTransactionChangedRange(dispatched[0], beforeDoc), 'cjs range')
    expect(isFullDocRange(range, dispatched[0].doc)).toBe(false)
    expect(range.newTo - range.newFrom).toBeLessThanOrEqual(4)
    expect(view.state.doc.textContent).toContain('Row 20 text!')
  })
})
