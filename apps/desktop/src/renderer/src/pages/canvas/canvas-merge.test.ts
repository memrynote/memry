import { describe, expect, it } from 'vitest'
import {
  mergeStoredAppState,
  mergeStoredScene,
  sceneVersions,
  type MergeElement
} from './canvas-merge'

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
    expect(result).toEqual({ elements: stored, keptLocal: false, heldPinned: false })
  })

  it('keeps the newer edit of an element, and the same one on both sides of a tie', () => {
    const base = sceneVersions([el('a', 1), el('b', 1)])
    const local = [el('a', 3), el('b', 2, { versionNonce: 5 })]
    const stored = [el('a', 2), el('b', 2, { versionNonce: 7 })]
    expect(mergeStoredScene(local, stored, base)).toEqual({
      elements: local,
      keptLocal: true,
      heldPinned: false
    })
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

  it("leaves an element under the user's hand as it is, without saving it over a newer copy", () => {
    const base = sceneVersions([el('typing', 1), el('other', 1)])
    const local = [el('typing', 2), el('other', 1)]
    const stored = [el('typing', 4), el('other', 3)]
    expect(mergeStoredScene(local, stored, base, new Set(['typing']))).toEqual({
      elements: [el('typing', 2), el('other', 3)],
      keptLocal: false,
      heldPinned: true
    })
  })

  it('orders the result by fractional index', () => {
    const stored = [el('a', 1, { index: 'a0' }), el('c', 1, { index: 'a2' })]
    const local = [el('b', 1, { index: 'a1' })]
    const { elements } = mergeStoredScene(local, stored, new Map())
    expect(elements.map((e) => e.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('mergeStoredAppState', () => {
  it('keeps a background changed here and takes every other saved key', () => {
    const base = { viewBackgroundColor: '#fff', gridSize: 20 }
    const local = { viewBackgroundColor: '#000', gridSize: 20 }
    const stored = { viewBackgroundColor: '#fff', gridSize: 40 }
    expect(mergeStoredAppState(local, stored, base)).toEqual({
      appState: { viewBackgroundColor: '#000', gridSize: 40 },
      keptLocal: true
    })
    // Nothing changed here: the saved one, whole.
    expect(mergeStoredAppState(base, stored, base)).toEqual({ appState: stored, keptLocal: false })
    // Nothing saved since an empty canvas opened: the saved one.
    expect(mergeStoredAppState(local, stored, {}).appState).toEqual(stored)
  })
})
