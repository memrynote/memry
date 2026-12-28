import { BlockNoteEditor } from '@blocknote/core'
import { EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProsemirrorBinding, redo, undo, ySyncPluginKey, yUndoPluginKey } from 'y-prosemirror'
import * as Y from 'yjs'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'

vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({ domain: '', title: '', favicon: '' })
}))

import { WritingToolsSession } from '../writing-tools/writing-tools-session'
import { withCollaborationIfLive } from './collaboration-options'
import { editorSchema } from './editor-schema'
import { DUPLICATE_BLOCK_PLUGIN_KEY, createNoteEditorExtensions } from './note-editor-extensions'
import { hasEditorPlugin, registerEditorPluginBatch } from './register-editor-plugin'

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLElement; doc: Y.Doc }> = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const { editor, el, doc } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
    doc.destroy()
  }
})

function pluginKeyName(plugin: Plugin): string {
  const key = plugin.spec.key
  if (key && typeof key === 'object' && 'key' in key && typeof key.key === 'string') {
    return key.key
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ProseMirror assigns runtime `key` string on every Plugin instance
  return (plugin as unknown as { key?: string }).key ?? ''
}

function createPopulatedDoc(blockCount = 20): Y.Doc {
  const doc = new Y.Doc()
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const seed = BlockNoteEditor.create(
    withCollaborationIfLive(fragment, { schema: editorSchema })
  ) as unknown as BlockNoteEditor
  const el = document.createElement('div')
  document.body.appendChild(el)
  seed.mount(el)
  seed.replaceBlocks(
    seed.document,
    Array.from({ length: blockCount }, (_, i) => ({
      type: i === 0 ? ('heading' as const) : ('paragraph' as const),
      content: i === 0 ? 'Title heading' : `Paragraph line ${i}`
    }))
  )
  seed.unmount()
  el.remove()
  return doc
}

function mountNoteEditor(doc: Y.Doc, options?: { withWritingTools?: boolean }) {
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const writingTools = options?.withWritingTools
    ? new WritingToolsSession(
        vi.fn().mockResolvedValue({ variants: [] }),
        (pos, total) => `${pos}/${total}`,
        true
      )
    : null
  const extension = createNoteEditorExtensions({
    noteId: 'note-1',
    yjsDoc: doc,
    yjsFragment: fragment,
    isReviewEnabled: true,
    writingTools,
    getTaskIndentOptions: () => ({ nested: false, parents: new Map() }),
    onInternalLinkClick: () => {},
    onAcceptDatePill: () => {},
    getReviewMarks: () => [],
    getReviewPlainMarkdown: () => '',
    getReviewEditorOffset: () => null,
    onFootnoteHover: () => {},
    getTagColor: () => 'blue',
    bulletCollapseLabels: {
      expand: 'Expand',
      collapse: 'Collapse',
      expandSection: 'Expand section',
      collapseSection: 'Collapse section'
    },
    checklistCancelLabels: { canceled: 'Canceled' }
  })

  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(fragment, {
      schema: editorSchema,
      extensions: [extension]
    })
  ) as unknown as BlockNoteEditor

  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  mounted.push({ editor, el, doc })

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote exposes tiptap on an internal field
  const tiptap = (
    editor as unknown as {
      _tiptapEditor: { view: any; state: EditorState; registerPlugin: (...args: any[]) => void }
    }
  )._tiptapEditor
  return { editor, tiptap, view: tiptap.view, el, writingTools }
}

describe('createNoteEditorExtensions', () => {
  it('mounts a populated collaborative note with 1 initial Yjs render and 0 reconfigures', () => {
    const doc = createPopulatedDoc(25)

    const forceRerenderSpy = vi.spyOn(ProsemirrorBinding.prototype, '_forceRerender')
    const initViewSpy = vi.spyOn(ProsemirrorBinding.prototype, 'initView')
    const reconfigureSpy = vi.spyOn(EditorState.prototype, 'reconfigure')

    const { editor, tiptap, el, writingTools } = mountNoteEditor(doc, { withWritingTools: true })
    const registerSpy = vi.spyOn(tiptap, 'registerPlugin')

    // Attaching writing tools on an editor built with `createNoteEditorExtensions`
    // must reuse the pre-registered plugin with zero extra reconfigures.
    const detachWritingTools = writingTools?.attach({ editor, doc, container: el })

    expect(forceRerenderSpy).toHaveBeenCalledTimes(1)
    expect(initViewSpy).toHaveBeenCalledTimes(1)
    // TipTap itself performs at most 1 internal reconfigure during mount; zero
    // post-mount registerPlugin / reconfigure cascades occur.
    expect(reconfigureSpy.mock.calls.length).toBeLessThanOrEqual(1)
    expect(registerSpy).toHaveBeenCalledTimes(0)
    expect(editor.document).toHaveLength(25)

    reconfigureSpy.mockClear()
    detachWritingTools?.()
    expect(reconfigureSpy).toHaveBeenCalledTimes(0)
  })

  it('preserves exact prepended and appended plugin ordering invariants', () => {
    const doc = createPopulatedDoc(3)
    const { tiptap } = mountNoteEditor(doc, { withWritingTools: true })
    const keys = tiptap.state.plugins.map(pluginKeyName)

    const expectedPrefixes = [
      'duplicateBlock$',
      'collapsedHeadingShift$',
      'autoCloseBrackets$',
      'wikiLinkEdit$',
      'dateMentionGhost$',
      'windowFocus$',
      'multiBlockIndent$'
    ]
    const firstMemryIdx = keys.findIndex((k) => k.startsWith('duplicateBlock$'))
    expect(firstMemryIdx).toBeGreaterThanOrEqual(0)
    expect(firstMemryIdx).toBeLessThanOrEqual(1)
    const actualSlice = keys.slice(firstMemryIdx, firstMemryIdx + expectedPrefixes.length)
    for (let i = 0; i < expectedPrefixes.length; i++) {
      expect(
        actualSlice[i]?.startsWith(expectedPrefixes[i]),
        `expected ${actualSlice[i]} to start with ${expectedPrefixes[i]}`
      ).toBe(true)
    }

    const indexOf = (prefix: string) => keys.findIndex((k) => k.startsWith(prefix))
    // Prepended plugins must sit ahead of BlockNote/TipTap keymaps, uniqueID, focusEvents, and y-sync.
    expect(indexOf('dateMentionGhost')).toBeLessThan(indexOf('multiBlockIndent'))
    expect(indexOf('windowFocus')).toBeLessThan(indexOf('focusEvents'))
    expect(indexOf('multiBlockIndent')).toBeLessThan(indexOf('uniqueID'))
    expect(indexOf('multiBlockIndent')).toBeLessThan(indexOf('y-sync'))

    // Appended plugins must sit after y-sync and y-undo.
    const ySyncIdx = indexOf('y-sync')
    const yUndoIdx = indexOf('y-undo')
    expect(ySyncIdx).toBeGreaterThan(-1)
    expect(yUndoIdx).toBeGreaterThan(-1)
    const afterCollab = Math.max(ySyncIdx, yUndoIdx)

    for (const appended of [
      'portalUsageChip',
      'criticMarkupDecorations',
      'wikiLinkBroken',
      'wikiLinkCard',
      'anchorVisibility',
      'blockDirection',
      'portalTrailingParagraph',
      'typingHold',
      'footnotes',
      'hashTagInline',
      'bulletCollapse',
      'inlineCheckboxComplete',
      'writingTools'
    ]) {
      expect(indexOf(appended), `${appended} should be appended after ySync/yUndo`).toBeGreaterThan(
        afterCollab
      )
    }

    expect(hasEditorPlugin({ _tiptapEditor: tiptap }, DUPLICATE_BLOCK_PLUGIN_KEY)).toBe(true)
  })

  it('keeps collaborative undo/redo and remote Yjs updates working across rapid note switches', () => {
    const docA = createPopulatedDoc(5)
    const docB = createPopulatedDoc(5)

    const forceRerenderSpy = vi.spyOn(ProsemirrorBinding.prototype, '_forceRerender')
    const first = mountNoteEditor(docA)
    expect(forceRerenderSpy).toHaveBeenCalledTimes(1)

    // Local edit -> undo -> redo
    const historyA = yUndoPluginKey.getState(first.view.state)
    expect(historyA).toBeDefined()
    historyA?.undoManager.stopCapturing()
    first.editor.updateBlock(first.editor.document[1], { content: 'Edited locally' })
    expect(first.view.state.doc.textContent).toContain('Edited locally')
    expect(undo(first.view.state)).toBe(true)
    expect(first.view.state.doc.textContent).not.toContain('Edited locally')
    expect(redo(first.view.state)).toBe(true)
    expect(first.view.state.doc.textContent).toContain('Edited locally')

    // Remote Yjs update arriving on the open note
    const syncState = ySyncPluginKey.getState(first.view.state)
    expect(syncState?.type).toBeDefined()
    const peerDoc = new Y.Doc()
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(docA))
    const peerFragment = peerDoc.getXmlFragment(CRDT_FRAGMENT_NAME)
    const findFirstXmlText = (node: Y.XmlFragment | Y.XmlElement): Y.XmlText | null => {
      for (const child of node.toArray()) {
        if (child instanceof Y.XmlText) return child
        if (child instanceof Y.XmlElement) {
          const found = findFirstXmlText(child)
          if (found) return found
        }
      }
      return null
    }
    const yText = findFirstXmlText(peerFragment)
    expect(yText).not.toBeNull()
    peerDoc.transact(() => yText?.insert(yText.length, ' [remote]'), 'remote-peer')
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(peerDoc, Y.encodeStateVector(docA)), 'remote')
    expect(first.view.state.doc.textContent).toContain('[remote]')
    peerDoc.destroy()

    // Switch to Note B (unmount Note A, mount Note B): 1 render for Note B
    first.editor.unmount()
    first.el.remove()
    forceRerenderSpy.mockClear()

    const second = mountNoteEditor(docB)
    expect(forceRerenderSpy).toHaveBeenCalledTimes(1)
    expect(second.editor.document).toHaveLength(5)
  })
})

describe('registerEditorPluginBatch', () => {
  it('registers prepended and appended plugins in a single reconfigure and preserves undo', () => {
    const doc = createPopulatedDoc(3)
    const { editor, view } = mountNoteEditor(doc)
    const basePlugins = view.state.plugins

    const preA = new Plugin({ key: new PluginKey('batchPreA') })
    const preB = new Plugin({ key: new PluginKey('batchPreB') })
    const postA = new Plugin({ key: new PluginKey('batchPostA') })
    const postB = new Plugin({ key: new PluginKey('batchPostB') })

    const reconfigureSpy = vi.spyOn(EditorState.prototype, 'reconfigure')
    const cleanup = registerEditorPluginBatch(editor, {
      prepend: [preA, preB],
      append: [postA, postB]
    })

    expect(reconfigureSpy).toHaveBeenCalledTimes(1)
    expect(view.state.plugins.slice(0, 2)).toEqual([preA, preB])
    expect(view.state.plugins.slice(-2)).toEqual([postA, postB])
    expect(view.state.plugins).toHaveLength(basePlugins.length + 4)

    const history = yUndoPluginKey.getState(view.state)
    history?.undoManager.stopCapturing()
    editor.updateBlock(editor.document[1], { content: 'After batch' })
    expect(undo(view.state)).toBe(true)
    expect(view.state.doc.textContent).not.toContain('After batch')

    reconfigureSpy.mockClear()
    cleanup?.()
    expect(reconfigureSpy).toHaveBeenCalledTimes(1)
    expect(view.state.plugins).toEqual(basePlugins)
  })
})
