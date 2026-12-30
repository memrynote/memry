import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { quadToUnit } from './homography.ts'

function apply(m: readonly number[], x: number, y: number): [number, number] {
  const w = m[2] * x + m[5] * y + m[8]
  return [(m[0] * x + m[3] * y + m[6]) / w, (m[1] * x + m[4] * y + m[7]) / w]
}

describe('quadToUnit', () => {
  it('maps the corners of a perspective quad to the unit square', () => {
    const quad = [
      [0.35, 0.12],
      [0.87, 0.16],
      [0.84, 0.7],
      [0.33, 0.66]
    ]
    const matrix = quadToUnit(quad)
    const corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1]
    ]
    quad.forEach(([x, y], index) => {
      const [u, v] = apply(matrix, x, y)
      assert.ok(Math.abs(u - corners[index][0]) < 1e-9, `corner ${index} u = ${u}`)
      assert.ok(Math.abs(v - corners[index][1]) < 1e-9, `corner ${index} v = ${v}`)
    })
  })
})
