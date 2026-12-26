/**
 * End-to-end renderer regressions for IME composition colliding with outside file edits and
 * remote updates (#4474, #4109): real BlockNoteEditor + createTypingHoldPlugin + YjsIpcProvider
 * against a fake editor host.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { BlockNoteEditor, type PartialBlock } from '@blocknote/core'
import { blocksToYDoc } from '@blocknote/core/yjs'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

interface TestChannel {
  onmessage: (data: ArrayBuffer) => void
}

const host = vi.hoisted(() => ({
  doc: null as unknown as Y.Doc,
  channel: null as TestChannel | null,
  sent: [] as Array<{ command: string; update: Uint8Array }>,
  calls: [] as string[]
}))

vi.mock('@tauri-apps/api/core', async () => {
  const Yjs = await import('yjs')
  return {
    Channel: class {
      constructor(public onmessage: (data: ArrayBuffer) => void = () => {}) {}
    },
    invoke: vi.fn(async (command: string, args: unknown) => {
      if (command === 'crdt_open_doc') {
        const { onUpdate } = args as { onUpdate: TestChannel }
        host.channel = onUpdate
        host.calls.push('open')
        const state = Yjs.encodeStateAsUpdate(host.doc)
        const vector = Yjs.encodeStateVector(host.doc)
        const json = new TextEncoder().encode(
          JSON.stringify({ needsSeed: false, stateLength: state.length, readOnly: null })
        )
        const bytes = new Uint8Array(4 + json.length + state.length + vector.length)
        new DataView(bytes.buffer).setUint32(0, json.length, false)
        bytes.set(json, 4)
        bytes.set(state, 4 + json.length)
        bytes.set(vector, 4 + json.length + state.length)
        return bytes.buffer
      }
      const update = args as Uint8Array
      host.sent.push({ command, update })
      Yjs.applyUpdate(host.doc, update, 'window')
      host.calls.push('apply')
      return new ArrayBuffer(0)
    })
  }
})

vi.mock('../../../../../generated/bindings', () => ({
  commands: {
    crdtCloseDoc: async () => {
      host.calls.push('close')
      return null
    },
    crdtTypingSent: async (barrier: number) => {
      host.calls.push(`typing-sent ${barrier}`)
      return null
    }
  },
  events: {
    crdtProviderResetEvent: { listen: async () => () => {} },
    crdtProviderReadyEvent: { listen: async () => () => {} },
    vaultLocksChangedEvent: { listen: async () => () => {} }
  }
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/logger', () => {
  const quiet = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
    log: vi.fn()
  })
  return { log: quiet(), createLogger: quiet }
})
vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({ domain: '', title: '', favicon: '' })
}))

import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { typingHoldOf } from '@/sync/typing-hold'
import { YjsIpcProvider } from '@/sync/yjs-ipc-provider'
import { withCollaborationIfLive } from './collaboration-options'
import { editorSchema } from './editor-schema'
import { para } from './portal/portal-test-editor'
import { registerEditorPlugin } from './register-editor-plugin'
import { createTypingHoldPlugin } from './typing-hold-plugin'

const BARRIER_FRAME = 5
const RELEASE_FRAME = 6
const EXTERNAL_ORIGIN = 2

// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- app schema through default BlockNoteEditor surface
const schemaEditor = BlockNoteEditor.create({ schema: editorSchema }) as unknown as BlockNoteEditor

const cleanups: Array<() => void> = []

function makeHostDoc(texts: string[]): Y.Doc {
  const blocks: PartialBlock[] = texts.map((text) => para(text))
  return blocksToYDoc(schemaEditor, blocks, CRDT_FRAGMENT_NAME)
}

function barrierFrame(kind: number, barrier: number): ArrayBuffer {
  const bytes = new Uint8Array(5)
  bytes[0] = kind
  new DataView(bytes.buffer).setUint32(1, barrier, true)
  return bytes.buffer
}

function sendOutsideEdit(texts: string[], barrier = 1): void {
  const before = Y.encodeStateVector(host.doc)
  const file = makeHostDoc(texts).getXmlFragment(CRDT_FRAGMENT_NAME)
  const body = host.doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  host.doc.transact(() => {
    body.delete(0, body.length)
    body.insert(
      0,
      file
        .toArray()
        .filter(
          (node): node is Y.XmlElement | Y.XmlText =>
            node instanceof Y.XmlElement || node instanceof Y.XmlText
        )
        .map((node) => node.clone())
    )
  })
  const update = Y.encodeStateAsUpdate(host.doc, before)
  const bytes = new Uint8Array(update.length + 1)
  bytes[0] = EXTERNAL_ORIGIN
  bytes.set(update, 1)
  host.channel?.onmessage(bytes.buffer)
  host.channel?.onmessage(barrierFrame(RELEASE_FRAME, barrier))
}

function setComposing(view: EditorView, value: boolean): void {
  Object.defineProperty(view, 'composing', { configurable: true, get: () => value })
}

function placeCaret(view: EditorView, text: string, offset: number): void {
  let at = -1
  view.state.doc.descendants((node, pos) => {
    if (at === -1 && node.isTextblock && node.textContent === text) at = pos + 1 + offset
    return at === -1
  })
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)))
}

function blockTexts(view: EditorView): string[] {
  const texts: string[] = []
  view.state.doc.descendants((node) => {
    if (node.isTextblock) texts.push(node.textContent)
    return !node.isTextblock
  })
  return texts
}

function storedTexts(): string[] {
  const texts: string[] = []
  const walk = (node: Y.XmlElement | Y.XmlFragment): void => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) texts.push(child.toString())
      else if (child instanceof Y.XmlElement) walk(child)
    }
  }
  walk(host.doc.getXmlFragment(CRDT_FRAGMENT_NAME))
  return texts
}

function blockIdAtCaret(view: EditorView): unknown {
  const { $head } = view.state.selection
  return $head.node($head.depth - 1).attrs.id
}

async function settle(cycles = 30): Promise<void> {
  for (let i = 0; i < cycles; i += 1) await Promise.resolve()
}

async function openEditor(texts = ['Alpha line.', 'Bravo line.', 'Charlie line.']) {
  host.doc = makeHostDoc(texts)
  const doc = new Y.Doc()
  const provider = new YjsIpcProvider({ noteId: 'note-ime', doc })
  await provider.connect()
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- app schema through default BlockNoteEditor surface
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(fragment, { schema: editorSchema })
  ) as unknown as BlockNoteEditor
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  const hold = typingHoldOf(doc)
  registerEditorPlugin(editor, createTypingHoldPlugin(hold))
  const view = editor._tiptapEditor.view
  cleanups.push(() => {
    editor.unmount()
    el.remove()
    provider.destroy()
    hold.release()
    doc.destroy()
  })
  return { doc, provider, editor, view, hold }
}

beforeEach(() => {
  host.channel = null
  host.sent = []
  host.calls = []
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('IME composition under concurrent outside edits (#4474)', () => {
  it('keeps the composing block intact through a timed-out barrier and rescues committed kanji', async () => {
    vi.useFakeTimers()
    const { view } = await openEditor()
    placeCaret(view, 'Bravo line.', 6)
    const composingBlockBefore = blockIdAtCaret(view)

    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))
    await vi.advanceTimersByTimeAsync(100)
    // Raw preedit must never reach the host while composing.
    expect(host.sent).toEqual([])

    // Outside edit barrier arrives and times out after 1500 ms while user is still choosing a candidate.
    host.channel?.onmessage(barrierFrame(BARRIER_FRAME, 1))
    await vi.advanceTimersByTimeAsync(1500)
    sendOutsideEdit(['Alpha EXT line.', 'Bravo line.', 'Charlie line.'], 1)
    await vi.advanceTimersByTimeAsync(200)

    // The composing block and DOM must stay untouched while composition is still active.
    expect(blockIdAtCaret(view)).toBe(composingBlockBefore)
    expect(blockTexts(view)).toEqual(['Alpha line.', 'Bravo にほんline.', 'Charlie line.'])

    // User commits kanji, then ProseMirror flushes the final text within the 50 ms settle window.
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText('日本', from - 3, from).setMeta('composition', 1))
    await vi.advanceTimersByTimeAsync(29)
    expect(blockIdAtCaret(view)).toBe(composingBlockBefore)
    expect(host.sent).toEqual([])

    // At 50 ms settle, the deferred outside edit applies, committed kanji is rescued, and host converges.
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(blockTexts(view)).toEqual(['Alpha EXT line.', 'Bravo 日本line.', 'Charlie line.'])
    expect(storedTexts()).toEqual(['Alpha EXT line.', 'Bravo 日本line.', 'Charlie line.'])
  })

  it('preserves both the outside edit and committed kanji when the outside edit modifies the composing block', async () => {
    vi.useFakeTimers()
    const { view } = await openEditor()
    placeCaret(view, 'Bravo line.', 8)
    const composingBlockBefore = blockIdAtCaret(view)

    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))

    host.channel?.onmessage(barrierFrame(BARRIER_FRAME, 1))
    await vi.advanceTimersByTimeAsync(1500)
    sendOutsideEdit(['Alpha line.', 'Bravo row.', 'Charlie line.'], 1)
    await vi.advanceTimersByTimeAsync(200)

    expect(blockIdAtCaret(view)).toBe(composingBlockBefore)
    expect(host.sent).toEqual([])

    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText('日本', from - 3, from).setMeta('composition', 1))

    await vi.advanceTimersByTimeAsync(30)
    await settle()
    expect(blockTexts(view)).toEqual(['Alpha line.', 'Bravo row日本.', 'Charlie line.'])
    expect(storedTexts()).toEqual(['Alpha line.', 'Bravo row日本.', 'Charlie line.'])
  })

  it('defers another window update during composition and merges without doubling once settled', async () => {
    vi.useFakeTimers()
    const { view } = await openEditor()
    placeCaret(view, 'Bravo line.', 6)
    const composingBlockBefore = blockIdAtCaret(view)

    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))

    // Another window edits Alpha line via normal Yjs origin (0).
    const before = Y.encodeStateVector(host.doc)
    let firstText = host.doc.getXmlFragment(CRDT_FRAGMENT_NAME).get(0)
    while (firstText instanceof Y.XmlElement) firstText = firstText.get(0)
    firstText.insert(0, 'W2 ')
    const update = Y.encodeStateAsUpdate(host.doc, before)
    const frame = new Uint8Array(update.length + 1)
    frame[0] = 0
    frame.set(update, 1)
    host.channel?.onmessage(frame.buffer)

    expect(blockIdAtCaret(view)).toBe(composingBlockBefore)
    expect(blockTexts(view)).toEqual(['Alpha line.', 'Bravo にほんline.', 'Charlie line.'])

    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText('日本', from - 3, from).setMeta('composition', 1))

    await vi.advanceTimersByTimeAsync(30)
    await settle()
    expect(blockTexts(view)).toEqual(['W2 Alpha line.', 'Bravo 日本line.', 'Charlie line.'])
    expect(storedTexts()).toEqual(['W2 Alpha line.', 'Bravo 日本line.', 'Charlie line.'])
  })

  it('preserves kanji committed during an active typing hold once the outside edit applies (#4109)', async () => {
    vi.useFakeTimers()
    const { view, hold } = await openEditor()
    placeCaret(view, 'Bravo line.', 6)

    // Barrier arrives while idle and starts a hold (takesComposition === false).
    host.channel?.onmessage(barrierFrame(BARRIER_FRAME, 1))
    await vi.advanceTimersByTimeAsync(0)
    await settle()
    expect(hold.held).toBe(true)
    expect(hold.takesComposition).toBe(false)

    // User starts and finishes composition while the hold is still active.
    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))
    expect(blockTexts(view)[1]).toBe('Bravo line.')

    // Outside edit arrives while composing -> deferred until settle.
    sendOutsideEdit(['Alpha EXT line.', 'Bravo line.', 'Charlie line.'], 1)
    expect(blockTexts(view)[0]).toBe('Alpha line.')

    // User commits kanji -> compositionend + ProseMirror commit tr while hold is still active.
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    view.dispatch(view.state.tr.insertText('日本').setMeta('composition', 1))
    expect(blockTexts(view)[1]).toBe('Bravo line.')

    // At 50 ms settle, deferred outside edit applies and queued kanji replays over it.
    await vi.advanceTimersByTimeAsync(30)
    await settle()
    expect(hold.held).toBe(false)
    expect(blockTexts(view)).toEqual(['Alpha EXT line.', 'Bravo 日本line.', 'Charlie line.'])
    expect(storedTexts()).toEqual(['Alpha EXT line.', 'Bravo 日本line.', 'Charlie line.'])
  })

  it('rescues committed kanji when unmounting inside the 50 ms settle window (#4474 Path A)', async () => {
    vi.useFakeTimers()
    const { editor, view, provider } = await openEditor()
    placeCaret(view, 'Bravo line.', 6)

    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))

    host.channel?.onmessage(barrierFrame(BARRIER_FRAME, 1))
    await vi.advanceTimersByTimeAsync(1500)
    sendOutsideEdit(['Alpha EXT line.', 'Bravo line.', 'Charlie line.'], 1)

    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText('日本', from - 3, from).setMeta('composition', 1))

    // Unmount and close the note at +25 ms, before the 50 ms settle timer fires.
    await vi.advanceTimersByTimeAsync(5)
    editor.unmount()
    provider.destroy()
    await vi.advanceTimersByTimeAsync(50)
    await settle(60)

    expect(storedTexts()).toEqual(['Alpha EXT line.', 'Bravo 日本line.', 'Charlie line.'])
    expect(host.calls.slice(-2)).toEqual(['apply', 'close'])
  })

  it('flushes refused Scenario B kanji when unmounting inside the 50 ms settle window (#4109 Path B)', async () => {
    vi.useFakeTimers()
    const { editor, view, provider, hold } = await openEditor()
    placeCaret(view, 'Bravo line.', 6)

    host.channel?.onmessage(barrierFrame(BARRIER_FRAME, 1))
    await vi.advanceTimersByTimeAsync(0)
    await settle()
    expect(hold.held).toBe(true)

    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))
    sendOutsideEdit(['Alpha EXT line.', 'Bravo line.', 'Charlie line.'], 1)

    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    view.dispatch(view.state.tr.insertText('日本').setMeta('composition', 1))

    // Unmount and close at +25 ms while the hold and settle timer are still active.
    await vi.advanceTimersByTimeAsync(5)
    editor.unmount()
    provider.destroy()
    await vi.advanceTimersByTimeAsync(50)
    await settle(60)

    expect(storedTexts()).toEqual(['Alpha EXT line.', 'Bravo 日本line.', 'Charlie line.'])
    expect(host.calls.slice(-2)).toEqual(['apply', 'close'])
  })

  it('does not duplicate an untouched middle block when an unrelated block mutates locally during composition', async () => {
    vi.useFakeTimers()
    const { view } = await openEditor(['Alpha link', 'Bravo original.', 'Charlie line.'])
    placeCaret(view, 'Charlie line.', 8)

    setComposing(view, true)
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dispatch(view.state.tr.insertText('にほん').setMeta('composition', 1))

    // Unrelated local mutation in Block 1 (e.g. link preview enrichment) while composing in Block 3.
    let block1End = -1
    view.state.doc.descendants((node, pos) => {
      if (block1End === -1 && node.isTextblock && node.textContent === 'Alpha link') {
        block1End = pos + 1 + node.textContent.length
      }
      return block1End === -1
    })
    view.dispatch(view.state.tr.insertText(' [preview]', block1End).setMeta('addToHistory', false))

    // Deferred external edit modifies untouched Block 2.
    host.channel?.onmessage(barrierFrame(BARRIER_FRAME, 1))
    await vi.advanceTimersByTimeAsync(1500)
    sendOutsideEdit(['Alpha link', 'Bravo EXT.', 'Charlie line.'], 1)

    // User commits kanji in Block 3.
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    setComposing(view, false)
    await vi.advanceTimersByTimeAsync(20)
    const { from } = view.state.selection
    view.dispatch(view.state.tr.insertText('日本', from - 3, from).setMeta('composition', 1))

    await vi.advanceTimersByTimeAsync(30)
    await settle()
    expect(blockTexts(view)).toEqual(['Alpha link [preview]', 'Bravo EXT.', 'Charlie 日本line.'])
    expect(storedTexts()).toEqual(['Alpha link [preview]', 'Bravo EXT.', 'Charlie 日本line.'])
  })
})
