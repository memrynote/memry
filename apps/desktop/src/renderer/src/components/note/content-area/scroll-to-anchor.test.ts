import { describe, expect, it, vi } from 'vitest'
import { scrollToAnchor } from './scroll-to-anchor'

describe('scrollToAnchor', () => {
  it('scrolls to the pill with the matching anchorId', () => {
    const root = document.createElement('div')
    const pill = document.createElement('span')
    pill.setAttribute('data-anchor-id', 'dm_1')
    pill.scrollIntoView = vi.fn()
    root.appendChild(pill)
    expect(scrollToAnchor(root, 'dm_1')).toBe(true)
    expect(pill.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
  })

  it('jumps to the pill without animating under reduced motion', () => {
    document.documentElement.setAttribute('data-reduce-motion', 'on')
    const root = document.createElement('div')
    const pill = document.createElement('span')
    pill.setAttribute('data-anchor-id', 'dm_1')
    pill.scrollIntoView = vi.fn()
    root.appendChild(pill)
    try {
      expect(scrollToAnchor(root, 'dm_1')).toBe(true)
    } finally {
      document.documentElement.removeAttribute('data-reduce-motion')
    }
    expect(pill.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'center' })
  })

  it('returns false when no matching pill', () => {
    expect(scrollToAnchor(document.createElement('div'), 'missing')).toBe(false)
  })
})
