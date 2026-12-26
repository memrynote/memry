/**
 * Cross-engine PDF highlight anchor normalization, geometry normalization, and
 * deterministic matcher (shared oracle for pdf.js and PDFKit via
 * `test-vectors/pdf-highlight-anchors.json`).
 *
 * All scores are integer milli-scores in `0..=1000` and normalized coordinates
 * are rounded to 6 decimal places so TypeScript and Rust match identically.
 */

import type {
  PdfHighlightAnchorState,
  PdfHighlightKind,
  PdfHighlightRect
} from './pdf-highlights-api'

export const MAX_ANCHOR_PAGE_TEXT_BYTES = 2 * 1024 * 1024
export const MAX_ANCHOR_CANDIDATES = 64
export const ANCHOR_CONTEXT_WINDOW_CHARS = 64
export const ANCHOR_AMBIGUITY_MARGIN = 80

export interface PdfPointRect {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

export interface PdfPageTextSpan {
  readonly charStart: number
  readonly charEnd: number
  readonly rect: PdfHighlightRect
}

export interface PdfPageTextInput {
  readonly page: number
  readonly text: string
  readonly spans?: readonly PdfPageTextSpan[]
}

export interface PdfAnchorQuery {
  readonly kind: PdfHighlightKind
  readonly targetPage: number
  readonly quote: string | null
  readonly prefix: string | null
  readonly suffix: string | null
  readonly rects: readonly PdfHighlightRect[]
}

export interface PdfAnchorCandidate {
  readonly page: number
  readonly charStart: number
  readonly charEnd: number
  readonly score: number
  readonly excerpt: string
  readonly rects: readonly PdfHighlightRect[]
}

export interface PdfAnchorMatchResult {
  readonly state: PdfHighlightAnchorState
  readonly matchedPage: number | null
  readonly best: PdfAnchorCandidate | null
  readonly candidates: readonly PdfAnchorCandidate[]
}

export interface NormalizedAnchorText {
  readonly text: string
  /** Inclusive Unicode scalar index in the original string for each output char. */
  readonly startMap: readonly number[]
  /** Exclusive Unicode scalar index in the original string for each output char. */
  readonly endMap: readonly number[]
}

const UTF8_ENCODER = new TextEncoder()

function utf8ByteLength(value: string): number {
  if (value.length * 4 <= MAX_ANCHOR_PAGE_TEXT_BYTES) return value.length
  return UTF8_ENCODER.encode(value).byteLength
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/**
 * Converts a PDF user-space rectangle (bottom-left origin, points) into a
 * visual top-left normalized `[0, 1]` rectangle accounting for `/CropBox`
 * origin and clockwise `/Rotate` (`0 | 90 | 180 | 270`).
 */
export function normalizePdfRect(
  rect: PdfPointRect,
  cropBox: PdfPointRect,
  rotationDeg: number
): PdfHighlightRect {
  const cropW = cropBox.x1 - cropBox.x0
  const cropH = cropBox.y1 - cropBox.y0
  if (!Number.isFinite(cropW) || !Number.isFinite(cropH) || cropW <= 0 || cropH <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }

  const u0 = clamp01((Math.min(rect.x0, rect.x1) - cropBox.x0) / cropW)
  const u1 = clamp01((Math.max(rect.x0, rect.x1) - cropBox.x0) / cropW)
  const v0 = clamp01((Math.min(rect.y0, rect.y1) - cropBox.y0) / cropH)
  const v1 = clamp01((Math.max(rect.y0, rect.y1) - cropBox.y0) / cropH)

  const rot = ((Math.trunc(rotationDeg) % 360) + 360) % 360
  const corners: ReadonlyArray<readonly [number, number]> = [
    [u0, v0],
    [u1, v0],
    [u0, v1],
    [u1, v1]
  ]

  let minX = 1
  let maxX = 0
  let minY = 1
  let maxY = 0
  for (const [u, v] of corners) {
    let vx: number
    let vy: number
    if (rot === 90) {
      vx = v
      vy = u
    } else if (rot === 180) {
      vx = 1 - u
      vy = v
    } else if (rot === 270) {
      vx = 1 - v
      vy = 1 - u
    } else {
      vx = u
      vy = 1 - v
    }
    if (vx < minX) minX = vx
    if (vx > maxX) maxX = vx
    if (vy < minY) minY = vy
    if (vy > maxY) maxY = vy
  }

  return {
    x: round6(clamp01(minX)),
    y: round6(clamp01(minY)),
    width: round6(clamp01(maxX - minX)),
    height: round6(clamp01(maxY - minY))
  }
}

function isSoftOrZeroWidth(code: number): boolean {
  return code === 0x00ad || code === 0x200b || code === 0x200c || code === 0x200d || code === 0xfeff
}

function isHyphenBreakChar(code: number): boolean {
  return code === 0x002d || code === 0x2010 || code === 0x2011
}

function isLineBreak(ch: string): boolean {
  return ch === '\n' || ch === '\r'
}

function isHorizontalSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\u00a0'
}

function isWhitespace(ch: string): boolean {
  return /\s/.test(ch)
}

function isAlnum(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch)
}

function expandLigature(ch: string): string | null {
  switch (ch) {
    case '\ufb00':
      return 'ff'
    case '\ufb01':
      return 'fi'
    case '\ufb02':
      return 'fl'
    case '\ufb03':
      return 'ffi'
    case '\ufb04':
      return 'ffl'
    case '\ufb05':
    case '\ufb06':
      return 'st'
    default:
      return null
  }
}

function normalizePunctuation(ch: string): string {
  switch (ch) {
    case '\u2018':
    case '\u2019':
    case '\u02bc':
      return "'"
    case '\u201c':
    case '\u201d':
      return '"'
    case '\u2013':
    case '\u2014':
    case '\u2010':
    case '\u2011':
    case '\u2212':
      return '-'
    default:
      return ch
  }
}

/**
 * Normalizes PDF extracted text across pdf.js and PDFKit:
 * - strips soft hyphens and zero-width marks
 * - joins line-break hyphenated words (`mead-\now` -> `meadow`)
 * - expands typographic ligatures (`ﬁ`, `ﬂ`, `ﬃ`, ...)
 * - normalizes curly quotes and dashes
 * - collapses whitespace to single ASCII spaces and lowercases
 */
export function normalizeAnchorText(input: string): NormalizedAnchorText {
  const chars = Array.from(input)
  const outChars: string[] = []
  const startMap: number[] = []
  const endMap: number[] = []
  let pendingSpaceStart = -1
  let pendingSpaceEnd = -1
  let prevWasAlnum = false

  let i = 0
  while (i < chars.length) {
    const ch = chars[i]
    const code = ch.codePointAt(0) ?? 0

    if (isSoftOrZeroWidth(code)) {
      i += 1
      continue
    }

    if (prevWasAlnum && isHyphenBreakChar(code)) {
      let j = i + 1
      while (j < chars.length && isHorizontalSpace(chars[j])) j += 1
      if (j < chars.length && isLineBreak(chars[j])) {
        while (j < chars.length && (isLineBreak(chars[j]) || isHorizontalSpace(chars[j]))) {
          j += 1
        }
        if (j < chars.length && isAlnum(chars[j])) {
          i = j
          continue
        }
      }
    }

    if (isWhitespace(ch)) {
      if (outChars.length > 0) {
        if (pendingSpaceStart === -1) pendingSpaceStart = i
        pendingSpaceEnd = i + 1
      }
      prevWasAlnum = false
      i += 1
      continue
    }

    if (pendingSpaceStart !== -1) {
      outChars.push(' ')
      startMap.push(pendingSpaceStart)
      endMap.push(pendingSpaceEnd)
      pendingSpaceStart = -1
      pendingSpaceEnd = -1
    }

    const lig = expandLigature(ch)
    const mapped = lig ?? normalizePunctuation(ch).toLowerCase()
    const mappedChars = Array.from(mapped)
    for (const outCh of mappedChars) {
      outChars.push(outCh)
      startMap.push(i)
      endMap.push(i + 1)
    }
    prevWasAlnum = isAlnum(ch)
    i += 1
  }

  return {
    text: outChars.join(''),
    startMap,
    endMap
  }
}

/** Linear-time KMP substring search over Unicode scalar arrays. */
function findAllExact(haystack: readonly string[], needle: readonly string[]): number[] {
  const n = haystack.length
  const m = needle.length
  if (m === 0 || m > n) return []

  const lps = Array.from<number>({ length: m }).fill(0)
  let len = 0
  let i = 1
  while (i < m) {
    if (needle[i] === needle[len]) {
      len += 1
      lps[i] = len
      i += 1
    } else if (len !== 0) {
      len = lps[len - 1]
    } else {
      lps[i] = 0
      i += 1
    }
  }

  const hits: number[] = []
  let hi = 0
  let ni = 0
  while (hi < n) {
    if (haystack[hi] === needle[ni]) {
      hi += 1
      ni += 1
      if (ni === m) {
        hits.push(hi - m)
        ni = lps[ni - 1]
      }
    } else if (ni !== 0) {
      ni = lps[ni - 1]
    } else {
      hi += 1
    }
  }
  return hits
}

function commonSuffixScore(before: readonly string[], prefix: readonly string[]): number {
  let bEnd = before.length
  while (bEnd > 0 && before[bEnd - 1] === ' ') bEnd -= 1
  if (prefix.length === 0 || bEnd === 0) return 0
  const maxCheck = Math.min(prefix.length, bEnd, ANCHOR_CONTEXT_WINDOW_CHARS)
  let matched = 0
  while (matched < maxCheck && before[bEnd - 1 - matched] === prefix[prefix.length - 1 - matched]) {
    matched += 1
  }
  const denom = Math.min(prefix.length, ANCHOR_CONTEXT_WINDOW_CHARS)
  return Math.floor((matched * 150) / denom)
}

function commonPrefixScore(after: readonly string[], suffix: readonly string[]): number {
  let aStart = 0
  while (aStart < after.length && after[aStart] === ' ') aStart += 1
  const aLen = after.length - aStart
  if (suffix.length === 0 || aLen === 0) return 0
  const maxCheck = Math.min(suffix.length, aLen, ANCHOR_CONTEXT_WINDOW_CHARS)
  let matched = 0
  while (matched < maxCheck && after[aStart + matched] === suffix[matched]) {
    matched += 1
  }
  const denom = Math.min(suffix.length, ANCHOR_CONTEXT_WINDOW_CHARS)
  return Math.floor((matched * 150) / denom)
}

function unionRectCenter(rects: readonly PdfHighlightRect[]): readonly [number, number] | null {
  if (rects.length === 0) return null
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const r of rects) {
    if (r.x < minX) minX = r.x
    if (r.y < minY) minY = r.y
    if (r.x + r.width > maxX) maxX = r.x + r.width
    if (r.y + r.height > maxY) maxY = r.y + r.height
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2]
}

function rectProximityBonus(
  queryRects: readonly PdfHighlightRect[],
  candidateRects: readonly PdfHighlightRect[]
): number {
  const qc = unionRectCenter(queryRects)
  const cc = unionRectCenter(candidateRects)
  if (!qc || !cc) return 0
  const dx = qc[0] - cc[0]
  const dy = qc[1] - cc[1]
  const dist = Math.hypot(dx, dy)
  return Math.round(200 / (1 + 20 * dist))
}

function overlappingRects(
  spans: readonly PdfPageTextSpan[] | undefined,
  charStart: number,
  charEnd: number
): PdfHighlightRect[] {
  if (!spans || spans.length === 0) return []
  const result: PdfHighlightRect[] = []
  for (const span of spans) {
    if (span.charEnd > charStart && span.charStart < charEnd) {
      result.push(span.rect)
    }
  }
  return result
}

function buildExcerpt(origChars: readonly string[], charStart: number, charEnd: number): string {
  const from = Math.max(0, charStart - 24)
  const to = Math.min(origChars.length, charEnd + 24)
  return origChars.slice(from, to).join('').replace(/\s+/g, ' ').trim()
}

interface TokenPos {
  readonly word: string
  readonly start: number
  readonly end: number
}

function tokenizeNormalized(text: string): TokenPos[] {
  const chars = Array.from(text)
  const tokens: TokenPos[] = []
  let i = 0
  while (i < chars.length) {
    while (i < chars.length && chars[i] === ' ') i += 1
    if (i >= chars.length) break
    const start = i
    while (i < chars.length && chars[i] !== ' ') i += 1
    tokens.push({ word: chars.slice(start, i).join(''), start, end: i })
  }
  return tokens
}

function findFuzzyMatches(
  pageNorm: string,
  needleTokens: readonly TokenPos[]
): Array<{ start: number; end: number; similarity: number }> {
  const m = needleTokens.length
  if (m < 2) return []
  const hayTokens = tokenizeNormalized(pageNorm)
  const n = hayTokens.length
  if (n === 0) return []

  const need = new Map<string, number>()
  for (const token of needleTokens) {
    need.set(token.word, (need.get(token.word) ?? 0) + 1)
  }
  const startWords = new Set(needleTokens.slice(0, Math.min(3, m)).map((t) => t.word))
  const windowTokens = Math.min(n, m + 2)
  const minMatched = Math.floor((4 * m + 4) / 5)
  const verifyBudget = 4 * (n + m) + 64
  let verifySteps = 0

  const have = new Map<string, number>()
  let overlap = 0
  let winL = 0
  let winR = 0
  const hits: Array<{ start: number; end: number; similarity: number }> = []

  let i = 0
  while (i < n) {
    const targetR = Math.min(n, i + windowTokens)
    while (winR < targetR) {
      const w = hayTokens[winR].word
      const req = need.get(w)
      if (req !== undefined) {
        const cur = have.get(w) ?? 0
        if (cur < req) overlap += 1
        have.set(w, cur + 1)
      }
      winR += 1
    }
    while (winL < i) {
      const w = hayTokens[winL].word
      const req = need.get(w)
      if (req !== undefined) {
        const cur = have.get(w) ?? 0
        if (cur > 0) {
          if (cur <= req) overlap -= 1
          have.set(w, cur - 1)
        }
      }
      winL += 1
    }

    if (overlap < minMatched || !startWords.has(hayTokens[i].word) || verifySteps >= verifyBudget) {
      i += 1
      continue
    }

    let matched = 0
    let needleIdx = 0
    let lastMatchedIdx = i
    for (let j = i; j < targetR && needleIdx < m; j += 1) {
      verifySteps += 1
      const tokenWord = hayTokens[j].word
      let foundAt = -1
      for (let k = needleIdx; k < Math.min(m, needleIdx + 3); k += 1) {
        if (needleTokens[k].word === tokenWord) {
          foundAt = k
          break
        }
      }
      if (foundAt !== -1) {
        matched += 1
        needleIdx = foundAt + 1
        lastMatchedIdx = j
      }
    }
    const similarity = Math.floor((matched * 1000) / m)
    if (similarity >= 800) {
      hits.push({
        start: hayTokens[i].start,
        end: hayTokens[lastMatchedIdx].end,
        similarity
      })
      i = lastMatchedIdx + 1
    } else {
      i += 1
    }
  }
  return hits
}

export function matchPdfHighlightAnchor(
  query: PdfAnchorQuery,
  pages: readonly PdfPageTextInput[]
): PdfAnchorMatchResult {
  if (query.kind === 'area' || !query.quote || query.quote.trim().length === 0) {
    const hasPage = pages.some((p) => p.page === query.targetPage)
    if (hasPage && query.rects.length > 0) {
      const best: PdfAnchorCandidate = {
        page: query.targetPage,
        charStart: 0,
        charEnd: 0,
        score: 1000,
        excerpt: '',
        rects: [...query.rects]
      }
      return { state: 'anchored', matchedPage: query.targetPage, best, candidates: [best] }
    }
    return { state: 'unplaced', matchedPage: null, best: null, candidates: [] }
  }

  const normQuote = normalizeAnchorText(query.quote)
  const needleChars = Array.from(normQuote.text)
  if (needleChars.length === 0) {
    return { state: 'unplaced', matchedPage: null, best: null, candidates: [] }
  }
  const prefixChars = query.prefix ? Array.from(normalizeAnchorText(query.prefix).text) : []
  const suffixChars = query.suffix ? Array.from(normalizeAnchorText(query.suffix).text) : []

  const candidates: PdfAnchorCandidate[] = []

  for (const pageInput of pages) {
    if (utf8ByteLength(pageInput.text) > MAX_ANCHOR_PAGE_TEXT_BYTES) continue
    const normPage = normalizeAnchorText(pageInput.text)
    const hayChars = Array.from(normPage.text)
    const origChars = Array.from(pageInput.text)
    const exactStarts = findAllExact(hayChars, needleChars)

    for (const start of exactStarts) {
      const end = start + needleChars.length
      const origStart = normPage.startMap[start]
      const origEnd = normPage.endMap[end - 1]
      const before = hayChars.slice(Math.max(0, start - ANCHOR_CONTEXT_WINDOW_CHARS - 1), start)
      const after = hayChars.slice(
        end,
        Math.min(hayChars.length, end + ANCHOR_CONTEXT_WINDOW_CHARS + 1)
      )
      const candRects = overlappingRects(pageInput.spans, origStart, origEnd)

      let score = 600
      score += commonSuffixScore(before, prefixChars)
      score += commonPrefixScore(after, suffixChars)
      if (pageInput.page === query.targetPage) {
        score += 40
        score += rectProximityBonus(query.rects, candRects)
      } else if (Math.abs(pageInput.page - query.targetPage) === 1) {
        score += 20
      }

      candidates.push({
        page: pageInput.page,
        charStart: origStart,
        charEnd: origEnd,
        score: Math.min(1000, score),
        excerpt: buildExcerpt(origChars, origStart, origEnd),
        rects: candRects
      })
    }
  }

  if (candidates.length === 0) {
    const needleTokens = tokenizeNormalized(normQuote.text)
    for (const pageInput of pages) {
      if (utf8ByteLength(pageInput.text) > MAX_ANCHOR_PAGE_TEXT_BYTES) continue
      const normPage = normalizeAnchorText(pageInput.text)
      const hayChars = Array.from(normPage.text)
      const origChars = Array.from(pageInput.text)
      for (const fuzzy of findFuzzyMatches(normPage.text, needleTokens)) {
        const origStart = normPage.startMap[fuzzy.start]
        const origEnd = normPage.endMap[fuzzy.end - 1]
        const before = hayChars.slice(
          Math.max(0, fuzzy.start - ANCHOR_CONTEXT_WINDOW_CHARS - 1),
          fuzzy.start
        )
        const after = hayChars.slice(
          fuzzy.end,
          Math.min(hayChars.length, fuzzy.end + ANCHOR_CONTEXT_WINDOW_CHARS + 1)
        )
        const candRects = overlappingRects(pageInput.spans, origStart, origEnd)

        let score = 450 + Math.floor(((fuzzy.similarity - 800) * 150) / 200)
        score += commonSuffixScore(before, prefixChars)
        score += commonPrefixScore(after, suffixChars)
        if (pageInput.page === query.targetPage) {
          score += 40
          score += rectProximityBonus(query.rects, candRects)
        } else if (Math.abs(pageInput.page - query.targetPage) === 1) {
          score += 20
        }

        candidates.push({
          page: pageInput.page,
          charStart: origStart,
          charEnd: origEnd,
          score: Math.min(1000, score),
          excerpt: buildExcerpt(origChars, origStart, origEnd),
          rects: candRects
        })
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.page !== b.page) return a.page - b.page
    return a.charStart - b.charStart
  })

  const bounded = candidates.slice(0, MAX_ANCHOR_CANDIDATES)
  if (bounded.length === 0) {
    return { state: 'unplaced', matchedPage: null, best: null, candidates: [] }
  }
  if (bounded.length === 1) {
    return {
      state: 'anchored',
      matchedPage: bounded[0].page,
      best: bounded[0],
      candidates: bounded
    }
  }
  if (bounded[0].score >= bounded[1].score + ANCHOR_AMBIGUITY_MARGIN) {
    return {
      state: 'anchored',
      matchedPage: bounded[0].page,
      best: bounded[0],
      candidates: bounded
    }
  }
  return {
    state: 'ambiguous',
    matchedPage: null,
    best: null,
    candidates: bounded
  }
}
