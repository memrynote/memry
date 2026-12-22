// Writes apps/ios/Memry/Resources/hugeicons.json.zlib from the same
// @hugeicons/core-free-icons package the desktop picker uses, so desktop
// `icon:<HugeIconsName>` values render natively on iOS and iPadOS.
//
//   node scripts/generate-ios-hugeicons-data.mjs
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'apps/desktop/package.json'))

const pkgPath = require.resolve('@hugeicons/core-free-icons/package.json')
const pkg = require(pkgPath)
const esmEntry = path.resolve(path.dirname(pkgPath), pkg.module || pkg.exports['.'].import)
const icons = await import(pathToFileURL(esmEntry).href)

function round(n) {
  return Math.round(n * 100) / 100
}

function parseMatrix(transform) {
  if (!transform) return null
  const m = /matrix\(\s*([^)]+)\s*\)/.exec(transform)
  if (!m) return null
  const nums = m[1]
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (nums.length !== 6 || nums.some(Number.isNaN)) return null
  return nums
}

function applyMatrix(mat, x, y) {
  if (!mat) return [round(x), round(y)]
  const [a, b, c, d, e, f] = mat
  return [round(a * x + c * y + e), round(b * x + d * y + f)]
}

function circleToPath(cx, cy, r, mat) {
  // Four cubic Bezier arcs approximating a circle (kappa = 0.55228475).
  const k = 0.55228475 * r
  const pts = [
    [cx + r, cy],
    [cx + r, cy + k],
    [cx + k, cy + r],
    [cx, cy + r],
    [cx - k, cy + r],
    [cx - r, cy + k],
    [cx - r, cy],
    [cx - r, cy - k],
    [cx - k, cy - r],
    [cx, cy - r],
    [cx + k, cy - r],
    [cx + r, cy - k],
    [cx + r, cy]
  ].map(([x, y]) => applyMatrix(mat, x, y))
  return (
    `M${pts[0][0]} ${pts[0][1]}` +
    `C${pts[1][0]} ${pts[1][1]} ${pts[2][0]} ${pts[2][1]} ${pts[3][0]} ${pts[3][1]}` +
    `C${pts[4][0]} ${pts[4][1]} ${pts[5][0]} ${pts[5][1]} ${pts[6][0]} ${pts[6][1]}` +
    `C${pts[7][0]} ${pts[7][1]} ${pts[8][0]} ${pts[8][1]} ${pts[9][0]} ${pts[9][1]}` +
    `C${pts[10][0]} ${pts[10][1]} ${pts[11][0]} ${pts[11][1]} ${pts[12][0]} ${pts[12][1]}Z`
  )
}

function ellipseToPath(cx, cy, rx, ry, mat) {
  const kx = 0.55228475 * rx
  const ky = 0.55228475 * ry
  const pts = [
    [cx + rx, cy],
    [cx + rx, cy + ky],
    [cx + kx, cy + ry],
    [cx, cy + ry],
    [cx - kx, cy + ry],
    [cx - rx, cy + ky],
    [cx - rx, cy],
    [cx - rx, cy - ky],
    [cx - kx, cy - ry],
    [cx, cy - ry],
    [cx + kx, cy - ry],
    [cx + rx, cy - ky],
    [cx + rx, cy]
  ].map(([x, y]) => applyMatrix(mat, x, y))
  return (
    `M${pts[0][0]} ${pts[0][1]}` +
    `C${pts[1][0]} ${pts[1][1]} ${pts[2][0]} ${pts[2][1]} ${pts[3][0]} ${pts[3][1]}` +
    `C${pts[4][0]} ${pts[4][1]} ${pts[5][0]} ${pts[5][1]} ${pts[6][0]} ${pts[6][1]}` +
    `C${pts[7][0]} ${pts[7][1]} ${pts[8][0]} ${pts[8][1]} ${pts[9][0]} ${pts[9][1]}` +
    `C${pts[10][0]} ${pts[10][1]} ${pts[11][0]} ${pts[11][1]} ${pts[12][0]} ${pts[12][1]}Z`
  )
}

function rectToPath(x, y, w, h, rx, ry, mat) {
  const rX = Math.min(rx || 0, w / 2)
  const rY = Math.min(ry || rX, h / 2)
  if (rX <= 0 && rY <= 0) {
    const p0 = applyMatrix(mat, x, y)
    const p1 = applyMatrix(mat, x + w, y)
    const p2 = applyMatrix(mat, x + w, y + h)
    const p3 = applyMatrix(mat, x, y + h)
    return `M${p0[0]} ${p0[1]}L${p1[0]} ${p1[1]}L${p2[0]} ${p2[1]}L${p3[0]} ${p3[1]}Z`
  }
  const kx = 0.55228475 * rX
  const ky = 0.55228475 * rY
  const p = (px, py) => applyMatrix(mat, px, py)
  const segs = [
    ['M', p(x + rX, y)],
    ['L', p(x + w - rX, y)],
    ['C', p(x + w - rX + kx, y), p(x + w, y + rY - ky), p(x + w, y + rY)],
    ['L', p(x + w, y + h - rY)],
    ['C', p(x + w, y + h - rY + ky), p(x + w - rX + kx, y + h), p(x + w - rX, y + h)],
    ['L', p(x + rX, y + h)],
    ['C', p(x + rX - kx, y + h), p(x, y + h - rY + ky), p(x, y + h - rY)],
    ['L', p(x, y + rY)],
    ['C', p(x, y + rY - ky), p(x + rX - kx, y), p(x + rX, y)]
  ]
  return (
    segs
      .map(([cmd, ...coords]) => `${cmd}${coords.map(([cx, cy]) => `${cx} ${cy}`).join(' ')}`)
      .join('') + 'Z'
  )
}

function roundPathNumbers(d) {
  return d.replace(/-?\d+\.\d+/g, (tok) => String(round(Number(tok))))
}

function convertPrimitive(tag, attrs) {
  const mat = parseMatrix(attrs.transform)
  let d = null
  if (tag === 'path' && typeof attrs.d === 'string') {
    d = roundPathNumbers(attrs.d)
  } else if (tag === 'circle') {
    const cx = Number(attrs.cx ?? 0)
    const cy = Number(attrs.cy ?? 0)
    const r = Number(attrs.r ?? 0)
    if (r > 0) d = circleToPath(cx, cy, r, mat)
  } else if (tag === 'ellipse') {
    const cx = Number(attrs.cx ?? 0)
    const cy = Number(attrs.cy ?? 0)
    const rx = Number(attrs.rx ?? 0)
    const ry = Number(attrs.ry ?? 0)
    if (rx > 0 && ry > 0) d = ellipseToPath(cx, cy, rx, ry, mat)
  } else if (tag === 'rect') {
    const x = Number(attrs.x ?? 0)
    const y = Number(attrs.y ?? 0)
    const w = Number(attrs.width ?? 0)
    const h = Number(attrs.height ?? 0)
    const rx = Number(attrs.rx ?? 0)
    const ry = Number(attrs.ry ?? 0)
    if (w > 0 && h > 0) d = rectToPath(x, y, w, h, rx, ry, mat)
  }
  if (!d) return null

  const hasFill = attrs.fill && attrs.fill !== 'none'
  const hasStroke = !hasFill || (attrs.stroke && attrs.stroke !== 'none')
  const mode = hasFill && hasStroke ? 2 : hasFill ? 1 : 0
  const strokeWidth = attrs.strokeWidth ? round(Number(attrs.strokeWidth)) : 1.5

  if (mode === 0 && strokeWidth === 1.5) {
    return d
  }
  return strokeWidth === 1.5 ? [d, mode] : [d, mode, strokeWidth]
}

const keys = Object.keys(icons)
  .filter((k) => k.endsWith('Icon') && k[0] === k[0].toUpperCase())
  .toSorted()

const catalog = {}
for (const name of keys) {
  const arr = icons[name]
  if (!Array.isArray(arr)) continue
  const primitives = []
  for (const [tag, attrs] of arr) {
    const converted = convertPrimitive(tag, attrs || {})
    if (converted) primitives.push(converted)
  }
  if (primitives.length > 0) {
    catalog[name] = primitives
  }
}

const json = Buffer.from(JSON.stringify(catalog), 'utf8')
const compressed = deflateRawSync(json, { level: 9 })
const out = path.join(root, 'apps/ios/Memry/Resources/hugeicons.json.zlib')
writeFileSync(out, compressed)
console.log(
  `wrote ${Object.keys(catalog).length} icons to ${out} ` +
    `(${(json.length / 1024).toFixed(1)} KB raw -> ${(compressed.length / 1024).toFixed(1)} KB zlib)`
)
