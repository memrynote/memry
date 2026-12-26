import { BlockNoteEditor, type Block } from '@blocknote/core'
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

import { withCollaborationIfLive } from '../collaboration-options'
import { editorSchema } from '../editor-schema'
import { extractInlineTags } from '../hash-tag'
import { parseMarkdownPreservingBlanks } from '../markdown-utils'
import { extractHeadings } from '../wiki-link-utils'
import { scanSharedDoc } from './shared-doc-open'
import { useEditorSync } from './use-editor-sync'

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLElement; doc: Y.Doc }> = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const { editor, el, doc } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
    doc.destroy()
  }
})

function createCollabEditor(): { editor: BlockNoteEditor; doc: Y.Doc; fragment: Y.XmlFragment } {
  const doc = new Y.Doc()
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(fragment, { schema: editorSchema })
  ) as unknown as BlockNoteEditor
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  mounted.push({ editor, el, doc })
  return { editor, doc, fragment }
}

function spyOnEditorDocumentGetter(): ReturnType<typeof vi.fn> {
  const descriptor = Object.getOwnPropertyDescriptor(BlockNoteEditor.prototype, 'document')
  if (!descriptor?.get) throw new Error('Expected BlockNoteEditor.prototype.document getter')
  const spy = vi.fn()
  const originalGet = descriptor.get
  vi.spyOn(BlockNoteEditor.prototype, 'document', 'get').mockImplementation(function (
    this: unknown
  ) {
    spy()
    return originalGet.call(this)
  })
  return spy
}

describe('shared-doc-open single-pass optimization', () => {
  it('opens an already-promoted collaborative note with 0 editor.document conversions', () => {
    const { editor, fragment } = createCollabEditor()
    editor.replaceBlocks(editor.document, [
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Intro' },
      {
        id: 'p1',
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Already promoted ', styles: {} },
          { type: 'wikiLink', props: { target: 'Target Note', alias: '' } },
          { type: 'text', text: ' and ', styles: {} },
          { type: 'hashTag', props: { tag: 'work', color: 'blue', icon: '' } }
        ]
      },
      {
        id: 'c1',
        type: 'codeBlock',
        props: { language: 'ts' },
        content: 'const x = "[[raw]] #work"'
      },
      {
        id: 'i1',
        type: 'image',
        props: { url: 'https://example.com/photo.png', name: 'photo.png', caption: '' }
      },
      { id: 'h2', type: 'heading', props: { level: 2 }, content: 'Details' }
    ] as never)

    const docGetterSpy = spyOnEditorDocumentGetter()
    const replaceSpy = vi.spyOn(editor, 'replaceBlocks')
    const onHeadingsChange = vi.fn()
    const onInlineTagsChange = vi.fn()

    renderHook(() =>
      useEditorSync({
        editor,
        noteId: 'clean-note',
        yjsFragment: fragment,
        noteTags: ['work'],
        tagColorMap: new Map([['work', 'blue']]),
        onHeadingsChange,
        onInlineTagsChange
      })
    )

    expect(docGetterSpy).toHaveBeenCalledTimes(0)
    expect(replaceSpy).toHaveBeenCalledTimes(0)
    expect(onHeadingsChange).toHaveBeenCalledWith([
      { id: 'h1', text: 'Intro', level: 1, position: 0 },
      { id: 'h2', text: 'Details', level: 2, position: 40 }
    ])
    expect(onInlineTagsChange).toHaveBeenCalledWith(['work'], 'load')
  })

  it('converts editor.document at most once and calls replaceBlocks once when legacy tokens need promotion', () => {
    const { editor, fragment } = createCollabEditor()
    editor.replaceBlocks(editor.document, [
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Legacy doc' },
      {
        id: 'p1',
        type: 'paragraph',
        content: [{ type: 'text', text: 'See [[Alpha]] and #work today', styles: {} }]
      },
      {
        id: 'img1',
        type: 'image',
        props: {
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          name: 'Video',
          caption: ''
        }
      }
    ] as never)

    const docGetterSpy = spyOnEditorDocumentGetter()
    const replaceSpy = vi.spyOn(editor, 'replaceBlocks')
    const onHeadingsChange = vi.fn()
    const onInlineTagsChange = vi.fn()

    renderHook(() =>
      useEditorSync({
        editor,
        noteId: 'legacy-note',
        yjsFragment: fragment,
        noteTags: ['work'],
        tagColorMap: new Map([['work', 'blue']]),
        onHeadingsChange,
        onInlineTagsChange
      })
    )

    // Only 1 `editor.document` read for all promotions combined + 1 `replaceBlocks`.
    expect(docGetterSpy).toHaveBeenCalledTimes(1)
    expect(replaceSpy).toHaveBeenCalledTimes(1)
    expect(onHeadingsChange).toHaveBeenCalledWith([
      { id: 'h1', text: 'Legacy doc', level: 1, position: 0 }
    ])
    expect(onInlineTagsChange).toHaveBeenCalledWith(['work'], 'load')

    // Verify all 3 promotions actually applied.
    const finalBlocks = editor.document as Block[]
    expect(finalBlocks[2].type).toBe('youtubeEmbed')
    const p1Content = finalBlocks[1].content as Array<{ type: string }>
    expect(p1Content.some((item) => item.type === 'wikiLink')).toBe(true)
    expect(p1Content.some((item) => item.type === 'hashTag')).toBe(true)
  })

  it('matches extractHeadings(editor.document) and extractInlineTags(editor.document) across varied documents', async () => {
    const { editor } = createCollabEditor()

    const fixtures = [
      // Headings of levels 1-3, empty heading, heading with bold/code/link/hardbreak, nested heading,
      // inline tags in plain text, bold text, code blocks, links, mixed case duplicates, tables
      [
        '# Heading One with **bold** and `code` and [a link](https://example.com)',
        '',
        '## ',
        '',
        '### Nested tags #Alpha #beta #ALPHA and [link #ignored-in-link](https://example.com)',
        '',
        '- Bullet item with #nested/tag',
        '  - Deep bullet #deep',
        '',
        '```ts',
        'const ignored = "#not-a-tag"',
        '```',
        '',
        '| Col A | Col B |',
        '| --- | --- |',
        '| #table-tag | plain |'
      ].join('\n'),
      // Randomized seeded document with 80 mixed blocks
      Array.from({ length: 80 }, (_, idx) => {
        const mod = idx % 7
        if (mod === 0) return `# Top ${idx} **bold**`
        if (mod === 1) return `## Sub ${idx} [ref](https://example.com/${idx})`
        if (mod === 2) return `### Leaf ${idx}`
        if (mod === 3) return `Paragraph ${idx} #tag-${idx % 9} and **#bold-${idx % 5}**`
        if (mod === 4) return `- Item ${idx} #list-${idx % 4}`
        if (mod === 5) return `\`\`\`js\n// #code-${idx}\n\`\`\``
        return `Plain text line ${idx} with no tags`
      }).join('\n\n')
    ]

    for (const markdown of fixtures) {
      const blocks = await parseMarkdownPreservingBlanks(editor, markdown)
      editor.replaceBlocks(editor.document, blocks)

      // Also inject a promoted hashTag chip, a wikiLink inside a heading, and a hardBreak
      const existing = editor.document as Block[]
      editor.insertBlocks(
        [
          {
            type: 'heading',
            props: { level: 2 },
            content: [
              { type: 'text', text: 'Before ', styles: {} },
              { type: 'wikiLink', props: { target: 'Note', alias: '' } },
              { type: 'text', text: ' After', styles: { bold: true } }
            ]
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Line 1\n#after-break ', styles: {} },
              { type: 'hashTag', props: { tag: 'ChipTag', color: 'green', icon: '' } }
            ]
          }
        ] as never,
        existing[existing.length - 1],
        'after'
      )

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- internal tiptap state holds the live ProseMirror doc
      const pmDoc = (editor as unknown as { _tiptapEditor: { state: { doc: any } } })._tiptapEditor
        .state.doc
      const scanned = scanSharedDoc(pmDoc, {
        checkHashTags: true,
        wantHeadings: true,
        wantInlineTags: true
      })
      const referenceBlocks = editor.document as Block[]

      expect(scanned.headings).toEqual(extractHeadings(referenceBlocks))
      expect(scanned.inlineTags).toEqual(extractInlineTags(referenceBlocks))
    }
  })
})
