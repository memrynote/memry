/**
 * The code spans BlockNote's inline parser reads in one text, found as it finds
 * them: left to right, one token at a time.
 *
 * At each character the parser tries an escape, a code span, an image, a link,
 * a strike, a bold run and an italic run, in that order, and the first that
 * closes takes everything up to its closer. A run's text and a link's label are
 * then parsed on their own, so a backtick inside one pairs only with a backtick
 * in the same text, and a backtick before one, in a span that opened first,
 * never reaches it. A link's address is read as written. So the backtick in
 * ``` ~~a ` b~~ c ` d ``` opens no span: the strike took it first, and its text
 * holds no other backtick.
 *
 * Run from each opener, `findClosingBracket`, `findClosingParen` and
 * `parseDelimited` scan to the end of the text when no closer matches, which
 * costs a scan per opener in a text of unclosed ones. Each steps over a
 * backslash and the character after it, so from any position after a character
 * that is no backslash it pairs what a single pass from the start of the text
 * pairs. One pass per text answers every opener in it, as the core's seed
 * answers them (`crates/memry-core/src/crdt/markdown_seed/closers.rs`).
 */

/** What a backslash escapes in `parseInline`, besides a line break. */
const ESCAPABLE = '\\`*_{}[]()#+-.!~|>'
/** How deep runs and labels nest before the scan stops reading inside them: `markdown_seed/nesting.rs`. */
const MAX_NESTING = 100
const WORD = /\w/
/** The lengths of a delimiter run `parseInline` tries, longest first. */
const RUN_LENGTHS = [3, 2, 1]

type Span = [number, number]

/** The forward scans of one text, `text[from, to)`, each answered from one pass over it. */
class Closers {
  /** Whether each character is the second of a backslash pair, by offset from `from`. */
  private escaped: Uint8Array | null = null
  /** By opening character: the closer that brings each opener's depth back to zero. */
  private readonly pairs = new Map<string, Int32Array>()
  /** By delimiter character and length: the first closer at or after each offset, -1 when none. */
  private readonly delimiters = new Map<string, Int32Array>()

  // Assigned in the body, not as parameter properties: Node's type stripping rejects those.
  private readonly text: string
  private readonly from: number
  private readonly to: number

  constructor(text: string, from: number, to: number) {
    this.text = text
    this.from = from
    this.to = to
  }

  private escapes(): Uint8Array {
    if (this.escaped) return this.escaped
    const { text, from, to } = this
    const escaped = new Uint8Array(to - from)
    for (let at = from; at < to;) {
      if (text[at] === '\\' && at + 1 < to) {
        escaped[at + 1 - from] = 1
        at += 2
      } else at++
    }
    this.escaped = escaped
    return escaped
  }

  /** `findClosingBracket` or `findClosingParen` from the `open` at `at`, or -1. */
  closing(at: number, open: string, close: string): number {
    let pairs = this.pairs.get(open)
    if (!pairs) {
      const { text, from, to } = this
      const escaped = this.escapes()
      pairs = new Int32Array(to - from).fill(-1)
      const stack: number[] = []
      for (let i = from; i < to; i++) {
        if (escaped[i - from] === 1) continue
        if (text[i] === open) stack.push(i)
        else if (text[i] === close && stack.length > 0) pairs[stack.pop()! - from] = i
      }
      this.pairs.set(open, pairs)
    }
    return pairs[at - this.from]
  }

  /**
   * The closer `parseDelimited` finds for the `len` copies of `char` at `at`: the
   * first run of them past the one right after the opener, not after a space or
   * a tab, and for one character not part of a longer run. -1 when there is none.
   */
  delimiter(at: number, char: string, len: number): number {
    const key = `${char}${len}`
    let next = this.delimiters.get(key)
    if (!next) {
      const { from, to } = this
      const escaped = this.escapes()
      next = new Int32Array(to - from + 1).fill(-1)
      for (let j = to - 1; j >= from; j--) {
        next[j - from] = this.closes(j, char, len, escaped) ? j : next[j + 1 - from]
      }
      this.delimiters.set(key, next)
    }
    return next[at + len + 1 - this.from]
  }

  private closes(j: number, char: string, len: number, escaped: Uint8Array): boolean {
    const { text, from, to } = this
    if (j <= from || j + len > to || escaped[j - from] === 1) return false
    for (let k = 0; k < len; k++) if (text[j + k] !== char) return false
    const before = text[j - 1]
    if (before === ' ' || before === '\t') return false
    if (len > 1) return true
    const partOfRun =
      (before === char && !(j - from >= 2 && text[j - 2] === '\\')) ||
      (j + len < to && text[j + len] === char)
    return !partOfRun
  }
}

/** The maximal runs of backticks in `text[from, to)`: their starts, by length, in order. */
function backtickRuns(text: string, from: number, to: number): Map<number, number[]> {
  const byLength = new Map<number, number[]>()
  for (let at = text.indexOf('`', from); at !== -1 && at < to;) {
    let end = at + 1
    while (end < to && text[end] === '`') end++
    const same = byLength.get(end - at)
    if (same) same.push(at)
    else byLength.set(end - at, [at])
    at = text.indexOf('`', end)
  }
  return byLength
}

class SpanScan {
  private readonly text: string
  private readonly runs: Map<number, number[]>
  private readonly spans: Span[]

  constructor(text: string, runs: Map<number, number[]>, spans: Span[]) {
    this.text = text
    this.runs = runs
    this.spans = spans
  }

  /** The start of the first run of exactly `width` backticks at or after `from` that ends by `to`, or -1. */
  private closerOf(width: number, from: number, to: number): number {
    const starts = this.runs.get(width)
    if (!starts) return -1
    let low = 0
    let high = starts.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (starts[mid] < from) low = mid + 1
      else high = mid
    }
    return low < starts.length && starts[low] + width <= to ? starts[low] : -1
  }

  /**
   * `parseInlineCode` from the backtick at `at`: the run closes on the next run of
   * exactly its length; with none, the parser retries from each later backtick of
   * the run against the shorter run left. Pushes the span and returns where it ends,
   * or returns the end of the run, which is then text.
   */
  private code(at: number, to: number): number {
    let end = at + 1
    while (end < to && this.text[end] === '`') end++
    for (let width = end - at; width >= 1; width--) {
      const close = this.closerOf(width, end, to)
      if (close === -1) continue
      this.spans.push([end - width, close + width])
      return close + width
    }
    return end
  }

  /** `tryImage` or `tryLink` at `at` (the `[`): where it ends, with the label read as text, or -1. */
  private bracketed(
    closers: Closers,
    at: number,
    to: number,
    depth: number,
    image: boolean
  ): number {
    const labelEnd = closers.closing(at, '[', ']')
    if (labelEnd === -1 || labelEnd + 1 >= to || this.text[labelEnd + 1] !== '(') return -1
    const end = closers.closing(labelEnd + 1, '(', ')')
    if (end === -1) return -1
    // An image's alt is read as written; a link's label is text of its own.
    if (!image && depth < MAX_NESTING) this.scan(at + 1, labelEnd, depth + 1)
    return end + 1
  }

  /** `parseDelimited` for the `len` copies of the character at `at`: where it ends, or -1. */
  private delimited(closers: Closers, at: number, len: number, to: number, depth: number): number {
    const open = at + len
    if (open >= to || this.text[open] === ' ' || this.text[open] === '\t') return -1
    const close = closers.delimiter(at, this.text[at], len)
    if (close === -1) return -1
    if (depth < MAX_NESTING) this.scan(open, close, depth + 1)
    return close + len
  }

  /** Whether `len` copies of the character at `at` stand there, within `to`. */
  private run(at: number, len: number, to: number): boolean {
    if (at + len > to) return false
    for (let k = 1; k < len; k++) if (this.text[at + k] !== this.text[at]) return false
    return true
  }

  /** `isIntraword`: a word character each side of the run, inside this text. */
  private intraword(at: number, len: number, from: number, to: number): boolean {
    return (
      at > from && at + len < to && WORD.test(this.text[at - 1]) && WORD.test(this.text[at + len])
    )
  }

  /** The spans of `text[from, to)`, read as `parseInline` reads a text of its own. */
  scan(from: number, to: number, depth: number): void {
    const { text } = this
    const closers = new Closers(text, from, to)
    let at = from
    while (at < to) {
      const ch = text[at]
      let end = -1
      if (ch === '\\') {
        const next = text[at + 1]
        if (at + 1 < to && (next === '\n' || ESCAPABLE.includes(next))) end = at + 2
      } else if (ch === '`') end = this.code(at, to)
      else if (ch === '!' && text[at + 1] === '[' && at + 1 < to)
        end = this.bracketed(closers, at + 1, to, depth, true)
      else if (ch === '[') end = this.bracketed(closers, at, to, depth, false)
      else if (ch === '~') {
        if (this.run(at, 2, to)) end = this.delimited(closers, at, 2, to, depth)
      } else if (ch === '*' || ch === '_') {
        for (const len of RUN_LENGTHS) {
          if (!this.run(at, len, to) || (ch === '_' && this.intraword(at, len, from, to))) continue
          end = this.delimited(closers, at, len, to, depth)
          if (end !== -1) break
        }
      }
      at = end === -1 ? at + 1 : end
    }
  }
}

/** The code spans of `text[from, to)`, read left to right as BlockNote's parser reads them, pushed in order. */
export function codeSpansIn(text: string, from: number, to: number, spans: Span[]): void {
  const runs = backtickRuns(text, from, to)
  if (runs.size > 0) new SpanScan(text, runs, spans).scan(from, to, 0)
}
