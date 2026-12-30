export type Point = readonly [number, number]

/**
 * Column-major mat3 that takes a point on the plate to 0..1 coordinates inside the quad
 * (top left, top right, bottom right, bottom left), perspective included.
 */
export function quadToUnit(quad: readonly (readonly number[])[]): number[] {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad
  const dx1 = x1 - x2
  const dx2 = x3 - x2
  const dy1 = y1 - y2
  const dy2 = y3 - y2
  const sx = x0 - x1 + x2 - x3
  const sy = y0 - y1 + y2 - y3
  const det = dx1 * dy2 - dx2 * dy1
  const g = (sx * dy2 - dx2 * sy) / det
  const h = (dx1 * sy - sx * dy1) / det
  const a = x1 - x0 + g * x1
  const b = x3 - x0 + h * x3
  const d = y1 - y0 + g * y1
  const e = y3 - y0 + h * y3

  // Adjugate of [[a b x0] [d e y0] [g h 1]]; the shader divides by the third component.
  return [
    e - y0 * h,
    y0 * g - d,
    d * h - e * g,
    x0 * h - b,
    a - x0 * g,
    b * g - a * h,
    b * y0 - x0 * e,
    x0 * d - a * y0,
    a * e - b * d
  ]
}
