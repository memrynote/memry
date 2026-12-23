import { BlockNoteEditor } from '@blocknote/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { serializeCriticMarkup, type CriticMarkupMark } from '@memry/shared'
import {
  editorOffsetToProseMirrorDocPos,
  proseMirrorVisibleText
} from '../content-area/critic-markup-offset-map'
import type { ReviewDocBinding } from '../content-area'
import { useCriticMarkupReview } from './use-critic-markup-review'

type Tiptap = { state: { doc: never } }

// The editor showing `live`: what the user typed, which the review's own copy of the text
// (`onLivePlainMarkdownChange`) hears only 150 ms later.
function editorShowing(live: string): Tiptap {
  const editor = BlockNoteEditor.create()
  editor.replaceBlocks(editor.document, editor.tryParseMarkdownToBlocks(live))
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote's _tiptapEditor is untyped; the hook reads it structurally
  return (editor as unknown as { _tiptapEditor: Tiptap })._tiptapEditor
}

function selectionOf(tiptap: Tiptap, words: string) {
  const doc = tiptap.state.doc
  const at = proseMirrorVisibleText(doc).indexOf(words)
  expect(at, `${JSON.stringify(words)} shown`).not.toBe(-1)
  return {
    text: words,
    isEmpty: false,
    from: editorOffsetToProseMirrorDocPos(doc, at)!,
    to: editorOffsetToProseMirrorDocPos(doc, at + words.length)!
  }
}

/** A note bound to its doc, whose editor shows `live` while the review still holds `saved`. */
function commentRightAfterTyping(
  saved: string,
  live: string,
  words: string,
  readBody: () => Promise<string> = async () => live
) {
  const tiptap = editorShowing(live)
  const writeMarks = vi.fn<ReviewDocBinding['writeMarks']>()
  const onMarkdownChange = vi.fn<(markdown: string) => void>()
  const { result } = renderHook(() => useCriticMarkupReview({ markdown: saved, onMarkdownChange }))
  act(() => {
    result.current.handleEditorReady({ _tiptapEditor: tiptap })
    result.current.setMarksDocBound({ writeMarks, readBody })
  })
  act(() => result.current.openCommentComposer(selectionOf(tiptap, words)))
  act(() =>
    result.current.submitComment({
      body: 'Check this.',
      mentions: [],
      attachments: [],
      formatRanges: []
    })
  )
  return { result, writeMarks, onMarkdownChange }
}

const older: CriticMarkupMark = {
  id: 'c-old',
  kind: 'comment',
  visibleText: 'world',
  body: 'Older note.',
  start: 5,
  end: 10
}

describe('a comment made right after typing', () => {
  it('lands on the words just typed, which the debounced text lacks', async () => {
    const live = 'Draft line. Fresh words here.'
    const { result, writeMarks } = commentRightAfterTyping('Draft line.', live, 'Fresh words')

    await waitFor(() => expect(result.current.marks).toHaveLength(1))
    const [mark] = result.current.marks
    expect(live.slice(mark.start, mark.end)).toBe('Fresh words')
    expect(mark.visibleText).toBe('Fresh words')
    expect(result.current.plainMarkdown).toBe(live)
    expect(writeMarks).toHaveBeenCalledWith({ upsert: [mark], remove: [] })
  })

  it('keeps the older comments on their words when text was typed before them', async () => {
    const saved = serializeCriticMarkup('Keep world.', [older])
    const live = 'New start. Keep world.'
    const { result, writeMarks } = commentRightAfterTyping(saved, live, 'New start')

    await waitFor(() => expect(result.current.marks).toHaveLength(2))
    const [moved, added] = result.current.marks
    expect(moved.body).toBe('Older note.')
    expect(live.slice(moved.start, moved.end)).toBe('world')
    expect(live.slice(added.start, added.end)).toBe('New start')
    expect(writeMarks).toHaveBeenCalledWith({ upsert: [added], remove: [] })
  })

  it('falls back to the last known text when the body cannot be read', async () => {
    const { result } = commentRightAfterTyping(
      'Draft line.',
      'Draft line. More.',
      'Draft line',
      async () => {
        throw new Error('editor gone')
      }
    )

    await waitFor(() => expect(result.current.marks).toHaveLength(1))
    const [mark] = result.current.marks
    expect('Draft line.'.slice(mark.start, mark.end)).toBe('Draft line')
  })
})

const edit = { body: 'Edited.', mentions: [], attachments: [], formatRanges: [] }

// The doc owns a bound note's body: the window's save of its copy (1 s debounce) would land
// after the doc's write-back and replace the file with the text from before (#6858).
describe('review actions on a note bound to its doc', () => {
  it('never save the body; each change goes to the doc only', async () => {
    const live = 'Draft line. Fresh words here.'
    const { result, writeMarks, onMarkdownChange } = commentRightAfterTyping(
      'Draft line.',
      live,
      'Fresh words'
    )
    await waitFor(() => expect(result.current.marks).toHaveLength(1))
    const [mark] = result.current.marks
    // Typing after the submit reaches the doc; the window only follows it.
    act(() => result.current.followLivePlainMarkdown(`${live} Typed after.`, true))

    act(() => result.current.updateComment(mark.id, edit))
    act(() => result.current.deleteMark(mark.id))
    act(() => {
      expect(result.current.undoLastReviewAction()).toBe(true)
    })
    act(() => result.current.resolveMark(mark.id))

    expect(onMarkdownChange).not.toHaveBeenCalled()
    expect(writeMarks).toHaveBeenCalledTimes(5)
    expect(writeMarks).toHaveBeenLastCalledWith({ upsert: [], remove: [mark.id] })
  })

  it('save the body of a note with no doc, as before', () => {
    const tiptap = editorShowing('Draft line.')
    const onMarkdownChange = vi.fn<(markdown: string) => void>()
    const { result } = renderHook(() =>
      useCriticMarkupReview({ markdown: 'Draft line.', onMarkdownChange })
    )
    act(() => result.current.handleEditorReady({ _tiptapEditor: tiptap }))
    act(() => result.current.openCommentComposer(selectionOf(tiptap, 'Draft line')))
    act(() => result.current.submitComment({ ...edit, body: 'Check this.' }))

    const [mark] = result.current.marks
    expect(onMarkdownChange).toHaveBeenLastCalledWith(serializeCriticMarkup('Draft line.', [mark]))
    act(() => result.current.resolveMark(mark.id))
    expect(onMarkdownChange).toHaveBeenLastCalledWith('Draft line.')
  })
})
