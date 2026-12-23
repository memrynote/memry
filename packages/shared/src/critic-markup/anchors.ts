import type * as Y from 'yjs'
import type { CriticMarkupMark } from './parser'
import { isRecord } from '../is-record'
import { normalizeWritingAnchor, type WritingAnchorId } from '../writing-tools/yjs'

interface Endpoint {
  type: WritingAnchorId
  item: WritingAnchorId
  assoc: number
}

export interface SuggestionAnchors {
  anchorStart: Endpoint
  anchorEnd: Endpoint
}

export type StoredCriticMark = CriticMarkupMark & {
  anchorStart?: unknown
  anchorEnd?: unknown
}

export type AnchorNewSuggestion = (mark: CriticMarkupMark) => SuggestionAnchors | null

function endpoint(value: unknown, assoc: number): Endpoint | null {
  if (!isRecord(value)) return null
  const anchor = normalizeWritingAnchor(value)
  if (!anchor?.type || !anchor.item || anchor.assoc !== assoc || anchor.tname !== undefined)
    return null
  for (const { client, clock } of [anchor.type, anchor.item]) {
    if (!Number.isSafeInteger(client) || client < 0 || !Number.isSafeInteger(clock) || clock < 0)
      return null
  }
  return { type: anchor.type, item: anchor.item, assoc }
}

export function hasSuggestionPair(mark: { anchorStart?: unknown; anchorEnd?: unknown }): boolean {
  return !!endpoint(mark.anchorStart, 0) && !!endpoint(mark.anchorEnd, -1)
}

// Bind only to a run whose UTF-16 offsets are proven by the full Markdown
// rendering. Never search for the marked word among duplicate occurrences.
const delimiters = new Map([
  ['bold', '**'],
  ['italic', '*'],
  ['strike', '~~'],
  ['code', '`']
])

export function suggestionLayout(
  y: typeof Y,
  fragment: Y.XmlFragment,
  mode: 'markdown' | 'editor' = 'markdown'
) {
  const runs: {
    text: Y.XmlText
    from: number
    to: number
    offset: number
    insert: string
    attributes?: Record<string, unknown>
  }[] = []
  let markdown = ''
  for (const node of fragment.createTreeWalker(() => true)) {
    if (!(node instanceof y.XmlText)) continue
    if (runs.length) markdown += mode === 'editor' ? '\n' : '\n\n'
    let from = 0
    const delta: { insert: unknown; attributes?: Record<string, unknown> }[] = node.toDelta()
    for (const { insert, attributes } of delta) {
      if (typeof insert !== 'string') return null
      const style = attributes ? Object.keys(attributes).join(',') : ''
      const token = mode === 'editor' ? '' : (delimiters.get(style) ?? '')
      markdown += token
      const to = from + insert.length
      runs.push({ text: node, from, to, offset: markdown.length - from, insert, attributes })
      markdown += insert + token
      from = to
    }
  }
  return {
    runs,
    matches: (body: string) =>
      body === markdown || (mode === 'markdown' && body === markdown + '\n')
  }
}

// Compaction removes tombstones. Preserve them when they are the only
// evidence that an unanchored offset may point at the next copy.
export function legacyDeletionGaps(
  y: typeof Y,
  layout: NonNullable<ReturnType<typeof suggestionLayout>>,
  marks: StoredCriticMark[]
): Set<string> {
  const gaps = new Set<string>()
  for (const mark of marks) {
    if (mark.kind === 'comment' || 'anchorStart' in mark) continue
    const run = layout.runs.find(
      ({ from, to, offset }) => mark.start >= offset + from && mark.end <= offset + to
    )
    if (!run) continue
    let index = run.offset
    for (const item of y.getTypeChildren(run.text)) {
      if (item.deleted && (index === mark.start || index === mark.end)) gaps.add(mark.id)
      if (!item.deleted && item.countable) index += item.length
      if (index > mark.end) break
    }
  }
  return gaps
}

export function anchorNewSuggestions(
  y: typeof Y,
  fragment: Y.XmlFragment,
  plain: string,
  renderedOffsets?: readonly number[]
): AnchorNewSuggestion {
  let layout: ReturnType<typeof suggestionLayout> | undefined
  return (mark) => {
    if (plain.slice(mark.start, mark.end) !== mark.visibleText) return null
    if (layout === undefined) layout = suggestionLayout(y, fragment)
    if (!layout || (!renderedOffsets && !layout.matches(plain))) return null
    for (const [index, run] of layout.runs.entries()) {
      const { text, from, to } = run
      const offset = renderedOffsets ? renderedOffsets[index] : run.offset
      if (mark.start >= offset + from && mark.end <= offset + to) {
        return suggestionAnchors(y, text, mark.start - offset, mark.end - offset)
      }
    }
    return null
  }
}

export function suggestionAnchors(
  y: typeof Y,
  text: Y.XmlText,
  start: number,
  end: number
): SuggestionAnchors | null {
  if (
    !text.doc ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end <= start ||
    end > text.length
  )
    return null
  const first = y.createRelativePositionFromTypeIndex(text, start, 0)
  const last = y.createRelativePositionFromTypeIndex(text, end, -1)
  const anchorStart = endpoint(y.relativePositionToJSON(first), 0)
  const anchorEnd = endpoint(y.relativePositionToJSON(last), -1)
  return anchorStart && anchorEnd ? { anchorStart, anchorEnd } : null
}

// A deleted item can resolve to the same gap as its neighbor. A collapsed
// pair is not a request to search for the suggestion's text elsewhere.
export function resolveSuggestionAnchors(
  y: typeof Y,
  doc: Y.Doc,
  mark: { anchorStart?: unknown; anchorEnd?: unknown },
  followLocalUndo = false
): { text: Y.XmlText; start: number; end: number } | null {
  const first = endpoint(mark.anchorStart, 0)
  const last = endpoint(mark.anchorEnd, -1)
  if (!first || !last) return null
  const start = y.createAbsolutePositionFromRelativePosition(
    y.createRelativePositionFromJSON(first),
    doc,
    followLocalUndo
  )
  const end = y.createAbsolutePositionFromRelativePosition(
    y.createRelativePositionFromJSON(last),
    doc,
    followLocalUndo
  )
  if (
    !start ||
    !end ||
    !(start.type instanceof y.XmlText) ||
    start.type !== end.type ||
    start.index >= end.index
  )
    return null
  const live = suggestionAnchors(y, start.type, start.index, end.index)
  if (!live || !y.compareIDs(first.type, last.type)) return null
  // A deleted item resolves to a gap, which may now surround unrelated text.
  // Only local undo can substitute a redone item for an original endpoint.
  for (const [original, current] of [
    [first.type, live.anchorStart.type],
    [first.item, live.anchorStart.item],
    [last.item, live.anchorEnd.item]
  ] as const) {
    if (y.compareIDs(original, current)) continue
    if (!followLocalUndo || original.clock >= y.getState(doc.store, original.client)) return null
    let id = original
    while (!y.compareIDs(id, current)) {
      const item = y.getItem(doc.store, id)
      if (!item.redone) return null
      id = y.createID(item.redone.client, item.redone.clock + id.clock - item.id.clock)
    }
  }
  return { text: start.type, start: start.index, end: end.index }
}
