import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  bindSuggestionUndo,
  resolveSuggestionAnchors,
  suggestionAnchors
} from '@memry/shared'
import { compactYDoc } from './crdt-compact-utils'

const FRAGMENT = 'prosemirror'

function bloat(doc: Y.Doc): void {
  const fragment = doc.getXmlFragment(FRAGMENT)
  for (let i = 0; i < 200; i++) {
    const el = new Y.XmlElement('paragraph')
    const text = new Y.XmlText()
    text.insert(0, `line ${i} `.repeat(20))
    el.insert(0, [text])
    fragment.insert(fragment.length, [el])
  }
  // Churn so the doc carries deleted history worth compacting away.
  fragment.delete(0, 150)
}

describe('compactYDoc', () => {
  it('compacts a doc whose roots are all typed', () => {
    const doc = new Y.Doc({ gc: false })
    bloat(doc)
    doc.getMap('meta').set('title', 'note')

    const result = compactYDoc(doc, FRAGMENT)
    expect(result).not.toBeNull()

    const restored = new Y.Doc()
    Y.applyUpdate(restored, result!.compacted)
    expect(restored.getMap('meta').get('title')).toBe('note')
    expect(restored.getXmlFragment(FRAGMENT).length).toBe(50)
  })

  it('rebinds an inline suggestion to the copied text without changing the live document', () => {
    const doc = new Y.Doc({ gc: false })
    const marks = doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
    bloat(doc)
    const text = new Y.XmlText()
    doc.getXmlFragment(FRAGMENT).push([text])
    text.insert(0, 'Alpha Alpha')
    const mark = {
      id: 's',
      kind: 'substitution',
      start: 6,
      end: 11,
      visibleText: 'Alpha',
      originalText: 'Old',
      future: 1,
      ...suggestionAnchors(Y, text, 6, 11)
    }
    marks.push([mark])
    text.insert(0, 'Hi ')
    const stop = bindSuggestionUndo(Y, doc.getXmlFragment(FRAGMENT))
    const undo = new Y.UndoManager(text)
    text.delete(9, 5)
    undo.undo()
    stop()
    undo.destroy()
    expect(doc.getMap('criticMarkupUndoAnchors').size).toBe(1)
    const before = Y.encodeStateAsUpdate(doc)
    const compacted = compactYDoc(doc, FRAGMENT)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(compacted).not.toBeNull()
    const restored = new Y.Doc()
    Y.applyUpdate(restored, compacted!.compacted)
    const fragment = restored.getXmlFragment(FRAGMENT)
    expect(restored.share.has('criticMarkupUndoAnchors')).toBe(false)
    const copy = restored.getArray<typeof mark>(CRITIC_MARKUP_MARKS_ARRAY).get(0)
    expect(copy).toMatchObject({ id: 's', originalText: 'Old', future: 1 })
    const range = resolveSuggestionAnchors(Y, restored, copy)
    expect(range?.text).toBe(fragment.get(fragment.length - 1))
    expect([range?.start, range?.end]).toEqual([9, 14])

    const future = new Y.Doc()
    future.getXmlFragment(FRAGMENT)
    Y.applyUpdate(future, before)
    const futureMarks = future.getArray(CRITIC_MARKUP_MARKS_ARRAY)
    futureMarks.delete(0, 1)
    futureMarks.push([{ ...mark, anchorStart: { ...mark.anchorStart, future: true } }])
    expect(compactYDoc(future, FRAGMENT)).toBeNull()

    text.delete(9, 5)
    expect(compactYDoc(doc, FRAGMENT)).toBeNull()
  })

  it('keeps deletion evidence when legacy offsets point to a duplicate at the gap', () => {
    const doc = new Y.Doc({ gc: false })
    bloat(doc)
    const fragment = doc.getXmlFragment(FRAGMENT)
    const text = new Y.XmlText()
    fragment.insert(0, [text])
    text.insert(0, 'Alpha Alpha')
    doc
      .getArray(CRITIC_MARKUP_MARKS_ARRAY)
      .push([{ id: 'old', kind: 'addition', start: 0, end: 5, visibleText: 'Alpha' }])
    text.delete(0, 6)
    expect(compactYDoc(doc, FRAGMENT)).toBeNull()
  })

  it('refuses to compact when a root is an untyped placeholder', () => {
    const source = new Y.Doc({ gc: false })
    bloat(source)
    source.getMap('markdownSource').set('record', { source: '# foreign\n' })

    // A doc that received the update without ever asking for `markdownSource`
    // by name holds it as a bare AbstractType.
    const doc = new Y.Doc({ gc: false })
    doc.getXmlFragment(FRAGMENT)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(source))
    expect(doc.share.get('markdownSource')).not.toBeInstanceOf(Y.Map)

    expect(compactYDoc(doc, FRAGMENT)).toBeNull()

    // Once typed, compaction resumes and the root survives.
    expect(doc.getMap('markdownSource').get('record')).toEqual({ source: '# foreign\n' })
    const result = compactYDoc(doc, FRAGMENT)
    expect(result).not.toBeNull()
    const restored = new Y.Doc()
    Y.applyUpdate(restored, result!.compacted)
    expect(restored.getMap('markdownSource').get('record')).toEqual({ source: '# foreign\n' })
  })
})
