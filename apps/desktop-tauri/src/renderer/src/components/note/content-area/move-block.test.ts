/**
 * A block move appends to the target before it removes the block here, so a
 * failed append never loses the block. Real schema and real serializer; the
 * target is the `append` callback the IPC call sits behind.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, type Block } from '@blocknote/core'

// Same stubs as roundtrip-conformance.test.ts: the file block's PDF preview and
// the diagram preview both touch browser APIs jsdom lacks at import time.
vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('mermaid', () => ({
  default: {
    initialize: () => undefined,
    parse: () => Promise.resolve(true),
    render: () => Promise.resolve({ svg: '<svg/>' })
  }
}))

const { journalAppendBlocks } = vi.hoisted(() => ({ journalAppendBlocks: vi.fn() }))
vi.mock('../../../../../generated/bindings', () => ({ commands: { journalAppendBlocks } }))
vi.mock('@/lib/journal-template-seed', () => ({ journalDaySeed: () => Promise.resolve(undefined) }))

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
})

import { editorSchema } from './editor-schema'
import { parseMarkdownPreservingBlanks, serializeBlocksPreservingBlanks } from './markdown-utils'
import { normalizeNoteBlocks } from './normalize-note-blocks'
import { moveBlockOut, moveBlockToJournalDay } from './move-block'

const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true } as never)
const live = editor as unknown as {
  document: Block[]
  replaceBlocks: (remove: Block[], insert: Block[]) => void
}

const SOURCE = '- [ ] Keep me\n- [ ] Move me {canceled}\n  - [ ] Nested {check}'

async function open(markdown: string): Promise<void> {
  const parsed = await parseMarkdownPreservingBlanks(editor, markdown)
  live.replaceBlocks(live.document, normalizeNoteBlocks(parsed, markdown))
}

const save = (): Promise<string> => serializeBlocksPreservingBlanks(editor, live.document)

describe('moveBlockOut', () => {
  it('keeps the block in place when the append fails', async () => {
    await open(SOURCE)
    const append = vi.fn().mockRejectedValue(new Error('disk full'))

    await expect(moveBlockOut(editor, live.document[1].id, 'src', append)).rejects.toThrow(
      'disk full'
    )

    expect(append).toHaveBeenCalledOnce()
    expect(await save()).toBe(SOURCE)
  })

  it('moves a block once when a second move of it starts mid-append', async () => {
    await open(SOURCE)
    const id = live.document[1].id
    let land: (target: string) => void = () => {}
    const append = vi.fn(() => new Promise<string>((resolve) => (land = resolve)))

    const first = moveBlockOut(editor, id, 'src', append)
    const second = moveBlockOut(editor, id, 'src', append)
    await vi.waitFor(() => expect(append).toHaveBeenCalled())
    land('target')

    expect(await first).toBe('moved')
    expect(await second).toBe('nothing')
    expect(append).toHaveBeenCalledOnce()
    expect(await save()).toBe('- [ ] Keep me')
  })

  it('keeps a block edited while its append was in flight, the target holding the copy', async () => {
    await open(SOURCE)
    const id = live.document[1].id
    let land: (target: string) => void = () => {}
    const append = vi.fn(() => new Promise<string>((resolve) => (land = resolve)))

    const moving = moveBlockOut(editor, id, 'src', append)
    await vi.waitFor(() => expect(append).toHaveBeenCalled())
    editor.updateBlock(id, { content: 'Move me, edited' })
    land('target')

    expect(await moving).toBe('copied')
    expect(await save()).toContain('Move me, edited')
  })

  it('touches nothing in an editor closed while the append was in flight', async () => {
    const closing = BlockNoteEditor.create({ schema: editorSchema } as never)
    const el = document.createElement('div')
    document.body.appendChild(el)
    closing.mount(el)
    const doc = closing as unknown as typeof live
    const parsed = await parseMarkdownPreservingBlanks(closing, SOURCE)
    doc.replaceBlocks(doc.document, normalizeNoteBlocks(parsed, SOURCE))
    const append = vi.fn(async () => {
      closing.unmount()
      return 'target'
    })

    expect(await moveBlockOut(closing, doc.document[1].id, 'src', append)).toBe('copied')
    el.remove()
  })

  it('removes the block, children included, once the append resolves', async () => {
    await open(SOURCE)
    const append = vi.fn().mockResolvedValue('target')

    expect(await moveBlockOut(editor, live.document[1].id, 'src', append)).toBe('moved')

    expect(append).toHaveBeenCalledWith('- [ ] Move me {canceled}\n  - [ ] Nested {check}')
    expect(await save()).toBe('- [ ] Keep me')
  })
})

describe('moveBlockToJournalDay', () => {
  // The Rust refusal's text is English, for the logs: the toast shows the app's own text, as
  // Electron's handler answers it (`errors:note.appendToJournalFailed`), the same day its own.
  it.each([
    ['invalid_append', 'the block is already on that day', 'errors:note.appendToSameJournalDay'],
    [
      'journal_day_busy',
      "the day's typing is still being saved",
      'errors:note.appendToJournalFailed'
    ],
    ['journal_day_unwritable', 'the day holds an edit', 'errors:note.appendToJournalFailed']
  ])('keeps the block and names a %s refusal in the app text', async (code, message, shown) => {
    await open(SOURCE)
    journalAppendBlocks.mockRejectedValueOnce({ kind: 'invalid', code, message })

    await expect(
      moveBlockToJournalDay(editor, live.document[1].id, 'src', '2026-05-10')
    ).rejects.toThrow(shown)

    expect(await save()).toBe(SOURCE)
  })
})
