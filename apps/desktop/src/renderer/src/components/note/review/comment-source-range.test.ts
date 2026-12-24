import { BlockNoteEditor } from '@blocknote/core'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { placeCriticMarkupMarks } from '@memry/shared'
import {
  editorOffsetToProseMirrorDocPos,
  proseMirrorVisibleText
} from '../content-area/critic-markup-offset-map'
import { useCriticMarkupReview } from './use-critic-markup-review'

// A comment holds the markdown it covers (`start **bold`), not the words the
// editor shows (`start bold`): the file is written by placing `visibleText` at
// the mark's offsets, and shown words over bold or a link stand nowhere in the
// markdown, so the comment never reached the file (Electron af7bafeef7, #5574).
function commentOn(markdown: string, selected: string, occurrence = selected) {
  const editor = BlockNoteEditor.create()
  editor.replaceBlocks(editor.document, editor.tryParseMarkdownToBlocks(markdown))
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote's _tiptapEditor is untyped; the hook reads it structurally
  const tiptap = (editor as unknown as { _tiptapEditor: { state: { doc: never } } })._tiptapEditor
  const doc = tiptap.state.doc
  const shown = proseMirrorVisibleText(doc)
  const at = shown.indexOf(occurrence)
  expect(at, `${JSON.stringify(occurrence)} in ${JSON.stringify(shown)}`).not.toBe(-1)
  const from = editorOffsetToProseMirrorDocPos(doc, at)!
  const to = editorOffsetToProseMirrorDocPos(doc, at + occurrence.length)!

  const onMarkdownChange = vi.fn()
  const { result } = renderHook(() => useCriticMarkupReview({ markdown, onMarkdownChange }))
  act(() => result.current.handleEditorReady({ _tiptapEditor: tiptap }))
  act(() => result.current.openCommentComposer({ text: selected, isEmpty: false, from, to }))
  act(() =>
    result.current.submitComment({
      body: 'Check this.',
      mentions: [],
      attachments: [],
      formatRanges: []
    })
  )
  const [mark] = result.current.marks
  return { mark, saved: onMarkdownChange.mock.lastCall?.[0] as string | undefined }
}

describe('a comment anchors to the markdown its selection covers', () => {
  it('over bold text', () => {
    const markdown = 'Note: start **bold** text.'
    const { mark, saved } = commentOn(markdown, 'start bold')

    expect(mark.visibleText).toBe('start **bold')
    expect(markdown.slice(mark.start, mark.end)).toBe(mark.visibleText)
    expect(placeCriticMarkupMarks(markdown, [mark]).unplaced).toEqual([])
    expect(saved).toContain('{==start **bold==}{>>')
  })

  it('over a link', () => {
    const markdown = 'Read see [link](https://example.com) here today.'
    const { mark, saved } = commentOn(markdown, 'see link here')

    expect(mark.visibleText).toBe('see [link](https://example.com) here')
    expect(markdown.slice(mark.start, mark.end)).toBe(mark.visibleText)
    expect(saved).toContain('{==see [link](https://example.com) here==}{>>')
  })

  it('with leading whitespace in the selection', () => {
    const markdown = 'alpha beta gamma'
    // The composer trims the selection's text; its positions still cover the space.
    const { mark, saved } = commentOn(markdown, 'beta', ' beta')

    expect(mark).toMatchObject({ visibleText: 'beta', start: 6, end: 10 })
    expect(saved).toContain('alpha {==beta==}{>>')
  })
})
