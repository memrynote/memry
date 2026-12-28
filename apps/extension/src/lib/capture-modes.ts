import type { ArticleCapture } from '@memry/article-extract'

// Turn a defuddle extraction of the selected fragment into a forced selection
// capture. Falls back to the raw selection text when defuddle yields nothing.
export function toSelectionCapture(
  base: ArticleCapture,
  selectionText: string,
  title: string
): ArticleCapture {
  const contentMarkdown = base.contentMarkdown.trim() ? base.contentMarkdown : selectionText
  return {
    ...base,
    mode: 'selection',
    contentMarkdown,
    excerpt: selectionText.slice(0, 200),
    extractionStatus: 'full',
    force: true,
    properties: { ...base.properties, title: title || base.properties.title }
  }
}

// Build a forced screenshot capture. The body is empty; the desktop decodes
// screenshotDataUrl into an attachment and writes the real markdown body.
export function buildScreenshotDraft(
  base: ArticleCapture,
  screenshotDataUrl: string
): ArticleCapture {
  return {
    url: base.url,
    mode: 'screenshot',
    contentMarkdown: '',
    excerpt: '',
    extractionStatus: 'full',
    force: true,
    screenshotDataUrl,
    properties: { ...base.properties }
  }
}

export interface StitchSlice {
  scrollY: number
  drawY: number
}

export interface StitchPlan {
  width: number
  height: number
  slices: StitchSlice[]
}

// Plan a full-page screenshot: which scroll positions to capture and where to
// paint each viewport-tall slice on the stitched canvas. The final slice is
// bottom-aligned so it never captures blank space below the page. Total height
// is clamped to maxHeight to keep the encoded PNG under the /capture cap.
export function planStitch(opts: {
  scrollHeight: number
  innerHeight: number
  innerWidth: number
  dpr: number
  maxHeight: number
}): StitchPlan {
  const { scrollHeight, innerHeight, innerWidth, dpr, maxHeight } = opts
  const total = Math.min(scrollHeight, maxHeight)
  const width = Math.round(innerWidth * dpr)
  const height = Math.round(total * dpr)
  // ponytail: guard a non-advancing loop — a hidden/zero-height viewport (innerHeight 0)
  // would spin `y += innerHeight` forever. One slice, no scroll.
  if (innerHeight <= 0) return { width, height, slices: [{ scrollY: 0, drawY: 0 }] }
  const tops: number[] = []
  for (let y = 0; y < total; y += innerHeight) tops.push(y)
  if (tops.length === 0) tops.push(0)
  const lastTop = Math.max(0, total - innerHeight)
  if (tops[tops.length - 1] < lastTop) tops.push(lastTop)
  else tops[tops.length - 1] = lastTop
  const unique = tops.filter((y, i) => i === 0 || y !== tops[i - 1])
  return {
    width,
    height,
    slices: unique.map((scrollY) => ({ scrollY, drawY: Math.round(scrollY * dpr) }))
  }
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_CODES = new Uint8Array(64)
for (let i = 0; i < 64; i++) BASE64_CODES[i] = BASE64_ALPHABET.charCodeAt(i)
const BASE64_PAD = 61 // '='
const asciiDecoder = new TextDecoder('ascii')

type Uint8ArrayWithToBase64 = Uint8Array & { toBase64?: () => string }

// Encode bytes into standard RFC 4648 base64 via a flat byte lookup table +
// TextDecoder('ascii'), avoiding per-chunk String.fromCharCode spread and btoa
// ConsString flattening on multi-megabyte PDFs and stitched screenshots.
export function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.length
  if (len === 0) return ''
  const out = new Uint8Array(Math.ceil(len / 3) * 4)
  const fullEnd = len - (len % 3)
  let o = 0
  for (let i = 0; i < fullEnd; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out[o++] = BASE64_CODES[(n >>> 18) & 63]
    out[o++] = BASE64_CODES[(n >>> 12) & 63]
    out[o++] = BASE64_CODES[(n >>> 6) & 63]
    out[o++] = BASE64_CODES[n & 63]
  }
  const rem = len - fullEnd
  if (rem === 1) {
    const n = bytes[fullEnd] << 16
    out[o++] = BASE64_CODES[(n >>> 18) & 63]
    out[o++] = BASE64_CODES[(n >>> 12) & 63]
    out[o++] = BASE64_PAD
    out[o++] = BASE64_PAD
  } else if (rem === 2) {
    const n = (bytes[fullEnd] << 16) | (bytes[fullEnd + 1] << 8)
    out[o++] = BASE64_CODES[(n >>> 18) & 63]
    out[o++] = BASE64_CODES[(n >>> 12) & 63]
    out[o++] = BASE64_CODES[(n >>> 6) & 63]
    out[o++] = BASE64_PAD
  }
  return asciiDecoder.decode(out)
}

// Encode bytes to a base64 data URL. Prefers native Uint8Array.prototype.toBase64
// where available (Chrome 140+, Firefox 133+) and falls back to encodeBase64.
export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const nativeToBase64 = (bytes as Uint8ArrayWithToBase64).toBase64
  const base64 =
    typeof nativeToBase64 === 'function' ? nativeToBase64.call(bytes) : encodeBase64(bytes)
  return `data:${mime};base64,${base64}`
}
