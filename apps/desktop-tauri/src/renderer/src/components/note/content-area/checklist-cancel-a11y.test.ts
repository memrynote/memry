/**
 * A canceled checklist item is struck through for sighted users; its checkbox
 * carries the same state for a screen reader. Mounted editor: the label sits on
 * the DOM BlockNote renders.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'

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
import { createChecklistCancelPlugin, toggleChecklistCanceled } from './checklist-cancel'
import { editorSchema } from './editor-schema'

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLElement }> = []

afterEach(() => {
  for (const { editor, el } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
  }
})

function mountChecklist(): { editor: BlockNoteEditor; el: HTMLElement } {
  const editor = BlockNoteEditor.create({
    schema: editorSchema,
    initialContent: [
      { type: 'checkListItem', content: 'Old errand' },
      { type: 'checkListItem', content: 'Keep' }
    ]
  } as never) as unknown as BlockNoteEditor
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  // oxlint-disable-next-line typescript/no-explicit-any -- the mounted editor's tiptap handle
  ;(editor as any)._tiptapEditor.registerPlugin(
    createChecklistCancelPlugin(editor, { canceled: 'Canceled' })
  )
  mounted.push({ editor, el })
  return { editor, el }
}

const boxes = (el: HTMLElement): HTMLInputElement[] => [
  ...el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
]

describe('canceled checklist item, screen reader', () => {
  it('names the canceled state on its checkbox and drops it on restore', () => {
    const { editor, el } = mountChecklist()
    const id = editor.document[0].id

    toggleChecklistCanceled(editor, id)
    expect(boxes(el).map((box) => box.getAttribute('aria-label'))).toEqual(['Canceled', null])

    toggleChecklistCanceled(editor, id)
    expect(boxes(el).map((box) => box.getAttribute('aria-label'))).toEqual([null, null])
  })

  it('keeps the name once the editor has read its own DOM back', async () => {
    // ProseMirror watches the DOM it draws: a write it did not make there is
    // read back, and the block drawn again from the document.
    const { editor, el } = mountChecklist()

    toggleChecklistCanceled(editor, editor.document[0].id)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(boxes(el).map((box) => box.getAttribute('aria-label'))).toEqual(['Canceled', null])
  })
})
