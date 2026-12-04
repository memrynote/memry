import type { EditorView } from '@tiptap/pm/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands } from '../../../../../generated/bindings'
import { pasteClipboardIntoEditor } from './editor-clipboard'

// jsdom has neither DataTransfer nor ClipboardEvent; these carry what the replayed paste reads.
class TestDataTransfer {
  private data = new Map<string, string>()
  items = { add: vi.fn() }
  setData(type: string, value: string): void {
    this.data.set(type, value)
  }
  getData(type: string): string {
    return this.data.get(type) ?? ''
  }
}

class TestClipboardEvent extends Event {
  clipboardData: TestDataTransfer
  constructor(type: string, init: EventInit & { clipboardData: TestDataTransfer }) {
    super(type, init)
    this.clipboardData = init.clipboardData
  }
}

function setup() {
  const dom = document.createElement('div')
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the paste only touches `view.dom`
  const view = { dom } as unknown as EditorView
  const editor = { pasteHTML: vi.fn(), pasteText: vi.fn(() => true) }
  return { dom, view, editor }
}

describe('pasteClipboardIntoEditor', () => {
  beforeEach(() => {
    vi.stubGlobal('DataTransfer', TestDataTransfer)
    vi.stubGlobal('ClipboardEvent', TestClipboardEvent)
    // WKWebView after its Paste callout is dismissed; WebKitGTK always.
    vi.stubGlobal('navigator', {
      clipboard: {
        read: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')),
        readText: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
      }
    })
    vi.spyOn(commands, 'shellClipboardReadText').mockResolvedValue('from the shell')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('replays the shell clipboard text as a paste event when the web view refuses both reads', async () => {
    const { dom, view, editor } = setup()
    let pasted = ''
    dom.addEventListener('paste', (event) => {
      pasted = event.clipboardData?.getData('text/plain') ?? ''
      event.preventDefault()
    })

    await pasteClipboardIntoEditor(view, editor)

    expect(pasted).toBe('from the shell')
    expect(editor.pasteText).not.toHaveBeenCalled()
  })

  it('inserts the shell clipboard text when no handler takes the paste event', async () => {
    const { view, editor } = setup()

    await pasteClipboardIntoEditor(view, editor)

    expect(editor.pasteText).toHaveBeenCalledWith('from the shell')
  })

  it('rejects when the shell cannot read the clipboard either, so the menu shows its error', async () => {
    vi.spyOn(commands, 'shellClipboardReadText').mockRejectedValue(new Error('no clipboard'))
    const { view, editor } = setup()

    await expect(pasteClipboardIntoEditor(view, editor)).rejects.toThrow('no clipboard')
    expect(editor.pasteText).not.toHaveBeenCalled()
  })
})
