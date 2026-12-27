import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import {
  deleteCriticMark,
  normalizeCriticMarkupCommentFormatRanges,
  parseCriticMarkup,
  resolveCriticMark,
  serializeCriticMarkup,
  type CriticMarkupCommentAttachmentRef,
  type CriticMarkupCommentFormatRange,
  type CriticMarkupCommentMentionRef,
  type CriticMarkupKind,
  type CriticMarkupMark
} from '@memry/shared'
import { createLogger } from '@/lib/logger'
import type { ReviewDocBinding, ReviewSelection } from '../content-area'
import {
  editorOffsetToMarkdownSourceOffset,
  editorOffsetToProseMirrorDocPos,
  markdownSourceOffsetToEditorOffset,
  proseMirrorDocPosToEditorOffset,
  proseMirrorVisibleText
} from '../content-area/critic-markup-offset-map'
import { rebaseMarks } from './rebase-marks'

const log = createLogger('Hook:CriticMarkupReview')

interface UseCriticMarkupReviewParams {
  markdown: string
  onMarkdownChange: (markdown: string) => void
}

type TiptapEditor = { state: EditorState; view: EditorView }
type BlockNoteHost = { _tiptapEditor?: TiptapEditor }

interface CommentDraft {
  text: string
  top?: number
  from?: number
  to?: number
}

export interface DraftSelectionRect {
  top: number
  bottom: number
  left: number
  right: number
}

interface ReviewUndoEntry {
  before: ReviewUndoSnapshot
  afterSerialized: string
}

interface ReviewUndoSnapshot {
  plainMarkdown: string
  marks: CriticMarkupMark[]
}

export interface SubmitCommentInput {
  body: string
  mentions: CriticMarkupCommentMentionRef[]
  attachments: CriticMarkupCommentAttachmentRef[]
  formatRanges: CriticMarkupCommentFormatRange[]
}

export interface CriticMarkupReviewController {
  editorInitialContent: string
  plainMarkdown: string
  marks: CriticMarkupMark[]
  activeDraft: CommentDraft | null
  hoveredMarkId: string | null
  markPositions: Record<string, number>
  handlePlainMarkdownChange: (plainMarkdown: string) => string
  /**
   * The live editor's text (the Y.Doc owns the body, so no save carries it): the marks move
   * with a `local` change; a remote one brings its marks through the doc.
   */
  followLivePlainMarkdown: (plainMarkdown: string, local: boolean) => void
  persistCurrentMarkdown: () => void
  handleEditorReady: (editor: unknown) => void
  openCommentComposer: (selection: ReviewSelection) => void
  cancelCommentDraft: () => void
  getActiveDraftSelectionRect: () => DraftSelectionRect | null
  getActiveDraftDomRange: () => Range | null
  submitComment: (input: SubmitCommentInput) => void
  updateComment: (id: string, input: SubmitCommentInput) => void
  getMarkdownSourceOffsetForEditorOffset: (editorOffset: number) => number | null
  getEditorOffsetForMarkdownSourceOffset: (sourceOffset: number) => number | null
  resolveMark: (id: string) => void
  deleteMark: (id: string) => void
  undoLastReviewAction: () => boolean
  /** Clears the review undo stack after a local body edit when live markdown tracking is paused. */
  invalidateReviewUndo: () => void
  setHoveredMarkId: (id: string | null) => void
  setMarkPositions: (positions: Record<string, number>) => void
  replaceMarksFromYjs: (marks: CriticMarkupMark[]) => void
  /**
   * A live Y.Doc is bound (its binding) or let go (`null`). While bound, the marks come from
   * it, each review action writes its change through the binding at once, and a new comment
   * is placed on the body the binding reads.
   */
  setMarksDocBound: (binding: ReviewDocBinding | null) => void
}

export function useCriticMarkupReview({
  markdown,
  onMarkdownChange
}: UseCriticMarkupReviewParams): CriticMarkupReviewController {
  const parsed = useMemo(() => parseCriticMarkup(markdown), [markdown])
  const parsedMarkIds = useMemo(() => new Set(parsed.marks.map((mark) => mark.id)), [parsed.marks])
  const [plainMarkdown, setPlainMarkdown] = useState(parsed.plainText)
  const [marks, setMarks] = useState<CriticMarkupMark[]>(parsed.marks)
  const [activeDraft, setActiveDraft] = useState<CommentDraft | null>(null)
  const [hoveredMarkId, setHoveredMarkId] = useState<string | null>(null)
  const [markPositions, setMarkPositions] = useState<Record<string, number>>({})

  const plainMarkdownRef = useRef(parsed.plainText)
  const marksRef = useRef(parsed.marks)
  const activeDraftRef = useRef<CommentDraft | null>(null)
  const editorRef = useRef<BlockNoteHost | null>(null)
  const emittedMarkdownsRef = useRef<string[]>([])
  const undoStackRef = useRef<ReviewUndoEntry[]>([])
  // Ids of marks added locally but not yet confirmed persisted. Guards the resync
  // below from dropping a just-added comment when a refetch/sync delivers stale
  // note content during note.tsx's save debounce window (issue #797).
  const pendingMarkIdsRef = useRef<Set<string>>(new Set())
  // A live Y.Doc's marks are bound: the doc observer is their one source (#4425).
  const docBindingRef = useRef<ReviewDocBinding | null>(null)

  useEffect(() => {
    const currentSerialized = serializeCriticMarkup(plainMarkdownRef.current, marksRef.current)
    // No-op resync: the incoming markdown matches what the current marks
    // serialize to. Keep the in-memory marks — re-parsing would drop fields the
    // markup cannot carry (mark createdAt, stable mark ids).
    if (markdown === currentSerialized) {
      pendingMarkIdsRef.current.clear()
      return
    }
    if (emittedMarkdownsRef.current.includes(markdown)) {
      return
    }

    // The note's text as another editor saved it (a canvas card, a project overview: no review,
    // so no marks), or a file older than the doc's marks. With the doc's marks bound, it brings
    // the text only: taking its marks wiped or revived the doc's on the next write (#4425).
    if (docBindingRef.current) {
      undoStackRef.current = []
      plainMarkdownRef.current = parsed.plainText
      /* oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-data-to-parent, react-you-might-not-need-an-effect/no-derived-state, react-you-might-not-need-an-effect/no-adjust-state-on-prop-change -- same external sync as below, text only */
      setPlainMarkdown(parsed.plainText)
      return
    }

    // Don't clobber locally-added comments that haven't persisted yet. If the
    // incoming markdown is missing any pending mark id, it predates our unsaved
    // change (a stale refetch/sync) — keep local state until the save round-trips.
    if (pendingMarkIdsRef.current.size > 0) {
      const hasUnpersisted = Array.from(pendingMarkIdsRef.current).some(
        (id) => !parsedMarkIds.has(id)
      )
      if (hasUnpersisted) return
      // All pending marks are present in the incoming markdown → confirmed persisted.
      pendingMarkIdsRef.current.clear()
    }

    undoStackRef.current = []
    plainMarkdownRef.current = parsed.plainText
    marksRef.current = parsed.marks
    /* oxlint-disable react-you-might-not-need-an-effect/no-pass-data-to-parent, react-you-might-not-need-an-effect/no-derived-state, react-you-might-not-need-an-effect/no-adjust-state-on-prop-change -- genuine external sync: resync local review state from incoming CRDT markdown only when it differs from what we last emitted (guarded above), while also resetting the undo stack and mirror refs; this cannot be computed during render */
    setPlainMarkdown(parsed.plainText)
    setMarks(parsed.marks)
    setHoveredMarkId(null)
    setMarkPositions({})
    /* oxlint-enable react-you-might-not-need-an-effect/no-pass-data-to-parent, react-you-might-not-need-an-effect/no-derived-state, react-you-might-not-need-an-effect/no-adjust-state-on-prop-change */
  }, [markdown, parsed.plainText, parsed.marks, parsedMarkIds])

  const persist = useCallback(
    (nextPlainMarkdown: string, nextMarks: CriticMarkupMark[]) => {
      const previousMarks = marksRef.current
      const serialized = serializeCriticMarkup(nextPlainMarkdown, nextMarks)
      plainMarkdownRef.current = nextPlainMarkdown
      marksRef.current = nextMarks
      setPlainMarkdown(nextPlainMarkdown)
      setMarks(nextMarks)
      rememberEmittedMarkdown(emittedMarkdownsRef.current, serialized)
      // Drop pending ids for marks that no longer exist locally (undo/delete of a
      // still-unsaved mark), so a wedged pending set can't suppress future resyncs.
      if (pendingMarkIdsRef.current.size > 0) {
        const nextIds = new Set(nextMarks.map((mark) => mark.id))
        for (const id of pendingMarkIdsRef.current) {
          if (!nextIds.has(id)) pendingMarkIdsRef.current.delete(id)
        }
      }
      // Written now, not at the next render: a remote change of the doc's marks
      // before it replaced these with the doc's, which lacked this change. Only
      // this change: the doc's other marks may have moved since this state read them.
      // The doc owns the body, so a save of this copy would land after the doc's
      // write-back and erase what was typed since (#6858, Electron #5568).
      const binding = docBindingRef.current
      if (binding) {
        binding.writeMarks(markChanges(previousMarks, nextMarks))
        return
      }
      onMarkdownChange(serialized)
    },
    [onMarkdownChange]
  )

  const handlePlainMarkdownChange = useCallback((nextPlainMarkdown: string): string => {
    const nextMarks = rebaseMarks(plainMarkdownRef.current, nextPlainMarkdown, marksRef.current)
    const serialized = serializeCriticMarkup(nextPlainMarkdown, nextMarks)
    plainMarkdownRef.current = nextPlainMarkdown
    marksRef.current = nextMarks
    setPlainMarkdown(nextPlainMarkdown)
    setMarks(nextMarks)
    rememberEmittedMarkdown(emittedMarkdownsRef.current, serialized)
    return serialized
  }, [])

  const followLivePlainMarkdown = useCallback(
    (nextPlainMarkdown: string, local: boolean) => {
      if (local) {
        handlePlainMarkdownChange(nextPlainMarkdown)
        return
      }
      plainMarkdownRef.current = nextPlainMarkdown
      setPlainMarkdown(nextPlainMarkdown)
    },
    [handlePlainMarkdownChange]
  )

  const persistCurrentMarkdown = useCallback(() => {
    const serialized = serializeCriticMarkup(plainMarkdownRef.current, marksRef.current)
    rememberEmittedMarkdown(emittedMarkdownsRef.current, serialized)
    onMarkdownChange(serialized)
  }, [onMarkdownChange])

  const handleEditorReady = useCallback((editor: unknown) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
    editorRef.current = editor as BlockNoteHost | null
  }, [])

  const openCommentComposer = useCallback((selection: ReviewSelection) => {
    if (selection.isEmpty || !selection.text.trim()) return
    const nextDraft: CommentDraft = {
      text: selection.text.trim(),
      ...(selection.top !== undefined ? { top: selection.top } : {}),
      ...(selection.from !== undefined ? { from: selection.from } : {}),
      ...(selection.to !== undefined ? { to: selection.to } : {})
    }
    activeDraftRef.current = nextDraft
    setActiveDraft(nextDraft)
  }, [])

  const getActiveDraftSelectionRect = useCallback((): DraftSelectionRect | null => {
    const draft = activeDraftRef.current
    const tiptap = editorRef.current?._tiptapEditor
    if (draft?.from === undefined || draft.to === undefined || !tiptap) return null
    try {
      const start = tiptap.view.coordsAtPos(draft.from)
      const end = tiptap.view.coordsAtPos(draft.to, -1)
      return {
        top: Math.min(start.top, end.top),
        bottom: Math.max(start.bottom, end.bottom),
        left: Math.min(start.left, end.left),
        right: Math.max(start.right, end.right)
      }
    } catch {
      return null
    }
  }, [])

  const getActiveDraftDomRange = useCallback((): Range | null => {
    const draft = activeDraftRef.current
    const tiptap = editorRef.current?._tiptapEditor
    if (draft?.from === undefined || draft.to === undefined || !tiptap) return null
    try {
      const start = tiptap.view.domAtPos(draft.from)
      const end = tiptap.view.domAtPos(draft.to)
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      return range
    } catch {
      return null
    }
  }, [])

  const cancelCommentDraft = useCallback(() => {
    activeDraftRef.current = null
    setActiveDraft(null)
  }, [])

  const addComment = useCallback(
    (draft: CommentDraft, input: SubmitCommentInput, trimmedBody: string) => {
      const plain = plainMarkdownRef.current
      const range =
        selectedSourceRange(plain, draft, editorRef.current?._tiptapEditor?.state?.doc) ??
        textRange(plain, draft.text, marksRef.current)
      if (!range) return

      const id = createCriticMarkId('comment')
      const createdAt = Date.now()
      const formatRanges =
        normalizeCriticMarkupCommentFormatRanges(input.formatRanges, trimmedBody.length) ?? []
      const nextMarks = [
        ...marksRef.current,
        {
          id,
          kind: 'comment' as const,
          // The markdown the selection covers, `**` and all: the text the
          // file holds, so the write-back finds it where the offsets say.
          visibleText: plain.slice(range.start, range.end),
          body: trimmedBody,
          metadata: `id=${id};type=comment;createdAt=${createdAt}`,
          createdAt,
          ...(input.mentions.length > 0 ? { mentions: input.mentions } : {}),
          ...(input.attachments.length > 0 ? { attachments: input.attachments } : {}),
          ...(formatRanges.length > 0 ? { formatRanges } : {}),
          start: range.start,
          end: range.end
        }
      ]
      pushReviewUndoEntry(
        undoStackRef.current,
        snapshotReviewState(plainMarkdownRef.current, marksRef.current),
        plainMarkdownRef.current,
        nextMarks
      )
      activeDraftRef.current = null
      setActiveDraft(null)
      pendingMarkIdsRef.current.add(id)
      persist(plainMarkdownRef.current, nextMarks)
    },
    [persist]
  )

  const submitComment = useCallback(
    (input: SubmitCommentInput) => {
      const draft = activeDraftRef.current
      const trimmedBody = input.body.trim()
      if (!draft || !trimmedBody) return

      const binding = docBindingRef.current
      if (!binding) {
        addComment(draft, input, trimmedBody)
        return
      }
      // The text here trails the editor by the live debounce, so words typed just before
      // would be missing: the comment then lands on the wrong words or is dropped. It goes
      // on the editor's body now, with the marks moved onto it as the debounce would.
      const stillOpen = (): boolean => {
        if (activeDraftRef.current !== draft) return false
        if (docBindingRef.current === binding) return true
        log.warn('The note was let go while its text was read; the comment stays a draft')
        return false
      }
      void binding.readBody().then(
        (body) => {
          if (!stillOpen()) return
          handlePlainMarkdownChange(body)
          addComment(draft, input, trimmedBody)
        },
        (error: unknown) => {
          log.error(
            'Could not read the note text; placing the comment in the last known text',
            error
          )
          if (stillOpen()) addComment(draft, input, trimmedBody)
        }
      )
    },
    [addComment, handlePlainMarkdownChange]
  )

  const updateComment = useCallback(
    (id: string, input: SubmitCommentInput) => {
      const trimmedBody = input.body.trim()
      if (!trimmedBody) return
      const existing = marksRef.current.find((mark) => mark.id === id && mark.kind === 'comment')
      if (!existing) return

      const formatRanges =
        normalizeCriticMarkupCommentFormatRanges(input.formatRanges, trimmedBody.length) ?? []
      const nextMarks = marksRef.current.map((mark) => {
        if (mark.id !== id) return mark
        const {
          mentions: _mentions,
          attachments: _attachments,
          formatRanges: _formatRanges,
          ...rest
        } = mark
        // Passed unconditionally: `buildCommentMetadata` only rewrites these keys
        // when it receives arrays, so omitting an emptied one strands the stale
        // `mentions=`/`attachments=`/`format=` in the file.
        return {
          ...rest,
          body: trimmedBody,
          mentions: input.mentions,
          attachments: input.attachments,
          formatRanges
        }
      })
      pushReviewUndoEntry(
        undoStackRef.current,
        snapshotReviewState(plainMarkdownRef.current, marksRef.current),
        plainMarkdownRef.current,
        nextMarks
      )
      persist(plainMarkdownRef.current, nextMarks)
    },
    [persist]
  )

  const getMarkdownSourceOffsetForEditorOffset = useCallback((editorOffset: number) => {
    return editorOffsetToMarkdownSourceOffset(plainMarkdownRef.current, editorOffset)
  }, [])

  const getEditorOffsetForMarkdownSourceOffset = useCallback((sourceOffset: number) => {
    return markdownSourceOffsetToEditorOffset(plainMarkdownRef.current, sourceOffset)
  }, [])

  const resolveMark = useCallback(
    (id: string) => {
      if (!marksRef.current.some((item) => item.id === id)) return
      const before = snapshotReviewState(plainMarkdownRef.current, marksRef.current)
      const result = resolveCriticMark(plainMarkdownRef.current, marksRef.current, id)
      pushReviewUndoEntry(undoStackRef.current, before, result.plainText, result.marks)
      persist(result.plainText, result.marks)
    },
    [persist]
  )

  const deleteMark = useCallback(
    (id: string) => {
      if (!marksRef.current.some((item) => item.id === id)) return
      const before = snapshotReviewState(plainMarkdownRef.current, marksRef.current)
      const result = deleteCriticMark(plainMarkdownRef.current, marksRef.current, id)
      pushReviewUndoEntry(undoStackRef.current, before, result.plainText, result.marks)
      persist(result.plainText, result.marks)
    },
    [persist]
  )

  const undoLastReviewAction = useCallback((): boolean => {
    const entry = undoStackRef.current.at(-1)
    if (!entry) return false

    const currentSerialized = serializeCriticMarkup(plainMarkdownRef.current, marksRef.current)
    if (currentSerialized !== entry.afterSerialized) return false

    undoStackRef.current.pop()
    replaceEditorPlainMarkdown(
      editorRef.current,
      plainMarkdownRef.current,
      entry.before.plainMarkdown
    )
    activeDraftRef.current = null
    setActiveDraft(null)
    setHoveredMarkId(null)
    setMarkPositions({})
    persist(entry.before.plainMarkdown, entry.before.marks)
    return true
  }, [persist])

  const invalidateReviewUndo = useCallback(() => {
    undoStackRef.current.length = 0
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!isUndoKeyboardShortcut(event)) return
      if (isNativeTextInput(event.target)) return
      if (!undoLastReviewAction()) return

      event.preventDefault()
      event.stopPropagation()
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [undoLastReviewAction])

  const updateMarkPositions = useCallback((positions: Record<string, number>) => {
    setMarkPositions((previous) => {
      const previousKeys = Object.keys(previous)
      const nextKeys = Object.keys(positions)
      if (
        previousKeys.length === nextKeys.length &&
        nextKeys.every((key) => previous[key] === positions[key])
      ) {
        return previous
      }
      return positions
    })
  }, [])

  const setMarksDocBound = useCallback((binding: ReviewDocBinding | null) => {
    docBindingRef.current = binding
  }, [])

  // The doc's offsets are not the window's: the window moves its marks with its own typing and
  // never writes them back (#4425). A mark whose words are unchanged keeps the window's offsets
  // while they still cover its quote, or while the device's do not either (text typed elsewhere
  // moves only the window's: with the quote twice, the device's may cover the other copy).
  const replaceMarksFromYjs = useCallback((docMarks: CriticMarkupMark[]) => {
    const held = new Map(marksRef.current.map((mark) => [mark.id, mark]))
    const fits = (mark: CriticMarkupMark): boolean =>
      plainMarkdownRef.current.slice(mark.start, mark.end) === mark.visibleText
    const nextMarks = docMarks.map((mark) => {
      const local = held.get(mark.id)
      return local && local.visibleText === mark.visibleText && (fits(local) || !fits(mark))
        ? { ...mark, start: local.start, end: local.end }
        : mark
    })
    if (areCriticMarkupMarksEqual(marksRef.current, nextMarks)) return
    marksRef.current = nextMarks
    setMarks(nextMarks)
    setHoveredMarkId(null)
    setMarkPositions({})
  }, [])

  return {
    editorInitialContent: parsed.plainText,
    plainMarkdown,
    marks,
    activeDraft,
    hoveredMarkId,
    markPositions,
    handlePlainMarkdownChange,
    followLivePlainMarkdown,
    persistCurrentMarkdown,
    handleEditorReady,
    openCommentComposer,
    cancelCommentDraft,
    getActiveDraftSelectionRect,
    getActiveDraftDomRange,
    submitComment,
    updateComment,
    getMarkdownSourceOffsetForEditorOffset,
    getEditorOffsetForMarkdownSourceOffset,
    resolveMark,
    deleteMark,
    undoLastReviewAction,
    invalidateReviewUndo,
    setHoveredMarkId,
    setMarkPositions: updateMarkPositions,
    replaceMarksFromYjs,
    setMarksDocBound
  }
}

/** What turns `before` into `after`, by mark id. */
function markChanges(
  before: CriticMarkupMark[],
  after: CriticMarkupMark[]
): { upsert: CriticMarkupMark[]; remove: string[] } {
  const beforeById = new Map(before.map((mark) => [mark.id, mark]))
  const afterIds = new Set(after.map((mark) => mark.id))
  return {
    upsert: after.filter(
      (mark) => JSON.stringify(mark) !== JSON.stringify(beforeById.get(mark.id))
    ),
    remove: before.filter((mark) => !afterIds.has(mark.id)).map((mark) => mark.id)
  }
}

/**
 * The markdown the editor selection covers, as offsets into `plain`: from the
 * first selected character to just after the last, so markers the selection
 * ends beside stay out (`**bold**` selected as `bold` is `bold`). Null when the
 * selection does not map.
 */
function selectedSourceRange(
  plain: string,
  draft: CommentDraft,
  doc: EditorState['doc'] | undefined
): { start: number; end: number } | null {
  if (draft.from === undefined || draft.to === undefined || !doc) return null
  const from = proseMirrorDocPosToEditorOffset(doc, draft.from)
  const to = proseMirrorDocPosToEditorOffset(doc, draft.to)
  if (from === null || to === null || to <= from) return null
  const first = editorOffsetToMarkdownSourceOffset(plain, from)
  const last = editorOffsetToMarkdownSourceOffset(plain, to - 1)
  if (first === null || last === null) return null
  // The draft's text is the selection trimmed, and so is the range.
  let start = first
  let end = last + 1
  while (start < end && /\s/.test(plain[start])) start++
  while (end > start && /\s/.test(plain[end - 1])) end--
  return end > start ? { start, end } : null
}

/** `text` where it first stands in `plain` and no mark already covers it exactly. */
function textRange(
  plain: string,
  text: string,
  existingMarks: CriticMarkupMark[]
): { start: number; end: number } | null {
  const start = findTextStart(plain, text, existingMarks)
  return start === -1 ? null : { start, end: start + text.length }
}

function snapshotReviewState(plainMarkdown: string, marks: CriticMarkupMark[]): ReviewUndoSnapshot {
  return {
    plainMarkdown,
    marks: marks.map((mark) => ({ ...mark }))
  }
}

function pushReviewUndoEntry(
  stack: ReviewUndoEntry[],
  before: ReviewUndoSnapshot,
  afterPlainMarkdown: string,
  afterMarks: CriticMarkupMark[]
): void {
  stack.push({
    before,
    afterSerialized: serializeCriticMarkup(afterPlainMarkdown, afterMarks)
  })
  if (stack.length > 50) stack.splice(0, stack.length - 50)
}

function isUndoKeyboardShortcut(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== 'z') return false
  if (event.altKey || event.shiftKey) return false
  return event.metaKey || event.ctrlKey
}

function isNativeTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('input, textarea, select'))
}

function areCriticMarkupMarksEqual(first: CriticMarkupMark[], second: CriticMarkupMark[]): boolean {
  return JSON.stringify(first) === JSON.stringify(second)
}

function findSingleTextEdit(
  previousText: string,
  nextText: string
): { start: number; deletedText: string; insertedText: string } | null {
  if (previousText === nextText) return null

  let start = 0
  while (
    start < previousText.length &&
    start < nextText.length &&
    previousText[start] === nextText[start]
  ) {
    start++
  }

  let previousEnd = previousText.length
  let nextEnd = nextText.length
  while (
    previousEnd > start &&
    nextEnd > start &&
    previousText[previousEnd - 1] === nextText[nextEnd - 1]
  ) {
    previousEnd--
    nextEnd--
  }

  return {
    start,
    deletedText: previousText.slice(start, previousEnd),
    insertedText: nextText.slice(start, nextEnd)
  }
}

function findTextStart(
  plainMarkdown: string,
  text: string,
  existingMarks: CriticMarkupMark[]
): number {
  let searchFrom = 0
  while (searchFrom < plainMarkdown.length) {
    const index = plainMarkdown.indexOf(text, searchFrom)
    if (index === -1) return -1
    const occupied = existingMarks.some(
      (mark) => mark.start === index && mark.end === index + text.length
    )
    if (!occupied) return index
    searchFrom = index + text.length
  }
  return -1
}

function createCriticMarkId(kind: CriticMarkupKind): string {
  return `critic-${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function rememberEmittedMarkdown(emittedMarkdowns: string[], markdown: string): void {
  if (emittedMarkdowns.includes(markdown)) return
  emittedMarkdowns.push(markdown)
  if (emittedMarkdowns.length > 12) emittedMarkdowns.splice(0, emittedMarkdowns.length - 12)
}

function replaceEditorPlainMarkdown(
  editor: BlockNoteHost | null,
  currentPlainMarkdown: string,
  nextPlainMarkdown: string
): void {
  const edit = findSingleTextEdit(currentPlainMarkdown, nextPlainMarkdown)
  if (!edit) return

  const tiptap = editor?._tiptapEditor
  if (!tiptap) return

  const fromOffset = markdownSourceOffsetToEditorOffset(currentPlainMarkdown, edit.start)
  const toOffset = markdownSourceOffsetToEditorOffset(
    currentPlainMarkdown,
    edit.start + edit.deletedText.length
  )
  if (fromOffset === null || toOffset === null) return
  if (proseMirrorVisibleText(tiptap.state.doc).slice(fromOffset, toOffset) !== edit.deletedText) {
    return
  }

  const from = editorOffsetToProseMirrorDocPos(tiptap.state.doc, fromOffset)
  const to = editorOffsetToProseMirrorDocPos(tiptap.state.doc, toOffset)
  if (from === null || to === null) return

  dispatchTextReplacement(tiptap, { from, to }, edit.insertedText)
}

function dispatchTextReplacement(
  tiptap: TiptapEditor,
  range: { from: number; to: number },
  replacement: string
): void {
  if (!replacement && range.from === range.to) return

  const tr = replacement
    ? tiptap.state.tr.insertText(replacement, range.from, range.to)
    : tiptap.state.tr.delete(range.from, range.to)
  tr.setMeta('addToHistory', false)
  tiptap.view.dispatch(tr)
}
