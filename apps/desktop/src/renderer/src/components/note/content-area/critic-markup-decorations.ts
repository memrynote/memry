import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import * as Y from 'yjs'
import { ySyncPluginKey } from 'y-prosemirror'
import { editorSuggestionRanges, type CriticMarkupMark } from '@memry/shared'
import {
  editorOffsetToProseMirrorDocPos,
  markdownSliceEditorText,
  markdownSourceRangeEditorText,
  proseMirrorVisibleText
} from './critic-markup-offset-map'
import { getTransactionChangedRange, isFullDocRange } from './pm-changed-range'

interface CriticMarkupDecorationState {
  decorations: DecorationSet
  lastMarks: readonly CriticMarkupMark[]
  lastPlain: string
  hasMarks: boolean
}

export const CRITIC_MARKUP_PLUGIN_KEY = new PluginKey<CriticMarkupDecorationState>(
  'criticMarkupDecorations'
)

const EMPTY_MARKS: readonly CriticMarkupMark[] = []

function buildCriticMarkupDecorations(
  doc: ProseMirrorNode,
  marks: readonly CriticMarkupMark[],
  plain: string,
  getEditorOffsetForMarkdownSourceOffset: (sourceOffset: number) => number | null,
  fragment?: Y.XmlFragment | null
): DecorationSet {
  if (marks.length === 0) return DecorationSet.empty
  const decorations: Decoration[] = []
  const fullText = proseMirrorVisibleText(doc)
  const ranges =
    fragment && marks.some((mark) => mark.kind !== 'comment')
      ? editorSuggestionRanges(Y, fragment, fullText)
      : null

  for (const mark of marks) {
    if (!mark.visibleText) continue
    const anchored = ranges?.get(mark.id)
    const range =
      anchored !== undefined
        ? anchored
        : 'anchorStart' in mark || 'anchorEnd' in mark
          ? null
          : legacyRange(mark, plain, fullText, getEditorOffsetForMarkdownSourceOffset)
    if (!range) continue
    const { offset, endOffset } = range
    const from = editorOffsetToProseMirrorDocPos(doc, offset)
    const to = editorOffsetToProseMirrorDocPos(doc, endOffset)
    if (from === null || to === null || to <= from) continue

    decorations.push(
      Decoration.inline(from, to, {
        class: `critic-mark-inline critic-mark-inline-${mark.kind}`,
        'data-critic-mark-id': mark.id,
        'data-critic-mark-kind': mark.kind
      })
    )
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

/**
 * `getPlainMarkdown` is the editor's text as markdown, the text a mark's
 * offsets count in. A mark holds the markdown it covers (`start **bold`), or,
 * when an older build made it, the words the editor showed (`start bold`).
 * Either way the decoration goes on words the editor shows now: a copy of the
 * markdown a moment behind the editor (it follows typing at a debounce) never
 * paints the wrong ones.
 */
export function createCriticMarkupDecorationPlugin(
  getMarks: () => CriticMarkupMark[],
  getPlainMarkdown: () => string,
  getEditorOffsetForMarkdownSourceOffset: (sourceOffset: number) => number | null,
  fragment?: Y.XmlFragment | null
): Plugin<CriticMarkupDecorationState> {
  const buildState = (doc: ProseMirrorNode): CriticMarkupDecorationState => {
    const marks = getMarks()
    if (marks.length === 0) {
      return {
        decorations: DecorationSet.empty,
        lastMarks: EMPTY_MARKS,
        lastPlain: '',
        hasMarks: false
      }
    }
    const plain = getPlainMarkdown()
    return {
      decorations: buildCriticMarkupDecorations(
        doc,
        marks,
        plain,
        getEditorOffsetForMarkdownSourceOffset,
        fragment
      ),
      lastMarks: marks,
      lastPlain: plain,
      hasMarks: true
    }
  }

  return new Plugin<CriticMarkupDecorationState>({
    key: CRITIC_MARKUP_PLUGIN_KEY,
    state: {
      init: (_config, state) => buildState(state.doc),
      apply(tr, prev, oldState, newState) {
        const marks = getMarks()
        if (marks.length === 0) {
          return prev.hasMarks
            ? {
                decorations: DecorationSet.empty,
                lastMarks: EMPTY_MARKS,
                lastPlain: '',
                hasMarks: false
              }
            : prev
        }

        const plain = getPlainMarkdown()
        const explicitRefresh = Boolean(tr.getMeta('criticMarkupDecorations'))
        const inputsChanged =
          explicitRefresh || !prev.hasMarks || marks !== prev.lastMarks || plain !== prev.lastPlain

        if (inputsChanged) return buildState(newState.doc)
        if (!tr.docChanged) return prev

        const isSyncOrigin = Boolean(
          tr.getMeta(ySyncPluginKey)?.isChangeOrigin ||
          ySyncPluginKey.getState(newState)?.isChangeOrigin
        )
        const changed = getTransactionChangedRange(tr, oldState.doc)
        if (isSyncOrigin || !changed || isFullDocRange(changed, newState.doc)) {
          return buildState(newState.doc)
        }

        // Rebuild if the edit overlapped an existing mark or some marks are
        // currently unplaced (e.g. text deleted then undone/retyped within the
        // 150 ms debounce, where `rebaseMarks` sees no net markdown diff).
        const touchedExistingMark = prev.decorations.find(changed.oldFrom, changed.oldTo).length > 0
        const hasUnplacedMarks = prev.decorations.find().length < marks.length
        if (touchedExistingMark || hasUnplacedMarks) {
          return buildState(newState.doc)
        }

        return {
          decorations: prev.decorations.map(tr.mapping, newState.doc),
          lastMarks: marks,
          lastPlain: plain,
          hasMarks: true
        }
      }
    },
    props: {
      decorations(state) {
        const pluginState = CRITIC_MARKUP_PLUGIN_KEY.getState(state)
        if (pluginState) return pluginState.decorations
        // Fallback for unit tests that invoke `props.decorations(state)` without registering the plugin.
        const marks = getMarks()
        if (marks.length === 0) return DecorationSet.empty
        return buildCriticMarkupDecorations(
          state.doc,
          marks,
          getPlainMarkdown(),
          getEditorOffsetForMarkdownSourceOffset,
          fragment
        )
      }
    }
  })
}

/**
 * Where the mark's markdown stands in `plain`: at its offsets, or else at the
 * copy nearest them, while the offsets wait for the write-back to move them
 * after an edit. Null when `plain` does not hold it.
 */
function sourceRangeStart(plain: string, mark: CriticMarkupMark): number | null {
  if (plain.slice(mark.start, mark.end) === mark.visibleText) return mark.start
  return nearestOccurrence(plain, mark.visibleText, mark.start)
}

function legacyRange(
  mark: CriticMarkupMark,
  plain: string,
  fullText: string,
  getEditorOffsetForMarkdownSourceOffset: (offset: number) => number | null
) {
  const sourceStart = sourceRangeStart(plain, mark)
  const sourceEnd = sourceStart === null ? mark.end : sourceStart + mark.visibleText.length
  const shown =
    (sourceStart === null ? null : markdownSourceRangeEditorText(plain, sourceStart, sourceEnd)) ??
    (fullText.includes(mark.visibleText)
      ? mark.visibleText
      : markdownSliceEditorText(mark.visibleText))
  if (!shown) return null
  let offset = getEditorOffsetForMarkdownSourceOffset(sourceStart ?? mark.start)
  let endOffset = getEditorOffsetForMarkdownSourceOffset(sourceEnd)
  const matchesMappedRange =
    offset !== null && endOffset !== null && fullText.slice(offset, endOffset) === shown

  if (!matchesMappedRange) {
    const fallback = nearestVisibleTextEditorRange(fullText, shown, offset ?? endOffset ?? 0)
    if (!fallback) return null
    offset = fallback.offset
    endOffset = fallback.endOffset
  }

  return offset === null || endOffset === null || offset < 0 ? null : { offset, endOffset }
}

function nearestVisibleTextEditorRange(
  fullText: string,
  visibleText: string,
  targetOffset: number
): { offset: number; endOffset: number } | null {
  const offset = nearestOccurrence(fullText, visibleText, targetOffset)
  return offset === null ? null : { offset, endOffset: offset + visibleText.length }
}

function nearestOccurrence(text: string, needle: string, target: number): number | null {
  let best: number | null = null
  let searchFrom = 0

  while (searchFrom <= text.length) {
    const offset = text.indexOf(needle, searchFrom)
    if (offset === -1) break
    searchFrom = offset + Math.max(needle.length, 1)
    if (best === null || Math.abs(offset - target) < Math.abs(best - target)) best = offset
  }

  return best
}
