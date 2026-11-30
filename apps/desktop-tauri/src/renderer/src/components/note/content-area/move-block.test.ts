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

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
})

import { editorSchema } from './editor-schema'
import { parseMarkdownPreservingBlanks, serializeBlocksPreservingBlanks } from './markdown-utils'
import { normalizeNoteBlocks } from './normalize-note-blocks'
import { moveBlockOut } from './move-block'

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

  it('removes the block, children included, once the append resolves', async () => {
    await open(SOURCE)
    const append = vi.fn().mockResolvedValue('target')

    expect(await moveBlockOut(editor, live.document[1].id, 'src', append)).toBe(true)

    expect(append).toHaveBeenCalledWith('- [ ] Move me {canceled}\n  - [ ] Nested {check}')
    expect(await save()).toBe('- [ ] Keep me')
  })
})
