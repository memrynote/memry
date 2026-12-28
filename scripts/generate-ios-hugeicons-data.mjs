// Writes apps/ios/Memry/Resources/hugeicons.bin from the same
// @hugeicons/core-free-icons package the desktop picker uses, so desktop
// `icon:<HugeIconsName>` values render natively on iOS and iPadOS without
// decompressing or parsing the full 5,700+ icon catalog on first lookup.
//
// Format (HIC1, little-endian):
//   Header (24 bytes):
//     magic "HIC1" (4) | iconCount (u32) | chunkSize (u32) |
//     chunkCount (u32) | nameBytesLength (u32) | reserved=0 (u32)
//   Name offsets: (iconCount + 1) * u32 (byte offsets into name bytes)
//   Name bytes:   concatenated UTF-8 icon names in strictly sorted byte order
//   Chunk table:  chunkCount * (compressedOffset u32, compressedLength u32, uncompressedLength u32)
//   Payloads:     concatenated RFC 1951 raw-deflate blocks (level 9).
//                 Each decompressed chunk holds up to `chunkSize` sequential icon records:
//                   primitiveCount (u16)
//                   primitiveCount * (flags u8, pathLen u16, [strokeWidth f64 if flags&0x80], pathBytes)
//                 where flags&0x03 is PaintMode (0=stroke, 1=fill, 2=fillAndStroke)
//                 and default strokeWidth (flags&0x80 == 0) is 1.5.
//
//   node scripts/generate-ios-hugeicons-data.mjs
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const CHUNK_SIZE = 64
const DEFAULT_STROKE_WIDTH = 1.5
const FLAG_CUSTOM_STROKE_WIDTH = 0x80
const HEADER_SIZE = 24
const CHUNK_ENTRY_SIZE = 12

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

  return { path: d, mode, strokeWidth }
}

function encodeChunk(entries) {
  const parts = []
  for (const primitives of entries) {
    if (primitives.length > 0xffff) {
      throw new Error(`Icon primitive count exceeds UInt16: ${primitives.length}`)
    }
    const countBuf = Buffer.allocUnsafe(2)
    countBuf.writeUInt16LE(primitives.length, 0)
    parts.push(countBuf)

    for (const primitive of primitives) {
      const pathBuf = Buffer.from(primitive.path, 'utf8')
      if (pathBuf.length > 0xffff) {
        throw new Error(`SVG path byte length exceeds UInt16: ${pathBuf.length}`)
      }
      const hasCustomWidth = primitive.strokeWidth !== DEFAULT_STROKE_WIDTH
      const flags = (primitive.mode & 0x03) | (hasCustomWidth ? FLAG_CUSTOM_STROKE_WIDTH : 0)
      const header = Buffer.allocUnsafe(hasCustomWidth ? 11 : 3)
      header[0] = flags
      header.writeUInt16LE(pathBuf.length, 1)
      if (hasCustomWidth) {
        header.writeDoubleLE(primitive.strokeWidth, 3)
      }
      parts.push(header, pathBuf)
    }
  }
  return Buffer.concat(parts)
}

const keys = Object.keys(icons)
  .filter((k) => k.endsWith('Icon') && k[0] === k[0].toUpperCase())
  .toSorted((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))

const entries = []
for (const name of keys) {
  const arr = icons[name]
  if (!Array.isArray(arr)) continue
  const primitives = []
  for (const [tag, attrs] of arr) {
    const converted = convertPrimitive(tag, attrs || {})
    if (converted) primitives.push(converted)
  }
  if (primitives.length > 0) {
    entries.push({ name, nameBuf: Buffer.from(name, 'utf8'), primitives })
  }
}

for (let i = 1; i < entries.length; i++) {
  if (Buffer.compare(entries[i - 1].nameBuf, entries[i].nameBuf) >= 0) {
    throw new Error(`Icon names not strictly sorted at index ${i}: ${entries[i].name}`)
  }
}

const iconCount = entries.length
const chunkCount = iconCount === 0 ? 0 : Math.ceil(iconCount / CHUNK_SIZE)

const nameOffsets = Buffer.allocUnsafe((iconCount + 1) * 4)
let nameOffset = 0
for (let i = 0; i < iconCount; i++) {
  nameOffsets.writeUInt32LE(nameOffset, i * 4)
  nameOffset += entries[i].nameBuf.length
}
nameOffsets.writeUInt32LE(nameOffset, iconCount * 4)
const nameBytes = Buffer.concat(entries.map((entry) => entry.nameBuf))

const chunkTable = Buffer.allocUnsafe(chunkCount * CHUNK_ENTRY_SIZE)
const compressedChunks = []
let payloadOffset = 0
let totalRawChunkBytes = 0

for (let c = 0; c < chunkCount; c++) {
  const slice = entries.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE).map((entry) => entry.primitives)
  const rawChunk = encodeChunk(slice)
  const compressedChunk = deflateRawSync(rawChunk, { level: 9 })
  chunkTable.writeUInt32LE(payloadOffset, c * CHUNK_ENTRY_SIZE)
  chunkTable.writeUInt32LE(compressedChunk.length, c * CHUNK_ENTRY_SIZE + 4)
  chunkTable.writeUInt32LE(rawChunk.length, c * CHUNK_ENTRY_SIZE + 8)
  compressedChunks.push(compressedChunk)
  payloadOffset += compressedChunk.length
  totalRawChunkBytes += rawChunk.length
}

const header = Buffer.allocUnsafe(HEADER_SIZE)
header.write('HIC1', 0, 4, 'ascii')
header.writeUInt32LE(iconCount, 4)
header.writeUInt32LE(CHUNK_SIZE, 8)
header.writeUInt32LE(chunkCount, 12)
header.writeUInt32LE(nameBytes.length, 16)
header.writeUInt32LE(0, 20)

const archive = Buffer.concat([header, nameOffsets, nameBytes, chunkTable, ...compressedChunks])
const out = path.join(root, 'apps/ios/Memry/Resources/hugeicons.bin')
writeFileSync(out, archive)
console.log(
  `wrote ${iconCount} icons (${chunkCount} chunks x ${CHUNK_SIZE}) to ${out} ` +
    `(${(totalRawChunkBytes / 1024).toFixed(1)} KB raw chunks -> ${(archive.length / 1024).toFixed(1)} KB archive)`
)
