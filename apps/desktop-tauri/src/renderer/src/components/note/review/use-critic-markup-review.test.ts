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
  const { result } = renderHook(() =>
    useCriticMarkupReview({ markdown: saved, onMarkdownChange: vi.fn() })
  )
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
  return { result, writeMarks }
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
