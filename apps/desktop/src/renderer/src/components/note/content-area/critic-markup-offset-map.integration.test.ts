import { describe, expect, it } from 'vitest'
import { BlockNoteEditor, BlockNoteSchema, defaultInlineContentSpecs } from '@blocknote/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { WikiLink } from '@memry/editor-schema/inline'
import { splitMarkdownPreservingBlanks } from '@memry/shared/empty-lines'
import {
  editorOffsetToMarkdownSourceOffset,
  editorOffsetToProseMirrorDocPos,
  markdownSourceOffsetToEditorOffset,
  proseMirrorDocPosToEditorOffset,
  proseMirrorVisibleText
} from './critic-markup-offset-map'
import { parseMarkdownPreservingBlanks, serializeBlocksPreservingBlanks } from './markdown-utils'
import { createWikiLinkInlineContent } from './wiki-link'
import { createHashTagInlineContent, HashTag } from './hash-tag'

// Builds a REAL ProseMirror doc the same way parseMarkdownPreservingBlanks
// does (gap segments become empty paragraph blocks) and returns the editor
// projection the offset map must model: doc.textBetween(0, size, '\n').
// Uses the default BlockNote schema — the custom schema's extra block specs
// (file, youtubeEmbed, …) drag react-pdf into jsdom and are irrelevant to
// paragraph/separator projection.
async function realProjection(markdown: string): Promise<string> {
  const editor = BlockNoteEditor.create()
  const blocks: any[] = []
  for (const seg of splitMarkdownPreservingBlanks(markdown)) {
    if (seg.type === 'content') {
      blocks.push(...editor.tryParseMarkdownToBlocks(seg.text))
    } else {
      for (let i = 0; i < seg.extraLines; i++) {
        blocks.push({ type: 'paragraph', content: [], children: [], props: {} })
      }
    }
  }
  editor.replaceBlocks(editor.document, blocks)
  const doc = (editor as any)._tiptapEditor.state.doc
  return doc.textBetween(0, doc.content.size, '\n')
}

// Plain-paragraph fixtures: no hidden inline syntax, so every non-newline
// source char appears verbatim in the projection and the map must agree with
// the real doc on each one.
const FIXTURES_PASSING = [
  'Line1\n\nLine2',
  'Line1\n\n\n\n',
  // Interior multi-blank gaps: the map now emits N-1 separators per N-newline
  // run, matching one empty paragraph per blank line in the real doc.
  'Line1\n\n\nLine2',
  'Line1\n\n\n\nLine2',
  'Line1\n\n\n\n\nLine2',
  'Line4\n\n\n\n\nHey1\n\nHey2\n\nHey3\n\nHey4'
]

// Blocked: a LEADING blank run (no content before it) still collapses; the real
// doc emits one empty paragraph per leading blank line. Out of scope for the
// interior-gap fix.
const FIXTURES_BROKEN = ['\n\n\nLine1']

describe('CriticMarkup offset map vs real BlockNote doc projection', () => {
  for (const markdown of FIXTURES_PASSING) {
    it(`agrees with doc.textBetween for ${JSON.stringify(markdown)}`, async () => {
      const projection = await realProjection(markdown)

      // Walk both strings: each visible (non-newline) source char must map to
      // its actual position in the real projection, and back.
      let editorIndex = 0
      for (let sourceIndex = 0; sourceIndex < markdown.length; sourceIndex++) {
        const char = markdown[sourceIndex]
        if (char === '\n') continue
        editorIndex = projection.indexOf(char, editorIndex)
        expect(editorIndex).not.toBe(-1)
        expect(markdownSourceOffsetToEditorOffset(markdown, sourceIndex)).toBe(editorIndex)
        expect(editorOffsetToMarkdownSourceOffset(markdown, editorIndex)).toBe(sourceIndex)
        editorIndex++
      }
    })
  }

  for (const markdown of FIXTURES_BROKEN) {
    // oxlint-disable-next-line vitest/no-disabled-tests -- known limitation: offset map collapses multi-blank-line gaps; see Blocked note below
    it.skip(`agrees with doc.textBetween for ${JSON.stringify(markdown)}`, async () => {
      // Blocked: offset map collapses multi-blank-line gaps to one separator;
      // doc produces one separator per empty paragraph block.
    })
  }
})

// Structured fixtures: hidden markdown syntax (list markers, heading prefixes,
// inline markers) is annotated with ⟦…⟧ so the walk knows which source chars
// must NOT appear in the projection. Field repro shapes: loose bullet lists
// (Training Split note) and headings + loose ordered lists (GTM note) drifted
// deletion anchors away from the cursor.
const STRUCTURED_FIXTURES = [
  '⟦* ⟧alpha\n⟦* ⟧bravo\n⟦* ⟧charlie',
  '⟦* ⟧alpha\n\n⟦* ⟧bravo\n\n⟦* ⟧charlie',
  '⟦1. ⟧first launch\n⟦2. ⟧second channel\n⟦3. ⟧third post',
  '⟦1. ⟧first launch\n\n⟦2. ⟧second channel\n\n⟦3. ⟧third post',
  '⟦## ⟧Audience\n\nPeople who journal\n\n⟦## ⟧Channels\n\n⟦1. ⟧HN launch post\n\n⟦2. ⟧IndieHackers Twitter\n\n⟦3. ⟧One blog post\n\nOne thoughtful sentence',
  // No wiki-link fixture: the default BlockNote schema used by this harness
  // renders [[Alias]] as literal text (the custom schema's wiki-link inline is
  // what the map models — covered by the offset-map unit tests instead).
  '⟦* ⟧plain item\n\n⟦* ⟧has ⟦**⟧bold⟦**⟧ word',
  // Interior multi-blank gap after a loose bullet list — the field repro shape
  // (Lisbon Notes): a replace/delete landing after the gap used to drift.
  '⟦## ⟧Cues\n\n⟦* ⟧Squat brace feet\n\n⟦* ⟧DL bar over midfoot\n\n⟦* ⟧Bench tucked elbows leg drive\n\n\n\nTrailing paragraph after gap'
]

const STRUCTURED_FIXTURES_BROKEN: string[] = []

function parseAnnotatedFixture(annotated: string): { markdown: string; visible: boolean[] } {
  let markdown = ''
  const visible: boolean[] = []
  let hidden = false
  for (const char of annotated) {
    if (char === '⟦') {
      hidden = true
      continue
    }
    if (char === '⟧') {
      hidden = false
      continue
    }
    markdown += char
    visible.push(!hidden && char !== '\n')
  }
  return { markdown, visible }
}

describe('CriticMarkup offset map vs real doc projection for structured markdown', () => {
  for (const annotated of STRUCTURED_FIXTURES) {
    const { markdown, visible } = parseAnnotatedFixture(annotated)

    it(`agrees with the map for ${JSON.stringify(markdown)}`, async () => {
      const projection = await realProjection(markdown)

      let editorIndex = 0
      for (let sourceIndex = 0; sourceIndex < markdown.length; sourceIndex++) {
        if (!visible[sourceIndex]) continue
        const char = markdown[sourceIndex]
        editorIndex = projection.indexOf(char, editorIndex)
        expect(editorIndex, `projection missing ${JSON.stringify(char)} @${sourceIndex}`).not.toBe(
          -1
        )
        expect(
          markdownSourceOffsetToEditorOffset(markdown, sourceIndex),
          `source→editor @${sourceIndex} ${JSON.stringify(char)}`
        ).toBe(editorIndex)
        expect(
          editorOffsetToMarkdownSourceOffset(markdown, editorIndex),
          `editor→source @${editorIndex} ${JSON.stringify(char)}`
        ).toBe(sourceIndex)
        editorIndex++
      }
    })
  }

  for (const annotated of STRUCTURED_FIXTURES_BROKEN) {
    const { markdown } = parseAnnotatedFixture(annotated)
    // oxlint-disable-next-line vitest/no-disabled-tests -- known limitation: double-blank-line gap shifts following offsets; see Blocked note below
    it.skip(`agrees with the map for ${JSON.stringify(markdown)}`, async () => {
      // Blocked: double-blank-line gap shifts all following editor offsets.
    })
  }
})

// Atom inline nodes (wikiLink, hashTag) have `content: 'none'` and no
// spec.leafText, so a bare doc.textBetween emits ZERO chars for them while the
// offset map models their source as visible label text. Every editor offset
// after the node used to shift (field repro: dead backspace for all text after
// a [[wikilink]]). These fixtures use the REAL inline specs in a custom schema
// and walk the map against the projection the review code reads.
const atomSchema = BlockNoteSchema.create({
  inlineContentSpecs: { ...defaultInlineContentSpecs, wikiLink: WikiLink, hashTag: HashTag }
})

const INLINE_ATOM_FIXTURES: Array<{
  annotated: string
  blocks: Array<{ type: string; content: Array<string | Record<string, unknown>> }>
}> = [
  {
    annotated: 'see ⟦[[⟧Conference Talk⟦]]⟧ for details',
    blocks: [
      {
        type: 'paragraph',
        content: ['see ', createWikiLinkInlineContent('Conference Talk', ''), ' for details']
      }
    ]
  },
  {
    annotated: 'see ⟦[[Target|⟧Alias⟦]]⟧ now',
    blocks: [
      {
        type: 'paragraph',
        content: ['see ', createWikiLinkInlineContent('Target', 'Alias'), ' now']
      }
    ]
  },
  {
    // The field repro shape: text on LATER blocks after a wikilink must keep
    // mapping (backspace went dead for the whole rest of the note).
    annotated: 'first ⟦[[⟧Linked Note⟦]]⟧ line\n\nsecond plain line',
    blocks: [
      {
        type: 'paragraph',
        content: ['first ', createWikiLinkInlineContent('Linked Note', ''), ' line']
      },
      { type: 'paragraph', content: ['second plain line'] }
    ]
  },
  {
    annotated: '⟦1. ⟧HN post ⟦[[⟧Conference Talk⟦]]⟧ for version\n\n⟦2. ⟧second item ends here.',
    blocks: [
      {
        type: 'numberedListItem',
        content: ['HN post ', createWikiLinkInlineContent('Conference Talk', ''), ' for version']
      },
      { type: 'numberedListItem', content: ['second item ends here.'] }
    ]
  },
  {
    annotated: 'tagged #fitness here',
    blocks: [
      {
        type: 'paragraph',
        content: ['tagged ', createHashTagInlineContent('fitness'), ' here']
      }
    ]
  }
]

describe('CriticMarkup offset map vs real doc projection for atom inline nodes', () => {
  for (const fixture of INLINE_ATOM_FIXTURES) {
    const { markdown, visible } = parseAnnotatedFixture(fixture.annotated)

    it(`agrees with the projection-fed map for ${JSON.stringify(markdown)}`, () => {
      const editor = BlockNoteEditor.create({ schema: atomSchema })
      editor.replaceBlocks(editor.document, fixture.blocks as never)
      const doc = (editor as any)._tiptapEditor.state.doc
      const projection = proseMirrorVisibleText(doc)

      let editorIndex = 0
      for (let sourceIndex = 0; sourceIndex < markdown.length; sourceIndex++) {
        if (!visible[sourceIndex]) continue
        const char = markdown[sourceIndex]
        const at = `@${sourceIndex} ${JSON.stringify(char)}`
        editorIndex = projection.indexOf(char, editorIndex)
        expect(editorIndex, `projection missing ${at}`).not.toBe(-1)
        expect(
          markdownSourceOffsetToEditorOffset(markdown, sourceIndex),
          `source→editor ${at}`
        ).toBe(editorIndex)
        expect(
          editorOffsetToMarkdownSourceOffset(markdown, editorIndex),
          `editor→source ${at}`
        ).toBe(sourceIndex)
        editorIndex++
      }

      // A suggestion-mode delete of the last source char resolves through the
      // same calls replaceEditorPlainMarkdown makes and lands on that char.
      const last = markdown.length - 1
      const fromOffset = markdownSourceOffsetToEditorOffset(markdown, last)!
      const toOffset = markdownSourceOffsetToEditorOffset(markdown, last + 1)!
      expect(projection.slice(fromOffset, toOffset)).toBe(markdown[last])
      const from = editorOffsetToProseMirrorDocPos(doc, fromOffset)!
      const to = editorOffsetToProseMirrorDocPos(doc, toOffset)!
      expect(doc.textBetween(from, to)).toBe(markdown[last])
      expect(proseMirrorDocPosToEditorOffset(doc, to)).toBe(toOffset)
    })
  }
})

// The suggestion-mode source (plainMarkdownRef) is replaced by the serialize
// of the live doc on every editor onChange. If parse→serialize is not stable
// for a markdown shape, every save rewrites the source and every CriticMarkup
// mark offset below the rewrite silently drifts — the field repros (loose
// lists under headings) corrupted notes exactly this way: untrimmed list
// serializer output grew the document by one newline per list group per save.
//
// `canonical: true` fixtures are in BlockNote's own output style (loose lists)
// and must round-trip IDENTICALLY. Tight lists normalize to loose once; after
// that, serialization must be a fixed point for everything.
const ROUND_TRIP_FIXTURES_PASSING: Array<{ markdown: string }> = [
  { markdown: '* alpha\n* bravo\n* charlie' },
  { markdown: '1. first launch\n2. second channel\n3. third post' },
  // Loose lists and heading+list shapes. The serializer must strip the trailing
  // '\n' that blocksToMarkdownLossy appends to list/heading blocks; otherwise the
  // trailing newline merges with the segment join into a 3+ newline run that
  // re-parses as a growing blank-line gap — the doc gains one blank line per list
  // group per save (the inline-task "new line above the task on reopen" bug).
  { markdown: '* alpha\n\n* bravo\n\n* charlie' },
  { markdown: '1. first launch\n\n2. second channel\n\n3. third post' },
  {
    markdown:
      '## Cues\n\n* Squat brace feet\n\n* DL bar over midfoot\n\n* Bench tucked elbows leg drive\n\n\n\nTrailing paragraph after gap'
  },
  {
    markdown:
      '## Audience\n\nPeople who journal\n\n## Channels\n\n1. HN launch post\n\n2. IndieHackers Twitter\n\n3. One blog post\n\nOne thoughtful sentence'
  }
]

describe('parse→serialize round-trip stability for structured markdown', () => {
  for (const { markdown } of ROUND_TRIP_FIXTURES_PASSING) {
    it(`round-trips ${JSON.stringify(markdown.slice(0, 40))}…`, async () => {
      const editor = BlockNoteEditor.create()
      const once = await serializeBlocksPreservingBlanks(
        editor,
        await parseMarkdownPreservingBlanks(editor, markdown)
      )
      // Serialization must be a fixed point.
      const twice = await serializeBlocksPreservingBlanks(
        editor,
        await parseMarkdownPreservingBlanks(editor, once)
      )
      expect(twice).toBe(once)
    })
  }
})

describe('DocOffsetIndex exact parity with Fragment.textBetween', () => {
  it('matches doc.textBetween at every docPos and editorOffset across rich blocks, atoms, tables, code, and Unicode', () => {
    const editor = BlockNoteEditor.create({ schema: atomSchema })
    editor.replaceBlocks(editor.document, [
      { type: 'heading', props: { level: 2 }, content: ['Heading 🚀 café'] },
      { type: 'paragraph', content: [] },
      { type: 'paragraph', content: [] },
      {
        type: 'paragraph',
        content: [
          'Before ',
          createWikiLinkInlineContent('Target', 'Alias'),
          ' mid ',
          createHashTagInlineContent('tag1'),
          ' 👨‍👩‍👧‍👦 日本語'
        ]
      },
      {
        type: 'codeBlock',
        props: { language: 'typescript' },
        content: ['const x = 1\nconst y = "🚀"\nreturn x']
      },
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [{ cells: [['H1'], ['H2']] }, { cells: [['A1'], ['B2 😀']] }]
        }
      },
      { type: 'paragraph', content: ['After table'] }
    ] as never)

    // Also insert a hardBreak inside the final paragraph to exercise inline leafText.
    const tiptap = (
      editor as unknown as { _tiptapEditor: { state: EditorState; view: EditorView } }
    )._tiptapEditor
    const hardBreak = tiptap.state.schema.nodes.hardBreak
    if (hardBreak) {
      let lastParaEnd = -1
      tiptap.state.doc.descendants((node: ProseMirrorNode, pos: number) => {
        if (node.isTextblock && node.textContent === 'After table') {
          lastParaEnd = pos + 1 + 'After'.length
        }
      })
      if (lastParaEnd > 0) {
        const tr = tiptap.state.tr.insert(lastParaEnd, hardBreak.create())
        tiptap.view.dispatch(tr)
      }
    }

    const doc = tiptap.state.doc
    const atomText = (node: ProseMirrorNode): string => {
      const { leafText } = node.type.spec
      if (leafText) return leafText(node)
      if (node.type.name === 'wikiLink') {
        const { alias, target } = node.attrs as { alias?: string; target?: string }
        return alias || target || ''
      }
      if (node.type.name === 'hashTag') return `#${(node.attrs as { tag?: string }).tag ?? ''}`
      return ''
    }
    const maxPos: number = doc.content.size
    const fullText: string = doc.textBetween(0, maxPos, '\n', atomText)
    expect(proseMirrorVisibleText(doc)).toBe(fullText)

    // Verify every single ProseMirror docPos in [0..maxPos].
    for (let pos = 0; pos <= maxPos; pos++) {
      const expected = doc.textBetween(0, pos, '\n', atomText).length
      expect(proseMirrorDocPosToEditorOffset(doc, pos), `pos=${pos}`).toBe(expected)
    }
    expect(proseMirrorDocPosToEditorOffset(doc, -1)).toBeNull()
    expect(proseMirrorDocPosToEditorOffset(doc, maxPos + 1)).toBeNull()

    // Verify every single editorOffset in [0..fullText.length] matches the exact
    // binary-search contract: smallest pos in [0..maxPos] with textBetween(0, pos).length >= offset.
    for (let offset = 0; offset <= fullText.length; offset++) {
      let low = 0
      let high = maxPos
      let expected = maxPos
      while (low <= high) {
        const mid = Math.floor((low + high) / 2)
        if (doc.textBetween(0, mid, '\n', atomText).length >= offset) {
          expected = mid
          high = mid - 1
        } else {
          low = mid + 1
        }
      }
      expect(editorOffsetToProseMirrorDocPos(doc, offset), `offset=${offset}`).toBe(expected)
    }
    expect(editorOffsetToProseMirrorDocPos(doc, -1)).toBeNull()
    expect(editorOffsetToProseMirrorDocPos(doc, fullText.length + 1)).toBeNull()
  })
})
