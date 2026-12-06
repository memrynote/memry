import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  BlockNoteEditor,
  BlockNoteSchema,
  createBlockSpec,
  defaultBlockSpecs,
  type PartialBlock
} from '@blocknote/core'
import { taskBlockConfig } from '@memry/editor-schema/blocks'
import { renderHook } from '@testing-library/react'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import {
  blockIdsToCopy,
  buildBlockClipboard,
  copyBlocksFromMenu,
  writeBlockClipboard,
  type BlockClipboardData
} from './block-clipboard'
import { registerBlockSelection } from './marquee-block-registry'
import { registerAttachmentSource, writeAttachmentSource } from './paste-attachments'
import { handleEditorPaste } from './table-cell-paste'
import { useAttachmentClipboardSource } from './hooks/use-attachment-clipboard-source'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

// Issue #2567: Copy in the block menu. These run against real mounted BlockNote
// editors, because what matters is that the clipboard payload pastes back into
// the editor as the same blocks — a mocked editor would accept anything.
//
// Uses the default BlockNote schema: the custom schema's extra specs drag
// react-pdf into jsdom.

/* oxlint-disable typescript/no-explicit-any */

// jsdom ships neither, and the copy and paste paths read both.
class FakeDataTransfer {
  private readonly store = new Map<string, string>()
  readonly files: unknown[] = []

  clearData(): void {
    this.store.clear()
  }

  setData(type: string, value: string): void {
    this.store.set(type, value)
  }

  getData(type: string): string {
    return this.store.get(type) ?? ''
  }

  get types(): string[] {
    return [...this.store.keys()]
  }
}

// ProseMirror's `pasteHTML` builds a ClipboardEvent, which jsdom lacks.
beforeEach(() => {
  if ((globalThis as any).ClipboardEvent) return
  class StubClipboardEvent extends Event {
    clipboardData = new FakeDataTransfer()
  }
  ;(globalThis as any).ClipboardEvent = StubClipboardEvent
})

/** jsdom's Blob has no `text()`. */
function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      resolve(typeof reader.result === 'string' ? reader.result : '')
    })
    reader.addEventListener('error', () => {
      reject(reader.error ?? new Error('FileReader failed'))
    })
    reader.readAsText(blob)
  })
}

const SOURCE: PartialBlock[] = [
  { id: 'intro', type: 'paragraph', content: 'Intro' },
  {
    id: 'heading',
    type: 'heading',
    // Block colours and alignment survive only through `blocknote/html`: BlockNote's
    // markdown paste has no syntax for either.
    props: { level: 2, backgroundColor: 'blue', textAlignment: 'center' },
    content: [
      { type: 'text', text: 'Packing ', styles: {} },
      { type: 'text', text: 'list', styles: { bold: true, textColor: 'red' } }
    ]
  },
  {
    id: 'parent',
    type: 'bulletListItem',
    content: 'Clothes',
    children: [{ id: 'child', type: 'bulletListItem', content: 'Socks' }]
  },
  { id: 'image', type: 'image', props: { url: 'https://example.com/cat.png', name: 'cat.png' } },
  { id: 'outro', type: 'paragraph', content: 'Outro' }
]

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLDivElement }> = []
const unregisters: Array<() => void> = []

afterEach(() => {
  for (const unregister of unregisters.splice(0)) unregister()
  for (const { editor, el } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
  }
  vi.unstubAllGlobals()
})

function mountEditor(
  initialContent?: PartialBlock[],
  schema?: any,
  noteId?: string
): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    pasteHandler: (context) => handleEditorPaste({ ...context, getNoteId: () => noteId }),
    ...(schema ? { schema } : {}),
    ...(initialContent ? { initialContent: initialContent as any } : {})
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  mounted.push({ editor, el })
  return editor
}

function selectBlocks(editor: BlockNoteEditor, ids: string[]): void {
  unregisters.push(registerBlockSelection(editor, { getIds: () => ids, clear: vi.fn() }))
}

/** Blocks without ids, so a pasted copy compares equal to its source. */
function withoutIds(blocks: readonly any[]): any[] {
  return blocks.map(({ id: _id, children, ...rest }) => ({
    ...rest,
    children: withoutIds(children ?? [])
  }))
}

/** Paste through the editor's real paste pipeline into its one empty block. */
function pasteInto(editor: BlockNoteEditor, data: BlockClipboardData): void {
  const transfer = new FakeDataTransfer()
  transfer.setData('blocknote/html', data.blocknoteHTML)
  transfer.setData('text/html', data.html)
  transfer.setData('text/plain', data.markdown)
  writeAttachmentSource(transfer, data.attachmentSource)
  pasteTransfer(editor, transfer)
}

function pasteTransfer(editor: BlockNoteEditor, transfer: FakeDataTransfer): void {
  const view = (editor as any).prosemirrorView
  view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)))
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: transfer })
  view.dom.dispatchEvent(event)
}

async function clipboardFor(editor: BlockNoteEditor, ids: string[]): Promise<BlockClipboardData> {
  const data = await buildBlockClipboard(editor, ids)
  if (!data) throw new Error('nothing was copied')
  return data
}

describe('blockIdsToCopy', () => {
  it('copies the hovered block alone when there is no block selection', () => {
    const editor = mountEditor(SOURCE)

    expect(blockIdsToCopy(editor, 'heading')).toEqual(['heading'])
  })

  it('copies the hovered block alone when it is outside the block selection', () => {
    const editor = mountEditor(SOURCE)
    selectBlocks(editor, ['intro', 'heading'])

    expect(blockIdsToCopy(editor, 'outro')).toEqual(['outro'])
  })

  it('copies the whole selection in document order, dropping children of selected parents', () => {
    const editor = mountEditor(SOURCE)
    selectBlocks(editor, ['image', 'child', 'heading', 'parent'])

    expect(blockIdsToCopy(editor, 'image')).toEqual(['heading', 'parent', 'image'])
  })
})

describe('buildBlockClipboard', () => {
  it('writes one block as the note file holds it, markers and inline formatting included', async () => {
    const editor = mountEditor(SOURCE)

    const data = await clipboardFor(editor, ['heading'])

    expect(data.markdown).toBe(
      [
        '<!-- colors:{"backgroundColor":"blue"} -->',
        '<!-- align:center -->',
        '## Packing <span style="color:red">**list**</span>'
      ].join('\n')
    )
    expect(data.html).toContain('<h2')
    expect(data.html).toContain('list')
  })

  it('writes several blocks in the given order, a parent with its children', async () => {
    const editor = mountEditor(SOURCE)

    const data = await clipboardFor(editor, ['intro', 'parent', 'outro'])

    expect(data.markdown).toBe(['Intro', '', '- Clothes', '  - Socks', '', 'Outro'].join('\n'))
  })

  it('writes a task as its plain checkbox and pastes it back as the same task', async () => {
    const schema = BlockNoteSchema.create({
      blockSpecs: {
        ...defaultBlockSpecs,
        taskBlock: createBlockSpec(taskBlockConfig, {
          render: (block) => {
            const dom = document.createElement('div')
            dom.textContent = block.props.title
            return { dom }
          }
        })()
      }
    })
    const task = { taskId: 't1', title: 'Pack bags', checked: true, parentTaskId: '' }
    const source = mountEditor([{ id: 'task', type: 'taskBlock', props: task } as any], schema)
    const target = mountEditor(undefined, schema)

    const data = await clipboardFor(source, ['task'])
    pasteInto(target, data)

    expect(data.markdown).toBe('- [x] Pack bags')
    expect(target.document.map((block: any) => [block.type, block.props])).toEqual([
      ['taskBlock', task]
    ])
  })

  it('returns null when no id resolves', async () => {
    const editor = mountEditor(SOURCE)

    expect(await buildBlockClipboard(editor, ['missing'])).toBeNull()
  })

  it('pastes one copied block back as the same block', async () => {
    const source = mountEditor(SOURCE)
    const target = mountEditor()

    pasteInto(target, await clipboardFor(source, ['heading']))

    expect(withoutIds(target.document)).toEqual(withoutIds([source.getBlock('heading')]))
  })

  it('pastes a copied selection back as the same blocks, children and images included', async () => {
    const source = mountEditor(SOURCE)
    const target = mountEditor()
    selectBlocks(source, ['image', 'child', 'heading', 'parent'])

    pasteInto(target, await clipboardFor(source, blockIdsToCopy(source, 'parent')))

    expect(withoutIds(target.document)).toEqual(
      withoutIds(['heading', 'parent', 'image'].map((id) => source.getBlock(id)))
    )
  })
})

describe('writeBlockClipboard', () => {
  const data: BlockClipboardData = {
    blocknoteHTML: '<p data-pm-slice="0 0 []">bn</p>',
    html: '<p>html</p>',
    markdown: 'plain',
    attachmentSource: null
  }

  let execCommand: ReturnType<typeof vi.fn>

  beforeEach(() => {
    execCommand = vi.fn()
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
  })

  it('puts all three flavours on the copy event, ahead of the other copy listeners', async () => {
    const transfer = new FakeDataTransfer()
    transfer.setData('text/plain', 'stale')
    const marqueeListener = vi.fn()
    document.addEventListener('copy', marqueeListener, true)
    execCommand.mockImplementation(() => {
      const event = new Event('copy', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: transfer })
      document.body.dispatchEvent(event)
      return event.defaultPrevented
    })

    try {
      await writeBlockClipboard(data)
    } finally {
      document.removeEventListener('copy', marqueeListener, true)
    }

    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(marqueeListener).not.toHaveBeenCalled()
    expect(transfer.types).toEqual(['blocknote/html', 'text/html', 'text/plain'])
    expect(transfer.getData('blocknote/html')).toBe(data.blocknoteHTML)
    expect(transfer.getData('text/html')).toBe(data.html)
    expect(transfer.getData('text/plain')).toBe(data.markdown)
  })

  it('falls back to the async clipboard with HTML and markdown when no copy event fires', async () => {
    class StubClipboardItem {
      constructor(readonly items: Record<string, Blob>) {}
    }
    const write = vi.fn(async (_items: StubClipboardItem[]) => {})
    vi.stubGlobal('ClipboardItem', StubClipboardItem)
    // oxlint-disable-next-line typescript/no-misused-spread -- jsdom's navigator has own enumerable props only; the stub keeps them and swaps clipboard
    vi.stubGlobal('navigator', { ...navigator, clipboard: { write } })
    execCommand.mockReturnValue(false)

    await writeBlockClipboard(data)

    expect(write).toHaveBeenCalledTimes(1)
    const { items } = write.mock.calls[0][0][0]
    expect(Object.keys(items)).toEqual(['text/html', 'text/plain'])
    expect(await readBlob(items['text/html'])).toBe(data.html)
    expect(await readBlob(items['text/plain'])).toBe(data.markdown)
  })

  it('surfaces a failed clipboard write to the caller', async () => {
    // oxlint-disable-next-line typescript/no-extraneous-class -- test double: the code under test calls it with new
    vi.stubGlobal('ClipboardItem', class {})
    vi.stubGlobal('navigator', {
      // oxlint-disable-next-line typescript/no-misused-spread -- jsdom's navigator has own enumerable props only; the stub keeps them and swaps clipboard
      ...navigator,
      clipboard: { write: vi.fn(async () => Promise.reject(new Error('denied'))) }
    })
    execCommand.mockReturnValue(false)

    await expect(writeBlockClipboard(data)).rejects.toThrow('denied')
  })
})

describe('copyBlocksFromMenu', () => {
  it('copies nothing for a block that no longer exists', async () => {
    const editor = mountEditor(SOURCE)
    const execCommand = vi.fn()
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })

    expect(await copyBlocksFromMenu(editor, 'missing')).toBe(false)
    expect(execCommand).not.toHaveBeenCalled()
  })
})

// Issue #7195: an attachment block pasted into another note, or another vault,
// keeps the ref its source note wrote, relative to that note, and names nothing
// where it lands. The paste hands each ref to main, which owns the vault, and
// lands the block with the ref main returns.
describe('pasting attachment blocks into another note', () => {
  const PHOTO = '../attachments/src-note/k3f9x2-photo.png'
  const REPORT = '../attachments/src-note/m4p8q1-report.pdf'
  const ATTACHMENTS: PartialBlock[] = [
    { id: 'photo', type: 'image', props: { url: PHOTO, name: 'photo.png' } },
    { id: 'report', type: 'file', props: { url: REPORT, name: 'report.pdf' } },
    { id: 'outro', type: 'paragraph', content: 'Outro' }
  ]
  const SOURCE_NOTE = { vaultPath: '/vaults/A', notePath: 'Sub/Source.md', noteId: 'src-note' }

  type Adopt = typeof window.api.notes.adoptPastedAttachment
  let adoptPastedAttachment: Mock<Adopt>

  beforeEach(() => {
    toastError.mockReset()
    adoptPastedAttachment = vi.fn<Adopt>(async ({ ref }) => ({
      ok: true,
      ref: ref.replace('../attachments/src-note/', 'attachments/dest-note/copied-')
    }))
    window.api.notes.adoptPastedAttachment = adoptPastedAttachment
  })

  function copyFromSourceNote(): Promise<BlockClipboardData> {
    const source = mountEditor(ATTACHMENTS)
    unregisters.push(registerAttachmentSource(source, () => SOURCE_NOTE))
    return clipboardFor(source, ['photo', 'report', 'outro'])
  }

  function urls(editor: BlockNoteEditor): string[] {
    return editor.document.flatMap((block: any) => (block.props?.url ? [block.props.url] : []))
  }

  it('lands each attachment block with the ref main made for the receiving note', async () => {
    const data = await copyFromSourceNote()
    const target = mountEditor(undefined, undefined, 'dest-note')

    pasteInto(target, data)

    await vi.waitFor(() => {
      expect(urls(target)).toEqual([
        'attachments/dest-note/copied-k3f9x2-photo.png',
        'attachments/dest-note/copied-m4p8q1-report.pdf'
      ])
    })
    expect(adoptPastedAttachment.mock.calls.map(([input]) => input)).toEqual([
      { noteId: 'dest-note', ref: PHOTO, source: SOURCE_NOTE },
      { noteId: 'dest-note', ref: REPORT, source: SOURCE_NOTE }
    ])
    expect(target.document.map((block) => block.type)).toEqual(['image', 'file', 'paragraph'])
  })

  it('leaves out a block whose file is gone, and says so', async () => {
    adoptPastedAttachment.mockImplementation(async ({ ref }) =>
      ref === PHOTO
        ? { ok: false, reason: 'source-missing' }
        : { ok: true, ref: 'attachments/dest-note/copied-m4p8q1-report.pdf' }
    )
    const data = await copyFromSourceNote()
    const target = mountEditor(undefined, undefined, 'dest-note')

    pasteInto(target, data)

    await vi.waitFor(() => {
      expect(target.document.map((block) => block.type)).toEqual(['file', 'paragraph'])
    })
    expect(urls(target)).toEqual(['attachments/dest-note/copied-m4p8q1-report.pdf'])
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('carries the source on a keyboard copy, so the paste lands with the adopted refs', async () => {
    window.api.vault.getStatus = vi.fn(async () => ({
      isOpen: true,
      path: SOURCE_NOTE.vaultPath,
      isIndexing: false,
      indexProgress: 100,
      error: null
    }))
    const source = mountEditor(ATTACHMENTS)
    const container = mounted[mounted.length - 1].el
    const { unmount } = renderHook(() =>
      useAttachmentClipboardSource({
        editor: source,
        containerRef: { current: container },
        noteId: SOURCE_NOTE.noteId,
        notePath: SOURCE_NOTE.notePath,
        fetchNotePath: async () => undefined
      })
    )
    unregisters.push(unmount)
    const view = (source as any).prosemirrorView
    // A click on the image selects it as a node, as Edit > Copy then copies it.
    let imagePos = -1
    view.state.doc.descendants((node: any, pos: number) => {
      if (imagePos < 0 && node.type.name === 'image') imagePos = pos
    })
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, imagePos)))

    const transfer = new FakeDataTransfer()
    await vi.waitFor(() => {
      const copy = new Event('copy', { bubbles: true, cancelable: true })
      Object.defineProperty(copy, 'clipboardData', { value: transfer })
      view.dom.dispatchEvent(copy)
      expect(JSON.parse(transfer.getData('memry/attachment-source') || 'null')).toEqual(SOURCE_NOTE)
    })
    const target = mountEditor(undefined, undefined, 'dest-note')
    pasteTransfer(target, transfer)

    await vi.waitFor(() => {
      expect(urls(target)).toEqual(['attachments/dest-note/copied-k3f9x2-photo.png'])
    })
    expect(adoptPastedAttachment).toHaveBeenCalledWith({
      noteId: 'dest-note',
      ref: PHOTO,
      source: SOURCE_NOTE
    })
  })

  it('pastes back into the source note as copied, without asking main', async () => {
    const data = await copyFromSourceNote()
    const target = mountEditor(undefined, undefined, 'src-note')

    pasteInto(target, data)

    expect(urls(target)).toEqual([PHOTO, REPORT])
    expect(adoptPastedAttachment).not.toHaveBeenCalled()
  })
})
