import { expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  anchorNewSuggestions,
  bindSuggestionUndo,
  readCriticMarkupMarksFromYDoc,
  resolveSuggestionAnchors,
  writeCriticMarkupMarksToYDoc
} from './yjs'

const root = 'criticMarkupUndoAnchors'
const fragment = (doc: Y.Doc) => doc.getXmlFragment('prosemirror')
const marks = (doc: Y.Doc) => doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
function text(doc: Y.Doc): Y.XmlText {
  const run = fragment(doc).get(0)
  if (!(run instanceof Y.XmlText)) throw new Error('expected XmlText')
  return run
}
const suggestion = {
  id: 'same',
  kind: 'substitution',
  start: 3,
  end: 8,
  visibleText: 'Alpha',
  originalText: 'Old'
} as const

function seed() {
  const doc = new Y.Doc()
  const run = new Y.XmlText()
  fragment(doc).push([run])
  const plain = '𐐀 Alpha Alpha.'
  run.insert(0, plain)
  writeCriticMarkupMarksToYDoc(doc, [suggestion], anchorNewSuggestions(Y, fragment(doc), plain))
  return doc
}

function load(...updates: Uint8Array[]) {
  const doc = new Y.Doc()
  fragment(doc)
  for (const update of updates) Y.applyUpdate(doc, update)
  return doc
}

function restore(doc: Y.Doc) {
  const stop = bindSuggestionUndo(Y, fragment(doc))
  const history = new Y.UndoManager(fragment(doc))
  const run = text(doc)
  run.delete(3, 5)
  history.undo()
  stop()
  history.destroy()
}

function projected(doc: Y.Doc) {
  const [mark] = readCriticMarkupMarksFromYDoc(doc, Y)
  if (!mark) return null
  const pos = resolveSuggestionAnchors(Y, doc, mark)
  if (!pos) return null
  return [pos.start, pos.end, pos.text.toString().slice(pos.start, pos.end)]
}

it('converges on one restored range for concurrent undo of the same generation', () => {
  const source = seed()
  const base = Y.encodeStateAsUpdate(source)
  const vector = Y.encodeStateVector(source)
  const deltas = [load(base), load(base)].map((doc) => {
    restore(doc)
    expect(projected(load(Y.encodeStateAsUpdate(doc)))).toEqual([3, 8, 'Alpha'])
    return Y.encodeStateAsUpdate(doc, vector)
  })
  const a = load(Y.encodeStateAsUpdate(load(base, ...deltas)))
  const b = load(Y.encodeStateAsUpdate(load(base, ...deltas.toReversed())))
  expect(text(a).toString()).toBe('𐐀 AlphaAlpha Alpha.')
  expect(text(b).toString()).toBe(text(a).toString())
  expect([
    [3, 8, 'Alpha'],
    [8, 13, 'Alpha']
  ]).toContainEqual(projected(a))
  expect(projected(b)).toEqual(projected(a))
  expect(a.getMap(root).size).toBe(1)
  expect(marks(a).toArray()).toEqual(marks(source).toArray())
})

it('does not use a remap to repair malformed inline anchors', () => {
  const doc = seed()
  const [mark] = readCriticMarkupMarksFromYDoc(doc, Y)
  marks(doc).delete(0, 1)
  marks(doc).push([{ ...mark, anchorStart: {} }])
  const item = Y.createRelativePositionFromTypeIndex(marks(doc), 0).item!
  doc.getMap(root).set(`${item.client}:${item.clock}`, {
    anchorStart: mark.anchorStart,
    anchorEnd: mark.anchorEnd
  })
  expect(projected(load(Y.encodeStateAsUpdate(doc)))).toBeNull()
})

it('ignores a stale remap when a legacy full-array save reuses an id', () => {
  const doc = seed()
  restore(doc)
  const [old] = marks(doc).toArray()
  marks(doc).delete(0, 1)
  marks(doc).push([old])
  const reopened = load(Y.encodeStateAsUpdate(doc))
  expect(reopened.getMap(root).size).toBe(1)
  expect(projected(reopened)).toBeNull()
  marks(reopened).delete(0, 1)
  marks(reopened).push([suggestion])
  const legacy = load(Y.encodeStateAsUpdate(reopened))
  expect(readCriticMarkupMarksFromYDoc(legacy, Y)).toEqual([suggestion])
})

it('does not treat a deleted endpoint gap around retyped text as a live pair', () => {
  const doc = seed()
  const run = text(doc)
  run.insert(5, 'Alpha')
  run.delete(8, 3)
  run.delete(3, 2)
  expect(run.toString()).toBe('𐐀 Alpha Alpha.')
  expect(projected(load(Y.encodeStateAsUpdate(doc)))).toBeNull()
})

it('does not remap a retyped duplicate or an undo after resolution', () => {
  const doc = seed()
  const stop = bindSuggestionUndo(Y, fragment(doc))
  const run = text(doc)
  const history = new Y.UndoManager(fragment(doc))
  run.delete(3, 5)
  run.insert(3, 'Alpha')
  expect(doc.getMap(root).size).toBe(0)
  marks(doc).delete(0, 1)
  history.undo()
  expect(doc.getMap(root).size).toBe(0)
  expect(marks(load(Y.encodeStateAsUpdate(doc))).length).toBe(0)
  history.destroy()
  stop()
})
