import { describe, expect, it } from 'vitest'
import {
  extractSelectionFromPage,
  mergeNormalizedRects,
  placeFloatingPanel,
  rotateRectForViewer,
  unrotateRectFromViewer
} from './selection-geometry'

describe('pdf selection geometry', () => {
  it('merges adjacent same-line spans and keeps distinct lines separate', () => {
    const merged = mergeNormalizedRects([
      { x: 0.1, y: 0.2, width: 0.12, height: 0.025 },
      { x: 0.225, y: 0.201, width: 0.15, height: 0.025 },
      { x: 0.1, y: 0.26, width: 0.2, height: 0.025 }
    ])

    expect(merged).toEqual([
      { x: 0.1, y: 0.2, width: 0.275, height: 0.026 },
      { x: 0.1, y: 0.26, width: 0.2, height: 0.025 }
    ])
  })

  it.each([0, 90, 180, 270])(
    'round-trips canonical rects through %i degree viewer rotation',
    (deg) => {
      const original = { x: 0.15, y: 0.22, width: 0.34, height: 0.04 }
      const displayed = rotateRectForViewer(original, deg)
      const restored = unrotateRectFromViewer(displayed, deg)

      expect(restored.x).toBeCloseTo(original.x, 5)
      expect(restored.y).toBeCloseTo(original.y, 5)
      expect(restored.width).toBeCloseTo(original.width, 5)
      expect(restored.height).toBeCloseTo(original.height, 5)
    }
  )

  it('clamps floating panel coordinates within the viewport and flips when clipped', () => {
    const nearTop = placeFloatingPanel(
      { left: 10, top: 8, width: 40, height: 18 },
      280,
      48,
      'above',
      800,
      600,
      12
    )
    expect(nearTop.left).toBe(12)
    expect(nearTop.top).toBe(34)

    const nearBottomRight = placeFloatingPanel(
      { left: 740, top: 560, width: 50, height: 20 },
      280,
      200,
      'below',
      800,
      600,
      12
    )
    expect(nearBottomRight.left).toBe(508)
    expect(nearBottomRight.top).toBe(352)
  })

  it('extracts normalized rects, quote, and surrounding context from a DOM selection on a page', () => {
    const page = document.createElement('div')
    const textLayer = document.createElement('div')
    textLayer.className = 'react-pdf__Page__textContent'
    const textNode = document.createTextNode(
      'Before context copper meadow lantern after context sentence.'
    )
    textLayer.appendChild(textNode)
    page.appendChild(textLayer)
    document.body.appendChild(page)

    try {
      page.getBoundingClientRect = () => ({
        left: 100,
        top: 200,
        right: 600,
        bottom: 900,
        width: 500,
        height: 700,
        x: 100,
        y: 200,
        toJSON: () => ({})
      })

      const range = document.createRange()
      range.setStart(textNode, 15)
      range.setEnd(textNode, 36)
      range.getClientRects = () =>
        [
          {
            left: 150,
            top: 270,
            right: 350,
            bottom: 291,
            width: 200,
            height: 21,
            x: 150,
            y: 270,
            toJSON: () => ({})
          }
        ] as unknown as DOMRectList

      const fakeSelection = {
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => range,
        toString: () => 'copper meadow lantern'
      } as unknown as Selection

      const extracted = extractSelectionFromPage(fakeSelection, page, 2, 0)
      expect(extracted).not.toBeNull()
      expect(extracted?.page).toBe(2)
      expect(extracted?.quote).toBe('copper meadow lantern')
      expect(extracted?.prefix).toBe('Before context')
      expect(extracted?.suffix).toBe('after context sentence.')
      expect(extracted?.rects).toEqual([{ x: 0.1, y: 0.1, width: 0.4, height: 0.03 }])

      // Collapsed selections produce no highlight candidate.
      const collapsedSelection = {
        isCollapsed: true,
        rangeCount: 1,
        getRangeAt: () => range,
        toString: () => 'copper meadow lantern'
      } as unknown as Selection
      expect(extractSelectionFromPage(collapsedSelection, page, 2, 0)).toBeNull()
    } finally {
      page.remove()
    }
  })
})
