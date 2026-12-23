import type * as Y from 'yjs'
import { isRecord } from '../is-record'
import type { CriticMarkupMark } from './parser'
import {
  type AnchorNewSuggestion,
  hasSuggestionPair,
  resolveSuggestionAnchors,
  suggestionAnchors
} from './anchors'

export const CRITIC_MARKUP_MARKS_ARRAY = 'criticMarkupMarks'
export const CRITIC_UNDO_ANCHORS = 'criticMarkupUndoAnchors'

// Derive the generation from the live slot, never by resolving a deleted
// position (which can land on a neighbor) or by reusing a Markdown mark ID.
function generation(y: typeof Y, doc: Y.Doc, index: number): string | null {
  const array = doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
  const item = y.createRelativePositionFromTypeIndex(array, index, 0).item
  return item ? `${item.client}:${item.clock}` : null
}

export function effectiveSuggestionAnchors(
  y: typeof Y,
  doc: Y.Doc,
  index: number,
  mark: { anchorStart?: unknown; anchorEnd?: unknown }
): { anchorStart?: unknown; anchorEnd?: unknown } {
  if (!doc.share.has(CRITIC_UNDO_ANCHORS)) return mark
  const key = generation(y, doc, index)
  if (!key || !hasSuggestionPair(mark)) return mark
  const remaps = doc.getMap<unknown>(CRITIC_UNDO_ANCHORS)
  if (!remaps.has(key)) return mark
  const pair = remaps.get(key)
  return isRecord(pair) ? { anchorStart: pair.anchorStart, anchorEnd: pair.anchorEnd } : {}
}

function coversText(range: { text: Y.XmlText; start: number; end: number }, expected: unknown) {
  const delta: { insert: unknown }[] = range.text.toDelta()
  return (
    delta.every((op) => typeof op.insert === 'string') &&
    delta
      .map((op) => op.insert)
      .join('')
      .slice(range.start, range.end) === expected
  )
}

// Explicit Markdown reconciliation is the other producer of the undo map.
// Capture before the block swap, then publish only for that same surviving
// generation if this transaction actually deleted its original text owner.
export function captureSuggestionRebind(
  y: typeof Y,
  fragment: Y.XmlFragment,
  incoming: CriticMarkupMark[],
  target: AnchorNewSuggestion
) {
  const doc = fragment.doc
  if (!doc) throw new Error('Cannot reconcile a detached fragment')
  const array = doc.getArray<unknown>(CRITIC_MARKUP_MARKS_ARRAY)
  const requested = new Map(
    incoming.filter((mark) => mark.kind !== 'comment').map((mark) => [mark.id, mark])
  )
  const pending = new Map<string, { mark: CriticMarkupMark; owner: Y.ID }>()
  if (requested.size)
    array.toArray().forEach((raw, index) => {
      if (
        !isRecord(raw) ||
        typeof raw.id !== 'string' ||
        !('anchorStart' in raw && 'anchorEnd' in raw)
      )
        return
      const mark = requested.get(raw.id)
      if (
        !mark ||
        raw.kind !== mark.kind ||
        raw.visibleText !== mark.visibleText ||
        raw.originalText !== mark.originalText
      )
        return
      const range = resolveSuggestionAnchors(y, doc, effectiveSuggestionAnchors(y, doc, index, raw))
      if (!range || !coversText(range, mark.visibleText)) return
      const owner = y.createRelativePositionFromTypeIndex(range.text, 0).type
      const key = generation(y, doc, index)
      if (owner && key && y.isParentOf(fragment, y.getItem(doc.store, owner)))
        pending.set(key, { mark, owner })
    })
  // Yjs transactions cannot roll back. Prove each destination on the
  // detached replacement before deleting any live owner.
  for (const { mark } of pending.values()) {
    if (!target(mark)) return null
  }
  return (tx: Y.Transaction, anchor: AnchorNewSuggestion): void => {
    if (!pending.size) return
    array.toArray().forEach((_, index) => {
      const key = generation(y, doc, index)
      if (!key) return
      const prior = pending.get(key)
      if (!prior || !y.isDeleted(tx.deleteSet, prior.owner)) return
      const pair = anchor(prior.mark)
      if (pair) doc.getMap(CRITIC_UNDO_ANCHORS).set(key, pair)
    })
  }
}

// Redone pointers exist only on the undoing replica. Persist the proven
// restored endpoints without replacing the item another replica can resolve.
export function bindSuggestionUndo(y: typeof Y, fragment: Y.XmlFragment): () => void {
  const doc = fragment.doc
  if (!doc) throw new Error('Cannot bind undo to a detached fragment')
  const onTransaction = (tx: Y.Transaction): void => {
    if (
      !tx.local ||
      !(tx.origin instanceof y.UndoManager) ||
      !tx.origin.undoing ||
      !doc.share.has(CRITIC_MARKUP_MARKS_ARRAY)
    )
      return
    const array = doc.getArray<unknown>(CRITIC_MARKUP_MARKS_ARRAY)
    const created = (item: Y.ID): boolean =>
      item.client === doc.clientID &&
      item.clock >= (tx.beforeState.get(item.client) ?? 0) &&
      item.clock < (tx.afterState.get(item.client) ?? 0)
    array.toArray().forEach((mark, index) => {
      if (
        !isRecord(mark) ||
        !('anchorStart' in mark && 'anchorEnd' in mark) ||
        (mark.kind !== 'substitution' && mark.kind !== 'addition' && mark.kind !== 'deletion')
      )
        return
      const current = effectiveSuggestionAnchors(y, doc, index, mark)
      const restored = resolveSuggestionAnchors(y, doc, current, true)
      if (!restored) return
      let parent = restored.text.parent
      while (parent && parent !== fragment) parent = parent.parent
      if (!parent) return
      const { text, start, end } = restored
      const direct = resolveSuggestionAnchors(y, doc, current)
      if (direct?.text === text && direct.start === start && direct.end === end) return
      if (!coversText(restored, mark.visibleText)) return
      const pair = suggestionAnchors(y, text, start, end)
      if (!pair || !(created(pair.anchorStart.item) || created(pair.anchorEnd.item))) return
      const key = generation(y, doc, index)
      if (key && array.get(index) === mark) doc.getMap(CRITIC_UNDO_ANCHORS).set(key, pair)
    })
  }
  doc.on('afterTransaction', onTransaction)
  return () => doc.off('afterTransaction', onTransaction)
}
