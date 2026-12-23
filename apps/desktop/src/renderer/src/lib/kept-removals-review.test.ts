import { afterEach, describe, expect, it, vi } from 'vitest'
import { isReviewOpen, keptName, setReviewOpen, subscribe } from './kept-removals-review'

describe('keptName', () => {
  it.each([
    ['/v/a/Notes/Plan.md', 'Plan'],
    ['C:\\Vault\\Notes\\Plan.md', 'Plan'],
    ['C:\\Vault/Notes\\Plan.md', 'Plan'],
    ['/v/a/Shout.MD', 'Shout'],
    ['/v/a/Mixed.Md', 'Mixed'],
    ['/v/a/v1.2 notes.md', 'v1.2 notes'],
    ['Loose.md', 'Loose']
  ])('names %s as %s', (path, name) => {
    expect(keptName(path)).toBe(name)
  })

  it('keeps an extension other than .md and an inner .md', () => {
    expect(keptName('/v/a/scan.pdf')).toBe('scan.pdf')
    expect(keptName('/v/a/draft.md.txt')).toBe('draft.md.txt')
  })

  it('falls back to the whole path when the last segment is empty', () => {
    expect(keptName('/v/a/Notes/')).toBe('/v/a/Notes/')
    expect(keptName('C:\\Vault\\Notes\\')).toBe('C:\\Vault\\Notes\\')
  })
})

describe('review open state', () => {
  afterEach(() => {
    setReviewOpen(false)
  })

  it('notifies subscribers once per actual change', () => {
    const listener = vi.fn()
    const unsubscribe = subscribe(listener)

    setReviewOpen(true)
    expect(isReviewOpen()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    setReviewOpen(true)
    expect(listener).toHaveBeenCalledTimes(1)

    setReviewOpen(false)
    expect(isReviewOpen()).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
  })

  it('stops notifying after unsubscribe and keeps other subscribers', () => {
    const gone = vi.fn()
    const kept = vi.fn()
    const unsubscribe = subscribe(gone)
    const unsubscribeKept = subscribe(kept)

    unsubscribe()
    setReviewOpen(true)

    expect(gone).not.toHaveBeenCalled()
    expect(kept).toHaveBeenCalledTimes(1)
    unsubscribeKept()
  })
})
