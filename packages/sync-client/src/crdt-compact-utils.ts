import * as Y from 'yjs'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  CRITIC_UNDO_ANCHORS,
  effectiveSuggestionAnchors,
  legacyDeletionGaps,
  readCriticMarkupMarksFromYDoc,
  suggestionLayout,
  resolveSuggestionAnchors,
  suggestionAnchors
} from '@memry/shared'
import { createLogger } from './logging'

const log = createLogger('CrdtCompaction')

export function compactYDoc(
  doc: Y.Doc,
  fragmentName: string
): { compacted: Uint8Array; savedBytes: number } | null {
  const originalSize = Y.encodeStateAsUpdate(doc).byteLength

  // A root that arrived in an update but was never requested by name is a bare
  // `AbstractType` placeholder until `getMap`/`getArray`/... types it, and any
  // future root is unknown to this copy loop by definition. Copying only what
  // we recognise would delete the rest on every device (the compaction output
  // replaces both the pushed snapshot and local persistence), so refuse
  // instead: a large doc is recoverable, a dropped root is not.
  const fresh = new Y.Doc({ gc: true })
  const copies = new Map<Y.XmlText, Y.XmlText>()
  let unknownRoot: string | null = null
  fresh.transact(() => {
    for (const [name, type] of doc.share) {
      if (type instanceof Y.XmlFragment) {
        copyXmlFragment(
          type,
          fresh.getXmlFragment(name),
          name === fragmentName ? copies : undefined
        )
      } else if (type instanceof Y.Map) {
        if (name !== CRITIC_UNDO_ANCHORS) copyYMap(type as Y.Map<unknown>, fresh.getMap(name))
      } else if (type instanceof Y.Array) {
        if (name !== CRITIC_MARKUP_MARKS_ARRAY)
          copyYArray(type as Y.Array<unknown>, fresh.getArray(name))
      } else if (type instanceof Y.Text) {
        const dst = fresh.getText(name)
        dst.applyDelta(type.toDelta())
      } else {
        unknownRoot ??= name
        log.warn('Unknown shared type during compaction, refusing to compact', {
          name,
          type: type.constructor.name
        })
      }
    }
  })

  if (unknownRoot !== null) {
    fresh.destroy()
    return null
  }

  const review = doc.share.get(CRITIC_MARKUP_MARKS_ARRAY)
  if (review instanceof Y.Array) {
    const live = readCriticMarkupMarksFromYDoc(doc)
    if (live.some((mark) => mark.kind !== 'comment' && !('anchorStart' in mark))) {
      const layout = suggestionLayout(Y, doc.getXmlFragment(fragmentName))
      if (!layout || legacyDeletionGaps(Y, layout, live).size) {
        log.warn('Cannot discard legacy suggestion deletion history, refusing to compact')
        fresh.destroy()
        return null
      }
    }
    const marks: unknown[] = []
    for (const [index, mark] of doc
      .getArray<unknown>(CRITIC_MARKUP_MARKS_ARRAY)
      .toArray()
      .entries()) {
      if (!mark || typeof mark !== 'object' || !('anchorStart' in mark || 'anchorEnd' in mark)) {
        marks.push(mark)
        continue
      }
      // Refuse future endpoint shapes rather than discarding their metadata.
      const effective = effectiveSuggestionAnchors(Y, doc, index, mark)
      const range =
        'anchorStart' in mark &&
        'anchorEnd' in mark &&
        [mark.anchorStart, mark.anchorEnd, effective.anchorStart, effective.anchorEnd].every(
          isKnownEndpoint
        )
          ? resolveSuggestionAnchors(Y, doc, effective)
          : null
      const text = range && copies.get(range.text)
      const pair = range && text && suggestionAnchors(Y, text, range.start, range.end)
      if (!pair) {
        log.warn('Cannot rebind suggestion anchors, refusing to compact')
        fresh.destroy()
        return null
      }
      marks.push({ ...mark, ...pair })
    }
    fresh.getArray(CRITIC_MARKUP_MARKS_ARRAY).push(marks)
  }

  const compacted = Y.encodeStateAsUpdate(fresh)
  fresh.destroy()

  const savedBytes = originalSize - compacted.byteLength
  if (savedBytes <= 0) {
    log.debug('Compaction would not reduce size', {
      originalSize,
      compactedSize: compacted.byteLength
    })
    return null
  }

  return { compacted, savedBytes }
}

function isKnownEndpoint(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.keys(value).length === 3 &&
    'assoc' in value &&
    'item' in value &&
    'type' in value &&
    [value.item, value.type].every(
      (id) => id && typeof id === 'object' && Object.keys(id).length === 2
    )
  )
}

export function copyXmlFragment(
  src: Y.XmlFragment,
  dst: Y.XmlFragment,
  copies?: Map<Y.XmlText, Y.XmlText>
): void {
  for (let i = 0; i < src.length; i++) {
    const child = src.get(i)
    if (child instanceof Y.XmlElement) {
      const el = new Y.XmlElement(child.nodeName)
      dst.insert(dst.length, [el])
      const attrs = child.getAttributes()
      for (const [key, value] of Object.entries(attrs)) {
        if (value !== undefined) el.setAttribute(key, value)
      }
      copyXmlFragment(child, el, copies)
    } else if (child instanceof Y.XmlText) {
      const delta = child.toDelta()
      const text = new Y.XmlText()
      dst.insert(dst.length, [text])
      copies?.set(child, text)
      if (delta.length > 0) {
        text.applyDelta(delta)
      }
    }
  }
}

export function copyYMap(src: Y.Map<unknown>, dst: Y.Map<unknown>): void {
  const json = src.toJSON()
  for (const [key, value] of Object.entries(json)) {
    dst.set(key, value)
  }
}

export function copyYArray(src: Y.Array<unknown>, dst: Y.Array<unknown>): void {
  const json = src.toJSON()
  dst.insert(0, json)
}
