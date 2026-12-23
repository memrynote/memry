/**
 * What a note's file says after a checklist item is canceled or restored. Real
 * schema and real serializer: the `{canceled}` marker is the only thing that
 * carries the state to other devices and to iOS.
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
import { createChecklistCancelPlugin, toggleChecklistCanceled } from './checklist-cancel'

const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true } as never)
const live = editor as unknown as {
  document: Block[]
  replaceBlocks: (remove: Block[], insert: Block[]) => void
}

async function open(markdown: string): Promise<string> {
  const parsed = await parseMarkdownPreservingBlanks(editor, markdown)
  live.replaceBlocks(live.document, normalizeNoteBlocks(parsed, markdown))
  return live.document[0].id
}

const save = (): Promise<string> => serializeBlocksPreservingBlanks(editor, live.document)

describe('cancel a checklist item', () => {
  it.each([
    ['- [ ] Old errand', '- [ ] Old errand {canceled}'],
    ['- [ ] Passport {check}', '- [ ] Passport {check} {canceled}'],
    ['- [x] Paid rent', '- [ ] Paid rent {canceled}']
  ])('writes %s as %s', async (line, expected) => {
    const id = await open(line)
    expect(toggleChecklistCanceled(editor, id)).toBe(true)
    expect(await save()).toBe(expected)
  })

  it.each([
    ['- [ ] Old errand {canceled}', '- [ ] Old errand'],
    ['- [ ] Passport {check} {canceled}', '- [ ] Passport {check}']
  ])('restores %s to %s', async (line, expected) => {
    const id = await open(line)
    expect(toggleChecklistCanceled(editor, id)).toBe(true)
    expect(await save()).toBe(expected)
  })

  it('leaves a block that is not a checklist item alone', async () => {
    const id = await open('- Groceries')
    expect(toggleChecklistCanceled(editor, id)).toBe(false)
    expect(await save()).toBe('- Groceries')
  })
})

describe('the cancel chord', () => {
  // A Cyrillic layout types `ч` on the X key; the chord is the key, not the letter.
  it.each([
    ['x', 'KeyX'],
    ['ч', 'KeyX']
  ])('cancels the item under the caret for key %s on %s', async (key, code) => {
    const id = await open('- [ ] Old errand')
    ;(editor as unknown as { setTextCursorPosition: (id: string) => void }).setTextCursorPosition(
      id
    )
    const plugin = createChecklistCancelPlugin(editor, { canceled: 'Canceled' })
    const event = new KeyboardEvent('keydown', {
      key,
      code,
      shiftKey: true,
      metaKey: true,
      ctrlKey: true
    })

    expect(plugin.props.handleKeyDown?.call(plugin, {} as never, event)).toBe(true)
    expect(await save()).toBe('- [ ] Old errand {canceled}')
  })
})
