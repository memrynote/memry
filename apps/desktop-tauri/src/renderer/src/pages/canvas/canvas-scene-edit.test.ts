import { describe, expect, it } from 'vitest'
import { planCardPlacements, sceneBoundsRect, type SceneEditElement } from './canvas-scene-edit'

const rect = (
  id: string,
  entityId: string | null,
  extra: Partial<SceneEditElement> = {}
): SceneEditElement => ({
  id,
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 260,
  height: 168,
  angle: 0,
  ...(entityId ? { customData: { entityType: 'note', entityId } } : {}),
  ...extra
})

describe('sceneBoundsRect', () => {
  it('is the origin for an empty scene', () => {
    expect(sceneBoundsRect([])).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 })
  })

  it('spans the live elements', () => {
    const bounds = sceneBoundsRect([
      rect('a', 'n1', { x: 10, y: 20 }),
      rect('b', 'n2', { x: 500, y: 300 })
    ])

    expect(bounds.minX).toBe(10)
    expect(bounds.minY).toBe(20)
    expect(bounds.maxX).toBe(760)
    expect(bounds.maxY).toBe(468)
  })

  it('ignores deleted elements', () => {
    const bounds = sceneBoundsRect([
      rect('a', 'n1', { x: 0, y: 0 }),
      rect('b', 'n2', { x: 9000, y: 9000, isDeleted: true })
    ])

    expect(bounds.maxX).toBe(260)
  })
})

describe('planCardPlacements', () => {
  it('places a card without overlapping an existing one', () => {
    const existing = [rect('a', 'n1', { x: 0, y: 0 })]

    const [skeleton] = planCardPlacements(existing, [
      { entityType: 'note', entityId: 'n2', width: 260, height: 168 }
    ])

    const overlaps =
      skeleton.x < 260 &&
      0 < skeleton.x + skeleton.width &&
      skeleton.y < 168 &&
      0 < skeleton.y + skeleton.height
    expect(overlaps).toBe(false)
    expect(skeleton.customData).toEqual({ entityType: 'note', entityId: 'n2' })
  })

  it('does not stack two new cards on each other', () => {
    const [first, second] = planCardPlacements(
      [],
      [
        { entityType: 'note', entityId: 'n1', width: 260, height: 168 },
        { entityType: 'note', entityId: 'n2', width: 260, height: 168 }
      ]
    )

    expect({ x: first.x, y: first.y }).not.toEqual({ x: second.x, y: second.y })
  })

  it('falls back to the compact card size when none is given', () => {
    const [skeleton] = planCardPlacements([], [{ entityType: 'task', entityId: 't1' }])

    expect(skeleton.width).toBe(260)
    expect(skeleton.height).toBe(168)
  })
})
