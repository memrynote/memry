/** Turns markdown bodies into the plain lines the search palette shows. */

const MATCH_RADIUS = 48

const RE_IMAGE = /!\[[^\]]*\]\([^)]*\)/g
const RE_WIKILINK_ALIAS = /\[\[([^\]|]+)\|([^\]]+)\]\]/g
const RE_WIKILINK = /\[\[([^\]]+)\]\]/g
const RE_LINK = /\[([^\]]*)\]\([^)]*\)/g
const RE_BLOCK_PREFIX = /^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/
const RE_EMPH_DELIM = /(\*\*|__|~~|`)/g
const RE_EMPH_OPEN = /(^|\s)[*_](\S)/g
const RE_EMPH_CLOSE = /(\S)[*_](\s|$)/g
const RE_INLINE_MARKUP = /[*_[~`<]/

function stripFrontmatter(markdown: string): string {
  if (!markdown.startsWith('---\n')) return markdown
  const end = markdown.indexOf('\n---', 4)
  if (end === -1) return markdown
  const after = end + 4
  if (after === markdown.length) return ''
  return markdown.charCodeAt(after) === 10 ? markdown.slice(after + 1) : markdown.slice(after)
}

function mayHaveBlockPrefix(s: string): boolean {
  const limit = s.length < 4 ? s.length : 4
  for (let i = 0; i < limit; i++) {
    const c = s.charCodeAt(i)
    if (c === 32 || (c >= 9 && c <= 13)) continue
    if (c >= 128) return true
    return c === 35 || c === 62 || c === 45 || c === 42 || c === 43 || (c >= 48 && c <= 57)
  }
  return false
}

function isFenceLine(raw: string): boolean {
  let i = 0
  while (i < raw.length) {
    const c = raw.charCodeAt(i)
    if (c === 32 || (c >= 9 && c <= 13)) {
      i++
      continue
    }
    if (c >= 128) {
      const trimmed = raw.trimStart()
      return trimmed.startsWith('```') || trimmed.startsWith('~~~')
    }
    return (c === 96 && raw.startsWith('```', i)) || (c === 126 && raw.startsWith('~~~', i))
  }
  return false
}

function stripHtmlTags(s: string): string {
  let result = ''
  let cursor = 0
  while (cursor < s.length) {
    const open = s.indexOf('<', cursor)
    if (open === -1) {
      result += s.slice(cursor)
      break
    }
    const close = s.indexOf('>', open + 1)
    if (close === -1) {
      result += s.slice(cursor)
      break
    }
    if (close === open + 1) {
      result += s.slice(cursor, close + 1)
      cursor = close + 1
      continue
    }
    result += s.slice(cursor, open)
    cursor = close + 1
  }
  return result
}

function plainLine(line: string): string {
  let s = line
  if (s.includes('[')) {
    if (s.includes('![')) s = s.replace(RE_IMAGE, '')
    if (s.includes('[[')) {
      if (s.includes('|')) s = s.replace(RE_WIKILINK_ALIAS, '$2')
      s = s.replace(RE_WIKILINK, '$1')
    }
    if (s.includes('](')) s = s.replace(RE_LINK, '$1')
  }
  if (mayHaveBlockPrefix(s)) {
    s = s.replace(RE_BLOCK_PREFIX, '')
  }
  const hasStarOrUnder = s.includes('*') || s.includes('_')
  if (hasStarOrUnder || s.includes('~') || s.includes('`')) {
    s = s.replace(RE_EMPH_DELIM, '')
    if (hasStarOrUnder && (s.includes('*') || s.includes('_'))) {
      s = s.replace(RE_EMPH_OPEN, '$1$2').replace(RE_EMPH_CLOSE, '$1$2')
    }
  }
  if (s.includes('<') && s.includes('>')) {
    s = stripHtmlTags(s)
  }
  return s.trim()
}

function isSurvivingLetter(c: number): boolean {
  // ASCII letters other than x/X, which can be consumed inside `- [x] ` task prefixes.
  return (c >= 65 && c <= 90 && c !== 88) || (c >= 97 && c <= 122 && c !== 120)
}

/**
 * Sound fast check for whether `plainLine(raw)` is guaranteed non-empty without
 * running markdown regexes. Returns `null` when `plainLine(raw)` must be evaluated.
 */
function isNonEmptyPlainLine(raw: string): boolean | null {
  if (raw.length === 0) return false
  let i = 0
  for (; i < raw.length; i++) {
    const c = raw.charCodeAt(i)
    if (c === 91 || c === 60) break
    if (isSurvivingLetter(c)) return true
  }
  if (i === raw.length) {
    if (!mayHaveBlockPrefix(raw) && !RE_INLINE_MARKUP.test(raw)) {
      return raw.trim().length > 0
    }
    return null
  }
  for (let j = raw.length - 1; j > i; j--) {
    const c = raw.charCodeAt(j)
    if (c === 93 || c === 41 || c === 62) break
    if (isSurvivingLetter(c)) return true
  }
  return null
}

function containsSubsequenceFrom(haystack: string, needle: string, from: number): boolean {
  let pos = from
  for (let i = 1; i < needle.length; i++) {
    const found = haystack.indexOf(needle[i], pos)
    if (found === -1) return false
    pos = found + 1
  }
  return true
}

function bodyLines(markdown: string, keepCode: boolean): string[] {
  const body = stripFrontmatter(markdown)
  const lines: string[] = []
  let inFence = false
  for (const raw of body.split('\n')) {
    if (isFenceLine(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence && !keepCode) continue
    const line = plainLine(raw)
    if (line) lines.push(line)
  }
  return lines
}

/** Body lines with frontmatter, code fences, and markdown syntax removed. */
export function plainLines(markdown: string): string[] {
  return bodyLines(markdown, false)
}

export interface Occurrence {
  /** Index into `Occurrences.lines`. */
  line: number
  start: number
}

export interface Occurrences {
  /**
   * Plain body lines indexed by document line order. Populated at every hit line
   * and its immediate prev/next non-empty neighbors; non-neighbor entries may be
   * `''` placeholders (and `[]` when `hits` is empty). Use `plainLines` when you
   * need every stripped line of a note.
   */
  lines: string[]
  /** Every hit in document order, so `hits[n]` is what the find bar calls match n. */
  hits: Occurrence[]
}

/**
 * Where `query` occurs in a note body, counted the way the find bar will count
 * it once the note is open. Code stays in: the editor renders it, so the find
 * bar matches inside it and an index that skipped it would land on the wrong hit.
 */
export function findOccurrences(markdown: string, query: string): Occurrences {
  const needle = query.trim()
  if (!needle) return { lines: [], hits: [] }

  const lowerNeedle = needle.toLowerCase()
  const body = stripFrontmatter(markdown)
  const lowerBody = body.toLowerCase()

  const firstDirect = lowerBody.indexOf(lowerNeedle)
  const hasMarkupInBody = RE_INLINE_MARKUP.test(body)
  const hasSigma = body.includes('\u03A3')

  if (firstDirect === -1) {
    if (!hasMarkupInBody) return { lines: [], hits: [] }
    if (lowerNeedle.length === 1 && lowerNeedle !== 'σ' && lowerNeedle !== 'ς') {
      return { lines: [], hits: [] }
    }
    if (!hasSigma) {
      for (let i = 0; i < lowerNeedle.length; i++) {
        if (lowerBody.indexOf(lowerNeedle[i]) === -1) return { lines: [], hits: [] }
      }
    }
  }

  const rawLines = body.split('\n')
  const lowerLines = lowerBody.split('\n')
  const firstChar = lowerNeedle[0]
  const checkBridged = hasMarkupInBody && (lowerNeedle.length > 1 || hasSigma)

  const lines: string[] = []
  const nonEmptyRawIndices: number[] = []
  const hitLineIndices: number[] = []
  const hits: Occurrence[] = []

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]
    if (raw.length === 0 || isFenceLine(raw)) continue
    const rawLower = lowerLines[i]

    let candidate = rawLower.indexOf(lowerNeedle) !== -1
    if (!candidate && checkBridged) {
      if (hasSigma && raw.includes('\u03A3')) {
        candidate = RE_INLINE_MARKUP.test(raw)
      } else {
        const firstAt = rawLower.indexOf(firstChar)
        if (
          firstAt !== -1 &&
          containsSubsequenceFrom(rawLower, lowerNeedle, firstAt + 1) &&
          RE_INLINE_MARKUP.test(raw)
        ) {
          candidate = true
        }
      }
    }

    if (candidate) {
      const text = plainLine(raw)
      if (!text) continue
      const lineIdx = lines.length
      lines.push(text)
      nonEmptyRawIndices.push(i)

      const textLower = text.toLowerCase()
      let at = textLower.indexOf(lowerNeedle)
      if (at !== -1) {
        hitLineIndices.push(lineIdx)
        for (; at !== -1; at = textLower.indexOf(lowerNeedle, at + 1)) {
          hits.push({ line: lineIdx, start: at })
        }
      }
      continue
    }

    const fast = isNonEmptyPlainLine(raw)
    if (fast === true) {
      lines.push('')
      nonEmptyRawIndices.push(i)
    } else if (fast === null) {
      const text = plainLine(raw)
      if (text) {
        lines.push(text)
        nonEmptyRawIndices.push(i)
      }
    }
  }

  if (hits.length === 0) return { lines: [], hits: [] }

  // Populate immediate prev/next non-empty neighbors used by SearchPreview MatchContext.
  for (let k = 0; k < hitLineIndices.length; k++) {
    const lineIdx = hitLineIndices[k]
    if (lineIdx > 0 && lines[lineIdx - 1] === '') {
      lines[lineIdx - 1] = plainLine(rawLines[nonEmptyRawIndices[lineIdx - 1]])
    }
    if (lineIdx + 1 < lines.length && lines[lineIdx + 1] === '') {
      lines[lineIdx + 1] = plainLine(rawLines[nonEmptyRawIndices[lineIdx + 1]])
    }
  }

  return { lines, hits }
}

const SNIPPET_BEFORE = 20
const SNIPPET_AFTER = 60

/** A hit with the words around it, ready to render with the hit marked. */
export function occurrenceSnippet(
  lines: string[],
  hit: Occurrence,
  query: string
): { before: string; match: string; after: string } {
  const text = lines[hit.line]
  const end = hit.start + query.trim().length
  const from = Math.max(0, hit.start - SNIPPET_BEFORE)
  const to = Math.min(text.length, end + SNIPPET_AFTER)
  return {
    before: `${from > 0 ? '…' : ''}${text.slice(from, hit.start)}`,
    match: text.slice(hit.start, end),
    after: `${text.slice(end, to)}${to < text.length ? '…' : ''}`
  }
}

const normalized = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Opening text of a body, skipping a first line that only repeats the title. */
export function excerpt(lines: string[], max = 240, title?: string): string {
  const body =
    title && lines.length > 0 && normalized(lines[0]) === normalized(title) ? lines.slice(1) : lines
  const text = body.join(' ')
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/** Lines that contain a query term, each trimmed to a window around the first hit. */
export function matchLines(
  lines: string[],
  query: string,
  max = 3
): { lines: string[]; total: number } {
  const terms = queryTerms(query)
  if (terms.length === 0) return { lines: [], total: 0 }
  const hits: string[] = []
  let total = 0
  for (const line of lines) {
    const lower = line.toLowerCase()
    let at = Infinity
    for (let i = 0; i < terms.length; i++) {
      const idx = lower.indexOf(terms[i])
      if (idx !== -1 && idx < at) at = idx
    }
    if (!Number.isFinite(at)) continue
    total += 1
    if (hits.length >= max) continue
    const start = Math.max(0, at - MATCH_RADIUS)
    const end = Math.min(line.length, at + MATCH_RADIUS * 2)
    hits.push(`${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`)
  }
  return { lines: hits, total }
}
