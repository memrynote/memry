import { describe, expect, it } from 'vitest'
import { mergeStoredScene, sceneVersions, type MergeElement } from './canvas-merge'

const el = (id: string, version: number, extra: Partial<MergeElement> = {}): MergeElement => ({
  id,
  version,
  versionNonce: 10,
  ...extra
})

describe('mergeStoredScene', () => {
  it('is the saved scene when nothing changed here', () => {
    const stored = [el('a', 2), el('b', 1)]
    const result = mergeStoredScene([el('a', 1)], stored, sceneVersions([el('a', 1)]))
    expect(result).toEqual({ elements: stored, keptLocal: false })
  })

  it('keeps the newer edit of an element, and the same one on both sides of a tie', () => {
    const base = sceneVersions([el('a', 1), el('b', 1)])
    const local = [el('a', 3), el('b', 2, { versionNonce: 5 })]
    const stored = [el('a', 2), el('b', 2, { versionNonce: 7 })]
    expect(mergeStoredScene(local, stored, base)).toEqual({ elements: local, keptLocal: true })
    // The other editor, merging this one's save, picks the same elements.
    expect(mergeStoredScene(stored, local, base).elements).toEqual(local)
  })

  it('drops what the save deleted, unless it was edited here since', () => {
    const base = sceneVersions([el('gone', 1), el('edited', 1)])
    const local = [el('gone', 1), el('edited', 2), el('new', 1)]
    const { elements, keptLocal } = mergeStoredScene(local, [], base)
    expect(elements.map((e) => e.id)).toEqual(['edited', 'new'])
    expect(keptLocal).toBe(true)
  })

  it('drops what was removed here outright, unless the save edited it since', () => {
    // An agent write drops a card from the scene instead of marking it deleted.
    const base = sceneVersions([el('removed', 1), el('reworked', 1)])
    const stored = [el('removed', 1), el('reworked', 2), el('added', 1)]
    const { elements, keptLocal } = mergeStoredScene([], stored, base)
    expect(elements.map((e) => e.id)).toEqual(['reworked', 'added'])
    expect(keptLocal).toBe(true)
  })

  it('orders the result by fractional index', () => {
    const stored = [el('a', 1, { index: 'a0' }), el('c', 1, { index: 'a2' })]
    const local = [el('b', 1, { index: 'a1' })]
    const { elements } = mergeStoredScene(local, stored, new Map())
    expect(elements.map((e) => e.id)).toEqual(['a', 'b', 'c'])
  })
})
