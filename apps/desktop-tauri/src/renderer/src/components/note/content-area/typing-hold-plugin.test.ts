/**
 * While the window holds typing for an outside edit, the editor refuses its own changes, undo and
 * redo included, and those of a composition that began during the hold, and still takes the
 * document's and those of a composition that ran when the hold began; once released it takes
 * typing again. When the outside edit's frame applies, the caret stays where it was, mapped
 * through the edit.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { redo, undo, yUndoPluginKey } from 'y-prosemirror'
import * as Y from 'yjs'
import { BlockNoteEditor, type PartialBlock } from '@blocknote/core'
import { blocksToYDoc } from '@blocknote/core/yjs'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({ domain: '', title: '', favicon: '' })
}))

import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { typingHoldOf, type TypingHold } from '@/sync/typing-hold'
import { withCollaborationIfLive } from './collaboration-options'
import { editorSchema } from './editor-schema'
import { createAnchorVisibilityPlugin } from './portal/anchor-visibility-plugin'
import { mountTestEditor, para, unmountTestEditors } from './portal/portal-test-editor'
import { registerEditorPlugin } from './register-editor-plugin'
import { createTypingHoldPlugin } from './typing-hold-plugin'

afterEach(unmountTestEditors)

function mount() {
  const mounted = mountTestEditor([para('first words')])
  const hold = typingHoldOf(mounted.doc)
  registerEditorPlugin(mounted.editor, createTypingHoldPlugin(hold))
  return { ...mounted, hold }
}

/** Makes ProseMirror say a composition runs in `view`, as it does between an IME's start and end. */
function composing(view: EditorView, value: boolean): void {
  Object.defineProperty(view, 'composing', { configurable: true, get: () => value })
}

/** The first text of the document, as the core holds it. */
function firstText(doc: Y.Doc): Y.XmlText {
  let node = doc.getXmlFragment(CRDT_FRAGMENT_NAME).get(0)
  while (node instanceof Y.XmlElement) node = node.get(0)
  return node
}

describe('typing hold plugin', () => {
  it('refuses typing while held and takes it again once released', () => {
    const { view, hold } = mount()
    hold.hold(1, 2000)
    view.dispatch(view.state.tr.insertText('typed ', 3))
    expect(view.state.doc.textContent).toBe('first words')

    hold.release(1)
    view.dispatch(view.state.tr.insertText('more ', 3))
    expect(view.state.doc.textContent).toBe('more typed first words')
  })

  it('takes the document changing under it while held', () => {
    const { view, doc, hold } = mount()
    hold.hold(1, 2000)
    firstText(doc).insert(0, 'edited ')
    expect(view.state.doc.textContent).toBe('edited first words')
  })

  it('takes a composition that ran when the hold began, whatever ProseMirror marks', () => {
    const { view, hold } = mount()
    composing(view, true)
    hold.compositionStarted()
    hold.hold(1, 2000)
    view.dispatch(view.state.tr.insertText('composed ', 3).setMeta('composition', 1))
    view.dispatch(view.state.tr.insertText('more ', 3))
    expect(view.state.doc.textContent).toBe('more composed first words')
  })

  it('takes the text ProseMirror commits after the end of a composition that ran when the hold began', () => {
    const { view, hold } = mount()
    composing(view, true)
    hold.compositionStarted()
    hold.hold(1, 2000)
    view.dispatch(view.state.tr.insertText('漢', 3).setMeta('composition', 1))

    // The plugin hears compositionend before ProseMirror, which then commits the pending text.
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(view, false)
    view.dispatch(view.state.tr.insertText('字', 4).setMeta('composition', 1))
    expect(view.state.doc.textContent).toBe('漢字first words')
  })

  it('refuses a composition that begins while held, and takes it once released', () => {
    const { view, hold } = mount()
    hold.hold(1, 2000)
    composing(view, true)
    hold.compositionStarted()
    view.dispatch(view.state.tr.insertText('composed ', 3).setMeta('composition', 1))
    expect(view.state.doc.textContent).toBe('first words')

    hold.release(1)
    view.dispatch(view.state.tr.insertText('composed ', 3).setMeta('composition', 1))
    expect(view.state.doc.textContent).toBe('composed first words')
  })

  it('refuses a new composition once the one that ran when the hold began ended', () => {
    const { view, hold } = mount()
    composing(view, true)
    hold.compositionStarted()
    hold.hold(1, 2000)
    hold.compositionEnded()
    hold.compositionStarted()
    view.dispatch(view.state.tr.insertText('composed ', 3).setMeta('composition', 2))
    expect(view.state.doc.textContent).toBe('first words')
  })

  it('queues a post-compositionend commit transaction refused during a hold instead of dropping it (#4109)', () => {
    const { view, hold } = mount()
    hold.hold(1, 2000)
    composing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん', 3).setMeta('composition', 1))
    expect(view.state.doc.textContent).toBe('first words')

    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(view, false)
    // ProseMirror commits the final text after compositionend while the hold is still active.
    view.dispatch(view.state.tr.insertText('漢字', 3).setMeta('composition', 1))
    expect(view.state.doc.textContent).toBe('first words')

    hold.release(1)
    expect(view.state.doc.textContent).toBe('漢字first words')
  })

  it('rescues committed composition text when a deferred outside edit replaces every block id (#4474)', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Bravo line.', 6)
    composing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText('日本', from - 3, from).setMeta('composition', 1))
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(view, false)

    feedOutsideEdit(doc, hold, [
      para('Alpha EXT line.'),
      para('Bravo line.'),
      para('Charlie line.')
    ])
    expect(view.state.doc.textContent).toBe('Alpha EXT line.Bravo 日本line.Charlie line.')
    expect(caret(view)).toBe('Bravo 日本line. @8')
  })

  it('rescues committed composition text when the outside edit modifies or removes the composing block', () => {
    const edited = mountNote()
    placeCaret(edited.view, 'Bravo line.', 8)
    composing(edited.view, true)
    edited.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    edited.view.dispatch(edited.view.state.tr.insertText('日本').setMeta('composition', 1))
    edited.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(edited.view, false)
    feedOutsideEdit(edited.doc, edited.hold, [
      para('Alpha line.'),
      para('Bravo row.'),
      para('Charlie line.')
    ])
    expect(edited.view.state.doc.textContent).toBe('Alpha line.Bravo row日本.Charlie line.')

    const removed = mountNote()
    placeCaret(removed.view, 'Bravo line.', 5)
    composing(removed.view, true)
    removed.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    removed.view.dispatch(removed.view.state.tr.insertText('日本').setMeta('composition', 1))
    removed.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(removed.view, false)
    feedOutsideEdit(removed.doc, removed.hold, [para('Alpha line.'), para('Charlie line.')])
    expect(removed.view.state.doc.textContent).toBe('Alpha line.日本Charlie line.')
  })

  it('does not double committed text when a non-external deferred edit preserves the composing block', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Bravo line.', 6)
    composing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('日本').setMeta('composition', 1))
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(view, false)

    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const before = Y.encodeStateVector(other)
    firstText(other).insert(0, '>> ')
    hold.applyDeferred(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, before), 'remote'))

    expect(view.state.doc.textContent).toBe('>> Alpha line.Bravo 日本line.Charlie line.')
  })

  it('does not double committed text on a later outside edit after composition settled with no deferred frames', () => {
    vi.useFakeTimers()
    try {
      const { view, doc, hold } = mountNote()
      placeCaret(view, 'Bravo line.', 6)
      composing(view, true)
      view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      view.dispatch(view.state.tr.insertText('日本').setMeta('composition', 1))
      view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(view, false)

      // Composition settles with no deferred frames; committed text reaches disk before a later outside edit.
      vi.advanceTimersByTime(50)
      feedOutsideEdit(doc, hold, [
        para('Alpha EXT line.'),
        para('Bravo 日本line.'),
        para('Charlie line.')
      ])
      expect(view.state.doc.textContent).toBe('Alpha EXT line.Bravo 日本line.Charlie line.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles cancelled composition, repeated-character overlap, and back-to-back compositions inside 50 ms', () => {
    vi.useFakeTimers()
    try {
      // Cancelled composition (Escape): no net diff, nothing replayed.
      const cancelled = mountNote()
      placeCaret(cancelled.view, 'Bravo line.', 6)
      composing(cancelled.view, true)
      cancelled.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      cancelled.view.dispatch(
        cancelled.view.state.tr.insertText('にほん').setMeta('composition', 1)
      )
      const pos = cancelled.view.state.selection.from
      cancelled.view.dispatch(
        cancelled.view.state.tr.delete(pos - 3, pos).setMeta('composition', 1)
      )
      cancelled.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(cancelled.view, false)
      feedOutsideEdit(cancelled.doc, cancelled.hold, [
        para('Alpha EXT line.'),
        para('Bravo line.'),
        para('Charlie line.')
      ])
      expect(cancelled.view.state.doc.textContent).toBe('Alpha EXT line.Bravo line.Charlie line.')

      // Repeated-character overlap + back-to-back composition inside 50 ms.
      const chained = mountNote(['Alpha', '漢漢', 'Charlie'])
      placeCaret(chained.view, '漢漢', 2)
      composing(chained.view, true)
      chained.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      chained.view.dispatch(chained.view.state.tr.insertText('漢').setMeta('composition', 1))
      chained.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(chained.view, false)

      vi.advanceTimersByTime(20)
      composing(chained.view, true)
      chained.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      chained.view.dispatch(chained.view.state.tr.insertText('字').setMeta('composition', 2))
      chained.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(chained.view, false)

      feedOutsideEdit(chained.doc, chained.hold, [para('Alpha EXT'), para('漢漢'), para('Charlie')])
      expect(chained.view.state.doc.textContent).toBe('Alpha EXT漢漢漢字Charlie')
    } finally {
      vi.useRealTimers()
    }
  })

  it('unmounting a composing editor settles synchronously without disturbing a sibling editor on the same doc', () => {
    const first = mountNote(['Shared line.'])
    const second = mountSiblingPane(first.doc, first.hold)

    try {
      composing(first.view, true)
      first.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      expect(first.hold.composing).toBe(true)

      // Destroying the non-composing sibling editor must not end the active composition.
      second.unmount()
      expect(first.hold.composing).toBe(true)

      // Destroying the composing editor settles immediately even if a feed runs on settle.
      first.hold.onCompositionSettled(() => {
        feedOutsideEdit(first.doc, first.hold, [para('Outside edit.')])
      })
      expect(() => first.editor.unmount()).not.toThrow()
      expect(first.hold.composing).toBe(false)
    } finally {
      second.cleanup()
    }
  })

  it('preserves both commits once without doubling when composition hands off across panes inside 50 ms', () => {
    vi.useFakeTimers()
    const paneA = mountNote()
    const paneB = mountSiblingPane(paneA.doc, paneA.hold)
    try {
      // Pane A composes at start of Block 2 and ends.
      placeCaret(paneA.view, 'Bravo line.', 0)
      composing(paneA.view, true)
      paneA.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      paneA.view.dispatch(paneA.view.state.tr.insertText('日本').setMeta('composition', 1))
      paneA.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(paneA.view, false)

      // Within 50 ms settle window, Pane B starts composing at end of Block 2 and ends.
      vi.advanceTimersByTime(20)
      placeCaret(paneB.view, '日本Bravo line.', 13)
      composing(paneB.view, true)
      paneB.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      paneB.view.dispatch(paneB.view.state.tr.insertText('漢字').setMeta('composition', 2))
      paneB.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(paneB.view, false)

      // Deferred outside edit drains on settle: both commits survive once with zero doubling.
      paneA.hold.onCompositionSettled(() => {
        feedOutsideEdit(paneA.doc, paneA.hold, [
          para('Alpha EXT line.'),
          para('Bravo line.'),
          para('Charlie line.')
        ])
      })
      vi.advanceTimersByTime(50)

      expect(paneA.view.state.doc.textContent).toBe(
        'Alpha EXT line.日本Bravo line.漢字Charlie line.'
      )
      expect(paneB.view.state.doc.textContent).toBe(
        'Alpha EXT line.日本Bravo line.漢字Charlie line.'
      )
    } finally {
      paneB.cleanup()
      vi.useRealTimers()
    }
  })

  it('does not cut Pane B active composition when Pane A unmounts after a 50 ms handoff', () => {
    vi.useFakeTimers()
    const paneA = mountNote()
    const paneB = mountSiblingPane(paneA.doc, paneA.hold)
    const settled = vi.fn(() => {
      feedOutsideEdit(paneA.doc, paneA.hold, [
        para('Alpha EXT line.'),
        para('Bravo line.'),
        para('Charlie line.')
      ])
    })
    paneA.hold.onCompositionSettled(settled)
    try {
      placeCaret(paneA.view, 'Bravo line.', 6)
      composing(paneA.view, true)
      paneA.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      paneA.view.dispatch(paneA.view.state.tr.insertText('日本').setMeta('composition', 1))
      paneA.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(paneA.view, false)

      // Pane B takes over composing within the 50 ms window.
      vi.advanceTimersByTime(20)
      placeCaret(paneB.view, 'Charlie line.', 8)
      composing(paneB.view, true)
      paneB.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      paneB.view.dispatch(paneB.view.state.tr.insertText('かんじ').setMeta('composition', 2))

      // Pane A unmounts while Pane B is actively composing -> must NOT settle or drain!
      paneA.editor.unmount()
      expect(paneA.hold.composing).toBe(true)
      expect(settled).not.toHaveBeenCalled()

      // Pane B finishes and settles -> both commits survive once.
      const { from } = paneB.view.state.selection
      paneB.view.dispatch(
        paneB.view.state.tr.insertText('漢字', from - 3, from).setMeta('composition', 2)
      )
      paneB.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      composing(paneB.view, false)
      vi.advanceTimersByTime(50)

      expect(settled).toHaveBeenCalledTimes(1)
      expect(paneB.view.state.doc.textContent).toBe(
        'Alpha EXT line.Bravo 日本line.Charlie 漢字line.'
      )
    } finally {
      paneB.cleanup()
      vi.useRealTimers()
    }
  })

  it('does not delete a surviving identical sibling block when a local block deletion settles with a non-external update', () => {
    const { editor, view, doc, hold } = mountNote(['Alpha', 'Echo', 'Echo', 'Echo', 'Tail'])
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const before = Y.encodeStateVector(other)

    composing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    editor.removeBlocks([editor.document[1]])
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(view, false)

    lastText(topBlocks(other)).insert(4, '!')
    hold.applyDeferred(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, before), 'remote'))

    const texts: string[] = []
    view.state.doc.descendants((node) => {
      if (node.isTextblock) texts.push(node.textContent)
      return !node.isTextblock
    })
    expect(texts).toEqual(['Alpha', 'Echo', 'Echo', 'Tail!'])
  })

  it('does not duplicate a locally inserted block when a non-external update deletes the preceding block', () => {
    const { editor, view, doc, hold } = mountNote(['Alpha', 'Charlie'])
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const before = Y.encodeStateVector(other)

    composing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    editor.insertBlocks([para('Inserted')], editor.document[0], 'after')
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    composing(view, false)

    // Remote window deletes the preceding 'Alpha' block while 'Inserted' survives via Yjs merge.
    topBlocks(other).delete(0, 1)
    hold.applyDeferred(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, before), 'remote'))

    const texts: string[] = []
    view.state.doc.descendants((node) => {
      if (node.isTextblock) texts.push(node.textContent)
      return !node.isTextblock
    })
    expect(texts).toEqual(['Inserted', 'Charlie'])
  })

  it('ends the composition of an editor that goes mid-composition, so no barrier waits for it', async () => {
    const { view, hold } = mount()
    composing(view, true)
    hold.compositionStarted()
    unmountTestEditors()
    await expect(hold.whenNotComposing(0)).resolves.toBe(true)
  })

  it('refuses undo and redo while held and undoes again once released', () => {
    const { view, doc, hold } = mount()
    const undoManager = yUndoPluginKey.getState(view.state)?.undoManager
    undoManager?.stopCapturing()
    view.dispatch(view.state.tr.insertText('typed ', 3))
    undoManager?.stopCapturing()
    view.dispatch(view.state.tr.insertText('more ', 3))
    undo(view.state)
    expect(view.state.doc.textContent).toBe('typed first words')
    let updates = 0
    doc.on('update', () => updates++)

    hold.hold(1, 2000)
    undo(view.state)
    redo(view.state)
    expect(updates).toBe(0)
    expect(view.state.doc.textContent).toBe('typed first words')

    hold.release(1)
    expect(undo(view.state)).toBe(true)
    expect(view.state.doc.textContent).toBe('first words')
  })
})

function mountSiblingPane(doc: Y.Doc, hold: TypingHold) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- app schema through default BlockNoteEditor surface
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(doc.getXmlFragment(CRDT_FRAGMENT_NAME), { schema: editorSchema })
  ) as unknown as BlockNoteEditor
  editor.mount(el)
  registerEditorPlugin(editor, createTypingHoldPlugin(hold))
  let unmounted = false
  const unmount = () => {
    if (unmounted) return
    unmounted = true
    editor.unmount()
  }
  return {
    editor,
    view: editor._tiptapEditor.view,
    unmount,
    cleanup: () => {
      unmount()
      el.remove()
    }
  }
}

function mountNote(
  blocks: Array<string | PartialBlock> = ['Alpha line.', 'Bravo line.', 'Charlie line.']
) {
  // Put after the editor's empty block, which then goes: ProseMirror puts new blocks' DOM before
  // the blocks they replace, and jsdom walks every earlier sibling of a node it inserts before, so
  // replacing the empty block with 5,000 costs their square.
  const mounted = mountTestEditor([])
  const [empty] = mounted.editor.document
  mounted.editor.insertBlocks(
    blocks.map((block) => (typeof block === 'string' ? para(block) : block)),
    empty,
    'after'
  )
  mounted.editor.removeBlocks([empty])
  const hold = typingHoldOf(mounted.doc)
  registerEditorPlugin(mounted.editor, createTypingHoldPlugin(hold))
  return { ...mounted, hold }
}

/** The app's schema, unmounted: it turns the file's blocks into the core's Yjs, with no DOM. */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- as mountTestEditor: the app schema through the default BlockNoteEditor surface; the two schema generics do not unify
const schemaEditor = BlockNoteEditor.create({ schema: editorSchema }) as unknown as BlockNoteEditor

/**
 * The outside edit as the core feeds it (`replace_doc_body`, Electron's `replaceDocBody`): the
 * whole body deleted and the file's blocks, with new ids, put in its place, as one frame.
 */
function feedOutsideEdit(doc: Y.Doc, hold: TypingHold, blocks: PartialBlock[]): void {
  const core = new Y.Doc()
  Y.applyUpdate(core, Y.encodeStateAsUpdate(doc))
  const before = Y.encodeStateVector(core)
  const file = blocksToYDoc(schemaEditor, blocks, CRDT_FRAGMENT_NAME).getXmlFragment(
    CRDT_FRAGMENT_NAME
  )
  const body = core.getXmlFragment(CRDT_FRAGMENT_NAME)
  core.transact(() => {
    body.delete(0, body.length)
    body.insert(
      0,
      file.toArray().map((node) => node.clone())
    )
  })
  hold.feed(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(core, before), 'remote'))
}

function placeCaret(view: EditorView, text: string, offset: number): void {
  let at = -1
  view.state.doc.descendants((node, pos) => {
    if (at === -1 && node.isTextblock && node.textContent === text) at = pos + 1 + offset
    return at === -1
  })
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)))
}

/** The caret at `offset` of the text of the `index`th top-level block. */
function placeCaretInBlock(view: EditorView, index: number, offset: number): void {
  let at = -1
  let seen = 0
  view.state.doc.descendants((node, pos) => {
    if (at === -1 && node.isTextblock && seen++ === index) at = pos + 1 + offset
    return at === -1
  })
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)))
}

function blockIdAtCaret(view: EditorView): unknown {
  const { $head } = view.state.selection
  return $head.node($head.depth - 1).attrs.id
}

/** The note's top-level blocks, as the core holds them. */
function topBlocks(doc: Y.Doc): Y.XmlElement {
  const group = doc.getXmlFragment(CRDT_FRAGMENT_NAME).get(0)
  if (!(group instanceof Y.XmlElement)) throw new Error('no block group')
  return group
}

function lastText(blocks: Y.XmlElement): Y.XmlText {
  let node = blocks.get(blocks.length - 1)
  while (node instanceof Y.XmlElement) node = node.get(0)
  return node
}

const heading = (text: string, level: number): PartialBlock => ({
  type: 'heading',
  props: { level },
  content: text
})

function caret(view: EditorView): string {
  const { $head } = view.state.selection
  return `${$head.parent.textContent} @${$head.parentOffset}`
}

describe('the outside edit frame', () => {
  it('keeps a caret before the changed range', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Alpha line.', 11)
    feedOutsideEdit(doc, hold, [
      para('Alpha line.'),
      para('Bravo EXT line.'),
      para('Charlie line.')
    ])
    expect(view.state.doc.textContent).toBe('Alpha line.Bravo EXT line.Charlie line.')
    expect(caret(view)).toBe('Alpha line. @11')
  })

  it('keeps a caret after the changed range', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Charlie line.', 7)
    feedOutsideEdit(doc, hold, [
      para('Alpha line.'),
      para('Bravo EXT line.'),
      para('Charlie line.')
    ])
    expect(caret(view)).toBe('Charlie line. @7')
  })

  it('moves a caret inside the changed range to the end of its new text', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Bravo line.', 8)
    feedOutsideEdit(doc, hold, [para('Alpha line.'), para('Bravo row.'), para('Charlie line.')])
    expect(caret(view)).toBe('Bravo row. @9')
  })

  it('keeps a caret in a block the edit appends to, with the appended text before it', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Alpha line.', 6)
    feedOutsideEdit(doc, hold, [
      para('Alpha line. tail'),
      para('Bravo line.'),
      para('Charlie line.')
    ])
    expect(caret(view)).toBe('Alpha line. tail @6')
  })

  it('moves the caret of a block the edit removed to the nearest block', () => {
    const { view, doc, hold } = mountNote()
    placeCaret(view, 'Bravo line.', 3)
    feedOutsideEdit(doc, hold, [para('Alpha line.'), para('Charlie line.')])
    expect(view.state.doc.textContent).toBe('Alpha line.Charlie line.')
    expect(caret(view)).toBe('Charlie line. @0')
  })

  it('keeps a caret between two changes of one edit', () => {
    const { view, doc, hold } = mountNote(['Alpha', 'Bravo line', 'Charlie line'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('AlphaX'), para('Bravo line'), para('Charlie lineY')])
    expect(view.state.doc.textContent).toBe('AlphaXBravo lineCharlie lineY')
    expect(caret(view)).toBe('Bravo line @3')
    const ids: unknown[] = []
    view.state.doc.descendants((node) => {
      if (node.type.name === 'blockContainer') ids.push(node.attrs.id)
    })
    expect(ids).toHaveLength(3)
    expect(ids.every((id) => typeof id === 'string' && id !== '')).toBe(true)
  })

  it('keeps a caret in its block when the edit changes every block', () => {
    const { view, doc, hold } = mountNote(['Alpha', 'Bravo line', 'Charlie line'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('Alpha.'), para('Bravo line.'), para('Charlie line.')])
    expect(caret(view)).toBe('Bravo line. @3')
  })

  it('keeps a caret between a block the edit inserts and one it removes', () => {
    const { view, doc, hold } = mountNote(['Alpha', 'Bravo line', 'Charlie line', 'Delta'])
    placeCaret(view, 'Charlie line', 4)
    feedOutsideEdit(doc, hold, [
      para('Intro'),
      para('Alpha'),
      para('Bravo line'),
      para('Charlie line')
    ])
    expect(caret(view)).toBe('Charlie line @4')
  })
})

describe('the outside edit frame, block changes', () => {
  it('keeps a caret in a paragraph the edit turns into a heading', () => {
    const { view, doc, hold } = mountNote(['A', 'Bravo line', 'C'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('A'), heading('Bravo line', 2), para('CX')])
    expect(view.state.selection.$head.parent.type.name).toBe('heading')
    expect(caret(view)).toBe('Bravo line @3')
  })

  it('keeps a caret in a heading whose level the edit changes', () => {
    const { view, doc, hold } = mountNote(['A', heading('Bravo line', 2), 'C'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('A'), heading('Bravo line', 3), para('CX')])
    expect(view.state.selection.$head.parent.attrs.level).toBe(3)
    expect(caret(view)).toBe('Bravo line @3')
  })

  it('keeps a caret in a paragraph the edit turns into a list item and appends to', () => {
    const { view, doc, hold } = mountNote(['A', 'Bravo line', 'C'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [
      para('A'),
      { type: 'bulletListItem', content: 'Bravo line!' },
      para('C')
    ])
    expect(view.state.selection.$head.parent.type.name).toBe('bulletListItem')
    expect(caret(view)).toBe('Bravo line! @3')
  })

  it('keeps a caret in a block the edit changes when it also inserts a block above it', () => {
    const { view, doc, hold } = mountNote(['A', 'Bravo line', 'C'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('A'), para('New'), para('Bravo line!'), para('C')])
    expect(caret(view)).toBe('Bravo line! @3')
  })

  it('keeps a caret in a block the edit changes when it also inserts a block below it', () => {
    const { view, doc, hold } = mountNote(['A', 'Bravo line', 'C'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('A'), para('So Bravo line'), para('New'), para('C')])
    expect(caret(view)).toBe('So Bravo line @6')
  })

  it('keeps a caret in a block the edit changes when it also removes the block above it', () => {
    const { view, doc, hold } = mountNote(['A', 'Old', 'Bravo line', 'C'])
    placeCaret(view, 'Bravo line', 3)
    feedOutsideEdit(doc, hold, [para('A'), para('Bravo line!'), para('C')])
    expect(caret(view)).toBe('Bravo line! @3')
  })

  it.each([
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3]
  ])('maps a caret at %i of a block that loses a repeated letter to %i', (from, to) => {
    const { view, doc, hold } = mountNote(['Alpha', 'xaab'])
    placeCaret(view, 'xaab', from)
    feedOutsideEdit(doc, hold, [para('Intro'), para('Alpha'), para('xab')])
    expect(caret(view)).toBe(`xab @${to}`)
  })

  it('keeps a caret in its unchanged block past the block edit cap', () => {
    const texts = Array.from({ length: 5000 }, (_, i) => `Block number ${i}`)
    const { view, doc, hold } = mountNote(texts)
    placeCaret(view, 'Block number 2500', 3)
    // An empty block after every 4th: more block insertions than the diff follows.
    feedOutsideEdit(
      doc,
      hold,
      texts.flatMap((text, i) => (i % 4 === 3 ? [para(text), para('')] : [para(text)]))
    )
    expect(caret(view)).toBe('Block number 2500 @3')
  })
})

describe('the outside edit frame, with the anchor plugin', () => {
  // The plugins in either order: ContentArea registers the anchor plugin first.
  it.each([
    ['anchor plugin first', true],
    ['typing hold plugin first', false]
  ])(
    'lets the anchor plugin move a caret out of an anchor the edit adds (%s)',
    (_order, anchorFirst) => {
      const mounted = mountTestEditor([para('A'), para('Bravo line'), para('C')])
      const { view, doc, editor } = mounted
      const hold = typingHoldOf(doc)
      const plugins = [createAnchorVisibilityPlugin(), createTypingHoldPlugin(hold)]
      for (const plugin of anchorFirst ? plugins : plugins.toReversed()) {
        registerEditorPlugin(editor, plugin)
      }
      // A cap on the rounds of appended transactions, so a loop between the two fails, not hangs.
      let rounds = 0
      registerEditorPlugin(
        editor,
        new Plugin({
          appendTransaction() {
            if (++rounds > 100) throw new Error('appended transactions do not settle')
            return null
          }
        })
      )
      placeCaret(view, 'Bravo line', 10)
      rounds = 0

      expect(() =>
        feedOutsideEdit(doc, hold, [para('A'), para('Bravo line ^abcd123'), para('C')])
      ).not.toThrow()
      expect(rounds).toBeLessThanOrEqual(100)
      expect(caret(view)).toBe('Bravo line ^abcd123 @10')
    }
  )
})

describe("another window's frame", () => {
  it('keeps the caret in its block, as y-prosemirror maps it, when it changes two places', () => {
    const { view, doc } = mountNote(['Echo', 'Echo', 'Tail'])
    placeCaretInBlock(view, 1, 2)
    const caretBlock = blockIdAtCaret(view)

    // Another window puts an `Echo` block on top and edits the last one, both in one frame. By
    // content alone the caret's `Echo` is the first; the frame keeps it the second one.
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const before = Y.encodeStateVector(other)
    const blocks = topBlocks(other)
    const echo = topBlocks(mountTestEditor([para('Echo')]).doc).get(0)
    other.transact(() => {
      blocks.insert(0, [echo.clone()])
      lastText(blocks).insert(4, 'Z')
    })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, before), 'remote')

    expect(view.state.doc.textContent).toBe('EchoEchoEchoTailZ')
    expect(blockIdAtCaret(view)).toBe(caretBlock)
    expect(caret(view)).toBe('Echo @2')
  })
})
