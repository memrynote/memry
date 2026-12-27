import { describe, expect, it } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import type { EditorState } from '@tiptap/pm/state'
import * as Y from 'yjs'
import { bindSuggestionUndo, suggestionAnchors } from '@memry/shared'
import { DecorationSet } from '@tiptap/pm/view'
import type { CriticMarkupMark } from '@memry/shared'
import { createCriticMarkupDecorationPlugin } from './critic-markup-decorations'
import {
  markdownSourceOffsetToEditorOffset,
  proseMirrorDocPosToEditorOffset
} from './critic-markup-offset-map'

/** Each highlight's editor text and editor offset. */
function highlights(
  markdown: string,
  marks: CriticMarkupMark[],
  plain: string,
  toEditorOffset: (sourceOffset: number) => number | null = () => null
): Array<{ text: string; at: number | null }> {
  const editor = BlockNoteEditor.create()
  editor.replaceBlocks(editor.document, editor.tryParseMarkdownToBlocks(markdown))
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote's _tiptapEditor is untyped
  const { state } = (editor as unknown as { _tiptapEditor: { state: EditorState } })._tiptapEditor
  const plugin = createCriticMarkupDecorationPlugin(
    () => marks,
    () => plain,
    toEditorOffset
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's decorations prop returns a DecorationSet
  const decorations = plugin.props.decorations?.call(plugin, state) as DecorationSet
  return decorations
    .find()
    .toSorted((a, b) => a.from - b.from)
    .map((decoration) => ({
      text: state.doc.textBetween(decoration.from, decoration.to),
      at: proseMirrorDocPosToEditorOffset(state.doc, decoration.from)
    }))
}

function comment(
  id: string,
  visibleText: string,
  start = 0,
  end = visibleText.length
): CriticMarkupMark {
  return { id, kind: 'comment', visibleText, body: 'Note.', start, end }
}

describe('CriticMarkup decorations', () => {
  it('does not decorate a surviving duplicate after the anchored occurrence is deleted', () => {
    const doc = new Y.Doc()
    const fragment = doc.getXmlFragment('prosemirror')
    const text = new Y.XmlText()
    fragment.push([text])
    text.insert(0, 'Alpha first. Alpha second.')
    const mark = {
      id: 's',
      kind: 'substitution',
      originalText: 'Old',
      visibleText: 'Alpha',
      start: 0,
      end: 5,
      ...suggestionAnchors(Y, text, 0, 5)
    } as const
    doc.getArray('criticMarkupMarks').push([mark])
    const stop = bindSuggestionUndo(Y, fragment)
    const undo = new Y.UndoManager(fragment)
    text.delete(0, 'Alpha first. '.length)
    const editor = BlockNoteEditor.create()
    editor.replaceBlocks(editor.document, editor.tryParseMarkdownToBlocks('Alpha second.'))
    const plugin = createCriticMarkupDecorationPlugin(
      () => [mark],
      () => 'Alpha second.',
      (offset) => offset,
      fragment
    )
    const afterDelete = plugin.props.decorations?.call(plugin, editor._tiptapEditor.state)
    expect(afterDelete).toEqual(DecorationSet.empty)

    undo.undo()
    stop()
    undo.destroy()
    text.insert(0, 'Alpha before. ')
    editor.replaceBlocks(editor.document, editor.tryParseMarkdownToBlocks(text.toString()))
    const state = editor._tiptapEditor.state
    const restored = plugin.props.decorations?.call(plugin, state)
    if (!(restored instanceof DecorationSet)) throw new Error('missing decorations')
    const [highlight] = restored.find()
    expect(state.doc.textBetween(0, highlight.from)).toBe('Alpha before. ')
    expect(state.doc.textBetween(highlight.from, highlight.to)).toBe('Alpha')
  })

  // A comment holds the markdown it covers, cut wherever the selection ended.
  // The highlight goes on the words the editor shows, also while the copy of
  // the note's text has not caught up with the comment yet.
  it("highlights the words a comment's markdown shows when the text copy lacks it", () => {
    const markdown = [
      'Note: start **bold** text, see [link 5](https://example.com/5) brown and `code_0` here.',
      '',
      'Rename snake_case_name later.'
    ].join('\n')
    const marks = [
      comment('bold', 'start **bold'),
      comment('link', 'nk 5](https://example.com/5) brown'),
      comment('code', 'and `code'),
      // An older build's comment holds the words as the editor shows them.
      comment('older', 'snake_case_name')
    ]

    expect(highlights(markdown, marks, '').map(({ text }) => text)).toEqual([
      'start bold',
      'nk 5 brown',
      'and code',
      'snake_case_name'
    ])
  })

  it('highlights the copy of the markdown at the comment offsets', () => {
    const markdown = 'One **bold** and two **bold** here.'
    const start = markdown.lastIndexOf('two **bold')
    const marks = [comment('second', 'two **bold', start, start + 'two **bold'.length)]

    expect(
      highlights(markdown, marks, markdown, (offset) =>
        markdownSourceOffsetToEditorOffset(markdown, offset)
      )
    ).toEqual([{ text: 'two bold', at: 'One bold and '.length }])
  })

  it('decorates 0, 1, 10, and 100 marks with exact ranges across multi-block notes', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `Paragraph ${i} with target${i} word.`)
    const markdown = lines.join('\n\n')
    const allMarks: CriticMarkupMark[] = lines.map((_, i) => {
      const token = `target${i}`
      const start = markdown.indexOf(token)
      return comment(`m-${i}`, token, start, start + token.length)
    })

    for (const count of [0, 1, 10, 100]) {
      const subset = allMarks.slice(0, count)
      const result = highlights(markdown, subset, markdown, (offset) =>
        markdownSourceOffsetToEditorOffset(markdown, offset)
      )
      expect(result).toHaveLength(count)
      expect(result.map((h) => h.text)).toEqual(subset.map((m) => m.visibleText))
    }
  })
})
