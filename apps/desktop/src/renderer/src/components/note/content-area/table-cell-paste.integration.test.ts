import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { handleEditorPaste, isSelectionInTableCell } from './table-cell-paste'
import { parseMarkdownPreservingBlanks, serializeBlocksPreservingBlanks } from './markdown-utils'

// Issue #1641: "I can't even cut and paste the text into the row and have to
// re-write it." These run against a real mounted BlockNote editor and a real
// clipboard payload, because the damage happens inside ProseMirror's paste
// pipeline — a mocked editor would report success either way.
//
// Uses the default BlockNote schema: it already carries the table blocks, and
// the custom schema's extra specs drag react-pdf into jsdom.

/* oxlint-disable typescript/no-explicit-any */

// jsdom ships neither, and BlockNote's paste path constructs both.
class FakeDataTransfer {
  private readonly store = new Map<string, string>()
  readonly files: File[] = []

  /** A file item the way Chromium hands one over: listed in `items`, typed `Files`. */
  get items(): Array<{ kind: string; type: string; getAsFile: () => File }> {
    return this.files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file }))
  }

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
    return [...this.store.keys(), ...(this.files.length ? ['Files'] : [])]
  }
}

beforeEach(() => {
  if ((globalThis as any).ClipboardEvent) return
  class StubClipboardEvent extends Event {
    clipboardData = new FakeDataTransfer()
  }
  ;(globalThis as any).ClipboardEvent = StubClipboardEvent
})

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLElement }> = []

afterEach(() => {
  for (const { editor, el } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
  }
})

function mountEditor(
  uploadFile?: (file: File) => Promise<string>,
  pasteOsFiles?: () => void
): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    pasteHandler: (context) => handleEditorPaste({ ...context, pasteOsFiles }),
    uploadFile,
    initialContent: [
      { type: 'paragraph', content: 'Intro' },
      {
        type: 'table',
        content: {
          type: 'tableContent',
          headerRows: 1,
          rows: [
            { cells: ['Task', 'Owner'] },
            { cells: ['Ship it', 'Kaan'] },
            { cells: ['Review', 'Nobody'] }
          ]
        }
      }
    ] as any
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  mounted.push({ editor, el })
  return editor
}

function view(editor: BlockNoteEditor): any {
  return (editor as any).prosemirrorView
}

/** Document position of a run of text, so a test can aim at one cell by name. */
function findText(editor: BlockNoteEditor, needle: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null
  view(editor).state.doc.descendants((node: any, pos: number) => {
    if (found || !node.isText || node.text !== needle) return
    found = { from: pos, to: pos + needle.length }
  })
  if (!found) throw new Error(`no text node reads "${needle}"`)
  return found
}

function placeCursorAfter(editor: BlockNoteEditor, cellText: string): void {
  const { to } = findText(editor, cellText)
  select(editor, to, to)
}

function select(editor: BlockNoteEditor, from: number, to: number): void {
  const v = view(editor)
  v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, from, to)))
}

function dispatchClipboardEvent(
  editor: BlockNoteEditor,
  type: 'copy' | 'cut' | 'paste',
  data: FakeDataTransfer
): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })

  if (type === 'paste') {
    view(editor).dom.dispatchEvent(event)
    return
  }

  // BlockNote's copy handler bails out when the DOM selection is collapsed,
  // which under jsdom it always is — the real selection lives in ProseMirror.
  const realGetSelection = window.getSelection
  window.getSelection = (() => ({ isCollapsed: false, focusNode: null })) as any
  try {
    view(editor).dom.dispatchEvent(event)
  } finally {
    window.getSelection = realGetSelection
  }
}

function pastePlainText(editor: BlockNoteEditor, text: string): void {
  const data = new FakeDataTransfer()
  data.setData('text/plain', text)
  dispatchClipboardEvent(editor, 'paste', data)
}

/** The table's cells as plain strings, row by row. */
function tableCells(editor: BlockNoteEditor): string[][] {
  const table = editor.document.find((block) => block.type === 'table') as any
  if (!table) throw new Error('the document lost its table')
  return table.content.rows.map((row: any) =>
    row.cells.map((cell: any) =>
      (cell.content ?? [])
        .map((inline: any) => (inline.type === 'text' ? inline.text : `<${inline.type}>`))
        .join('')
    )
  )
}

describe('pasting WebKit-converted spaces', () => {
  const paragraphText = (blocks: BlockNoteEditor['document']): string => {
    const content = blocks.find((block) => block.type === 'paragraph')?.content
    return Array.isArray(content)
      ? content.map((inline) => (inline.type === 'text' ? inline.text : '')).join('')
      : ''
  }

  it('pastes external HTML with ordinary spaces by inline marks and keeps an intentional NBSP on save', async () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Intro')
    const data = new FakeDataTransfer()
    const space = '<span class="Apple-converted-space">&nbsp;</span>'
    data.setData(
      'text/html',
      `<p>Alpha${space}<strong>Beta</strong>${space}Gamma and 10&nbsp;kg</p>`
    )
    data.setData('text/plain', 'fallback is not selected')

    dispatchClipboardEvent(editor, 'paste', data)

    const expected = 'IntroAlpha Beta Gamma and 10\u00a0kg'
    expect(paragraphText(editor.document)).toBe(expected)
    expect(editor.document.find((block) => block.type === 'paragraph')?.content).toEqual(
      expect.arrayContaining([{ type: 'text', text: 'Beta', styles: { bold: true } }])
    )
    const markdown = await serializeBlocksPreservingBlanks(editor, editor.document)
    expect(paragraphText(await parseMarkdownPreservingBlanks(editor, markdown))).toBe(expected)
  })

  it('normalizes external HTML in a cell without changing an unmarked NBSP or surrounding cells', () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Kaan')
    const data = new FakeDataTransfer()
    data.setData(
      'text/html',
      '<p>X<span class="extra Apple-converted-space">&#160;</span>Y&nbsp;Z</p>'
    )

    dispatchClipboardEvent(editor, 'paste', data)

    expect(tableCells(editor)).toEqual([
      ['Task', 'Owner'],
      ['Ship it', 'KaanX Y\u00a0Z'],
      ['Review', 'Nobody']
    ])
  })

  it('does not normalize literal NBSP in the plain-text clipboard flavour', async () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Intro')

    pastePlainText(editor, 'Keep 10\u00a0kg together')

    await vi.waitFor(() =>
      expect(paragraphText(editor.document)).toBe('IntroKeep 10\u00a0kg together')
    )
  })
})

describe('pasting markdown with Windows line endings', () => {
  // A markdown document copied from Claude or bolt.new on Windows carries
  // `\r\n` line endings. It has to land as the same blocks as its `\n` twin,
  // not as paragraphs reading `- Ship the editor` and ```` ```ts ````.
  const doc = [
    '## Goals',
    '',
    '- Ship the editor',
    '- Fix sync',
    '',
    '1. First',
    '2. Second',
    '',
    '```ts',
    'const x = 1',
    '```',
    ''
  ].join('\r\n')

  async function pastedBlocks(clipboard: Record<string, string>): Promise<Array<[string, string]>> {
    const editor = mountEditor()
    const intro = findText(editor, 'Intro')
    select(editor, intro.to, intro.to)

    const data = new FakeDataTransfer()
    for (const [type, value] of Object.entries(clipboard)) data.setData(type, value)
    const before = JSON.stringify(editor.document)
    dispatchClipboardEvent(editor, 'paste', data)
    // Parsing pasted markdown is asynchronous (see paste-markdown.ts).
    await vi.waitFor(() => {
      expect(JSON.stringify(editor.document)).not.toBe(before)
    })

    return editor.document
      .filter((block) => block.type !== 'table')
      .map((block: any) => [
        block.type,
        (Array.isArray(block.content) ? block.content : []).map((c: any) => c.text).join('')
      ])
  }

  // The first pasted line joins the paragraph holding the cursor, as any
  // paste does, so the check starts at the list.
  const expected = [
    ['bulletListItem', 'Ship the editor'],
    ['bulletListItem', 'Fix sync'],
    ['numberedListItem', 'First'],
    ['numberedListItem', 'Second'],
    ['codeBlock', 'const x = 1']
  ]

  it('parses plain text into lists and code blocks', async () => {
    expect(await pastedBlocks({ 'text/plain': doc })).toEqual(expect.arrayContaining(expected))
  })

  it('parses the markdown when the clipboard also carries HTML', async () => {
    const blocks = await pastedBlocks({ 'text/html': '<p>rendered</p>', 'text/plain': doc })
    expect(blocks).toEqual(expect.arrayContaining(expected))
  })
})

describe('pasting an image copied outside the app', () => {
  // A browser's Copy Image carries the PNG and an `<img>` pointing back at the
  // web. The note has to keep the picture, not a link a `blob:` or expired URL
  // leaves blank (#7199).
  async function pasteWithImageFile(
    html: string
  ): Promise<{ editor: BlockNoteEditor; uploads: string[] }> {
    const uploads: string[] = []
    const editor = mountEditor(async (file) => {
      uploads.push(file.name)
      return `memry-file://local/attachments/${file.name}`
    })
    const intro = findText(editor, 'Intro')
    select(editor, intro.to, intro.to)
    const data = new FakeDataTransfer()
    data.setData('text/html', html)
    data.files.push(
      new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })
    )
    const before = JSON.stringify(editor.document)
    dispatchClipboardEvent(editor, 'paste', data)
    await vi.waitFor(() => expect(JSON.stringify(editor.document)).not.toBe(before))
    return { editor, uploads }
  }

  it.each([
    [
      'a browser Copy Image',
      '<html><body>\r\n<!--StartFragment--><img src="blob:https://web.example/5f1c" alt="cat"/><!--EndFragment-->\r\n</body></html>'
    ],
    [
      'a Docs image with its stylesheet and zero-width marks',
      '<style>p{margin:0}</style><b id="docs-internal-guid">\u200b<img src="https://lh7.example/cat"></b>'
    ]
  ])('saves the picture when the HTML is only the image (%s)', async (_source, html) => {
    const { editor, uploads } = await pasteWithImageFile(html)
    await vi.waitFor(() =>
      expect(
        editor.document
          .filter((block) => block.type === 'image')
          .map((block: any) => block.props.url)
      ).toEqual(['memry-file://local/attachments/image.png'])
    )
    expect(uploads).toEqual(['image.png'])
  })

  it('pastes the HTML when it carries text next to the image', async () => {
    const { editor, uploads } = await pasteWithImageFile(
      '<p>Quarterly numbers</p><img src="https://example.com/chart.png">'
    )
    expect(uploads).toEqual([])
    expect(JSON.stringify(editor.document)).toContain('Quarterly numbers')
  })
})

// #7217: WebKitGTK names a file manager's copy as `text/uri-list` and hands the page neither the
// files nor the list, so the paste asks the shell for them.
describe('pasting files a Linux file manager copied', () => {
  it('asks the shell for the files when the page was handed none', () => {
    const pasteOsFiles = vi.fn()
    const editor = mountEditor(undefined, pasteOsFiles)
    const before = JSON.stringify(editor.document)
    const data = new FakeDataTransfer()
    data.setData('text/uri-list', '')

    dispatchClipboardEvent(editor, 'paste', data)

    expect(pasteOsFiles).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(editor.document)).toBe(before)
  })

  it('pastes a copied web link as a link without asking the shell', () => {
    const pasteOsFiles = vi.fn()
    const editor = mountEditor(undefined, pasteOsFiles)
    placeCursorAfter(editor, 'Intro')
    const data = new FakeDataTransfer()
    data.setData('text/uri-list', 'https://example.com/')
    data.setData('text/plain', 'https://example.com/')

    dispatchClipboardEvent(editor, 'paste', data)

    expect(pasteOsFiles).not.toHaveBeenCalled()
    expect(JSON.stringify(editor.document[0])).toContain('https://example.com/')
  })
})

describe('pasting into a table cell', () => {
  it('drops a plain sentence into the cell holding the cursor', () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Ship it')

    pastePlainText(editor, ' today')

    expect(tableCells(editor)).toEqual([
      ['Task', 'Owner'],
      ['Ship it today', 'Kaan'],
      ['Review', 'Nobody']
    ])
  })

  it('keeps multi-line text inside the one cell instead of splitting the row', () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Review')

    pastePlainText(editor, 'first line\nsecond line')

    const cells = tableCells(editor)
    expect(cells).toHaveLength(3)
    expect(cells.every((row) => row.length === 2)).toBe(true)
    expect(cells[2][0]).toContain('first line')
    expect(cells[2][0]).toContain('second line')
  })

  it('pastes text that looks like a markdown table as text, leaving the row alone', () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Nobody')

    // Read as markdown this is a 2x2 table, and prosemirror-tables used to
    // splice its cells over the row — wiping "Nobody" and growing a column.
    pastePlainText(editor, '| a | b |\n| - | - |\n| 1 | 2 |')

    const cells = tableCells(editor)
    expect(cells.every((row) => row.length === 2)).toBe(true)
    expect(cells[2][1]).toContain('Nobody')
    expect(cells[2][1]).toContain('| a | b |')
  })

  it('pastes text that looks like a markdown list as text', () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Nobody')

    pastePlainText(editor, '- one\n- two')

    const cells = tableCells(editor)
    expect(cells.every((row) => row.length === 2)).toBe(true)
    expect(cells[2][1]).toContain('- one')
    expect(cells[2][1]).toContain('- two')
  })

  it('leaves the default handler untouched outside a table', () => {
    const editor = mountEditor()
    const intro = findText(editor, 'Intro')
    select(editor, intro.to, intro.to)

    expect(isSelectionInTableCell(editor)).toBe(false)

    // Outside a cell the handler must forward with no options at all, so
    // BlockNote keeps reading pasted text as markdown everywhere else.
    const calls: Array<unknown> = []
    handleEditorPaste({
      editor,
      defaultPasteHandler: (options) => {
        calls.push(options)
        return true
      }
    } as any)
    expect(calls).toEqual([undefined])
  })

  it('turns markdown parsing off inside a cell', () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Nobody')

    expect(isSelectionInTableCell(editor)).toBe(true)

    const calls: Array<unknown> = []
    handleEditorPaste({
      editor,
      defaultPasteHandler: (options) => {
        calls.push(options)
        return true
      }
    } as any)
    expect(calls).toEqual([{ prioritizeMarkdownOverHTML: false, plainTextAsMarkdown: false }])
  })

  it('defers to the default handler when the editor cannot answer', () => {
    // A paste landing mid-teardown: `transact` has no view to read a selection
    // from. That must not escape into the DOM paste handler, which would take
    // pasting down with it — the answer is simply "not in a cell".
    const tornDownEditor = {
      transact: () => {
        throw new Error('editor view is gone')
      }
    } as never as BlockNoteEditor

    expect(isSelectionInTableCell(tornDownEditor)).toBe(false)

    const calls: Array<unknown> = []
    handleEditorPaste({
      editor: tornDownEditor,
      defaultPasteHandler: (options) => {
        calls.push(options)
        return true
      }
    } as any)
    expect(calls).toEqual([undefined])
  })

  it('moves text from one cell to another on cut and paste', () => {
    const editor = mountEditor()
    const source = findText(editor, 'Nobody')
    select(editor, source.from, source.to)

    const clipboard = new FakeDataTransfer()
    dispatchClipboardEvent(editor, 'cut', clipboard)
    expect(tableCells(editor)[2][1]).toBe('')

    placeCursorAfter(editor, 'Kaan')
    dispatchClipboardEvent(editor, 'paste', clipboard)

    expect(tableCells(editor)).toEqual([
      ['Task', 'Owner'],
      ['Ship it', 'KaanNobody'],
      ['Review', '']
    ])
  })

  it('still pastes a copied cell range as a range', () => {
    const editor = mountEditor()
    const start = findText(editor, 'Ship it')
    const end = findText(editor, 'Kaan')
    select(editor, start.from, end.to)

    const clipboard = new FakeDataTransfer()
    dispatchClipboardEvent(editor, 'copy', clipboard)
    expect(clipboard.types).toContain('blocknote/html')

    placeCursorAfter(editor, 'Review')
    dispatchClipboardEvent(editor, 'paste', clipboard)

    // A range keeps its shape: the two copied cells land side by side.
    expect(tableCells(editor)[2].slice(0, 2)).toEqual(['Ship it', 'Kaan'])
  })

  it('keeps the pasted text through a save and reopen', async () => {
    const editor = mountEditor()
    placeCursorAfter(editor, 'Nobody')
    pastePlainText(editor, ' (unassigned)')

    const markdown = await serializeBlocksPreservingBlanks(editor, editor.document)
    expect(markdown).toContain('(unassigned)')

    const reopened = await parseMarkdownPreservingBlanks(editor, markdown)
    const table = reopened.find((block) => block.type === 'table') as any
    const reopenedCells = table.content.rows.map((row: any) =>
      row.cells.map((cell: any) =>
        (cell.content ?? []).map((inline: any) => inline.text ?? '').join('')
      )
    )
    expect(reopenedCells.at(-1)).toEqual(['Review', 'Nobody (unassigned)'])
  })
})
