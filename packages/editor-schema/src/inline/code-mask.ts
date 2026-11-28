import { maskMarkdownCode } from '@memry/shared/markdown-code'
import { endsParagraphBefore } from '../blocks/block-starts'
import { scanRawHtml } from './raw-html'

/**
 * `maskMarkdownCode` for a scan that has to read code as BlockNote's parser
 * does, which differs from CommonMark in two ways.
 *
 * A fence opens on any line of up to three spaces and a run of backticks or
 * tildes, ``` ```a`b ``` included: `tokenize` takes the rest of the line as the
 * language. CommonMark opens no backtick fence on a line whose info string
 * holds a backtick, so `maskMarkdownCode` read it as text, and read the fence's
 * own closer as an opener that ran to the end of the note. The line opens a
 * fence at the start of a block, or flush left, the one place a paragraph stops
 * for it. The fence takes every line to its closer, or to the end of the list
 * item it sits in.
 *
 * A code span is closed by the first run of its length anywhere later in its
 * text, a line break included, so `` `[](u\nv)` `` is code the scan must not
 * touch, where `maskMarkdownCode` matches a span within one line. The text is
 * what `tokenize` hands the inline parser as one block: a paragraph, up to a
 * blank line or the line a block starts on (`endsParagraphBefore`), or the
 * lines of a quote and the lazy lines after them. A heading, a list item, a
 * table row and a setext heading are one line. In a text each run of backticks
 * takes the first later run of its length, or of the shorter length the parser
 * retries with, as `parseInlineCode` does, and the text between them, line
 * breaks kept, becomes blanks. A backslash before the run's first backtick
 * escapes it. One pass over the runs, a pointer for each length.
 *
 * The runs are read as the note has them, not as a pass over each line leaves
 * them: a line that closed a span of its own took a run the parser pairs with
 * one on another line, and the two readings split ``` ``[](u\nv)\<b>```a`b ```.
 * `maskMarkdownCode` still reads what is left, indented code among it.
 */
export function maskCodeAcrossLines(markdown: string): string {
  const lines = markdown.split('\n')
  const fenceLines = new Set<number>()
  const texts: Array<[number, number]> = []
  /** The fence being read, and the list item whose lines it sits in: it ends where they do. */
  let fence: { char: string; length: number; item: Item | null } | null = null
  let text: { from: number; to: number; quote: boolean } | null = null
  /** The list item the lines being read are in, if any. */
  let item: Item | null = null
  const flush = (): void => {
    if (text) texts.push([text.from, text.to])
    text = null
  }
  let offset = 0
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const start = offset
    const end = start + line.length
    offset += raw.length + 1
    if (line.trim() === '') {
      if (fence) fenceLines.add(index)
      else flush()
      continue
    }
    if (item && !belongsTo(item, line)) {
      // What the item held ends with it: a paragraph under it takes no line flush left.
      item = null
      flush()
    }
    if (fence?.item && !belongsTo(fence.item, line)) fence = null
    if (fence) {
      fenceLines.add(index)
      const found = FENCE.exec(line)
      if (
        found &&
        found[1][0] === fence.char &&
        found[1].length >= fence.length &&
        found[2].trim() === ''
      ) {
        fence = null
      }
      continue
    }
    const opener = FENCE.exec(line)
    if (opener && (text === null || /^[`~]/.test(line))) {
      flush()
      fenceLines.add(index)
      fence = {
        char: opener[1][0],
        length: opener[1].length,
        item: item && indentOf(line) >= item.content ? item : null
      }
      continue
    }
    const next = lines[index + 1]
    if (text) {
      // A fence indented one to three spaces is text here: a paragraph stops only for one at the line's start.
      const stops = FENCE.test(line) ? isUnderlined(next) : endsParagraphBefore(line, next)
      const ends = text.quote ? !QUOTE_LINE.test(line) && stops : stops
      if (!ends) {
        text.to = end
        continue
      }
      flush()
    }
    const head = RULE.test(line) ? null : ITEM_LINE.exec(line)
    if (head) {
      const task = head[4] as string | undefined
      // An item with nothing after its marker is read as if one blank followed it.
      const blanks = task === undefined && head[5] === '' ? 1 : head[3].length
      item = {
        indent: head[1].length,
        content: head[1].length + head[2].length + blanks + (task?.length ?? 0)
      }
      texts.push([start, end])
    } else if (QUOTE_LINE.test(line)) text = { from: start, to: end, quote: true }
    else if (RULE.test(line) || endsParagraphBefore(line, next)) texts.push([start, end])
    else text = { from: start, to: end, quote: false }
  }
  flush()
  const blanked =
    fenceLines.size === 0
      ? markdown
      : lines
          .map((line, index) => (fenceLines.has(index) ? line.replace(/[^\r]/g, ' ') : line))
          .join('\n')
  const fenced = withoutTagTicks(blanked)
  const spans: Array<[number, number]> = []
  if (fenced.includes('`')) for (const [from, to] of texts) spansIn(fenced, from, to, spans)
  let out = ''
  let last = 0
  for (const [start, end] of spans) {
    out += fenced.slice(last, start) + fenced.slice(start, end).replace(/[^\n]/g, SPAN_FILL)
    last = end
  }
  // `maskMarkdownCode` reads indented code and the rest of what a line holds. The fill is no
  // blank, which at a line's start would read as an indented code block; and a backtick left is
  // text, so it is no run for that pass to close on one past a span.
  return maskMarkdownCode((out + fenced.slice(last)).replaceAll('`', TICK))
    .replaceAll(SPAN_FILL, ' ')
    .replaceAll(TICK, '`')
}

/**
 * `text` with the backticks inside each tag the parse hides (`maskRawHtml`, which
 * runs after the masks that use this one) made text: a tag is read before a
 * backtick that follows it, so `<x a="`">` holds no run to close a span on.
 */
function withoutTagTicks(text: string): string {
  if (!text.includes('`') || !text.includes('<')) return text
  let out = ''
  let last = 0
  for (const { start, end } of scanRawHtml(text, true)) {
    out += text.slice(last, start) + text.slice(start, end).replaceAll('`', TICK)
    last = end
  }
  return out + text.slice(last)
}

/** `tokenize`'s fence opener and closer: the run, then the info string. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const QUOTE_LINE = /^\s{0,3}>/
/** A list item's line: its indent, marker, the blanks after it, a task box and what follows. */
const ITEM_LINE = /^(\s*)([-*+]|\d+[.)])(\s+)(?!\s)(\[[ xX]\] )?(.*)$/
/** `tokenize`'s thematic break, a dashed one included, which `endsParagraphBefore` leaves to a setext underline. */
const RULE = /^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/
const SPAN_FILL = '\u0000'
const TICK = '\u0001'

/** Whether `line` underlines the one above it as a setext heading. */
const isUnderlined = (line: string | undefined): boolean =>
  line !== undefined && /^[=-]+\s*$/.test(line)

/** The column a list item's own lines start at, and the one its marker is at. */
interface Item {
  indent: number
  content: number
}

const indentOf = (line: string): number => line.length - line.trimStart().length

/** Whether `line` is one of the lines `tokenize` takes into `item`: indented to its text, or a nested item. */
function belongsTo(item: Item, line: string): boolean {
  const indent = indentOf(line)
  return indent >= item.content || (indent > item.indent && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line))
}

/** The spans of `code[from, to)`, pushed in order. */
function spansIn(code: string, from: number, to: number, spans: Array<[number, number]>): void {
  const runs: Array<{ start: number; length: number }> = []
  for (const run of code.slice(from, to).matchAll(/`+/g)) {
    runs.push({ start: from + run.index, length: run[0].length })
  }
  if (runs.length < 2) return
  const byLength = new Map<number, number[]>()
  runs.forEach((run, index) => {
    const same = byLength.get(run.length)
    if (same) same.push(index)
    else byLength.set(run.length, [index])
  })
  const pointer = new Map<number, number>()
  /** The first run of `width` backticks after run `k`, as an index into `runs`. */
  const closerOf = (width: number, k: number): number | undefined => {
    const same = byLength.get(width)
    if (!same) return undefined
    let at = pointer.get(width) ?? 0
    while (at < same.length && same[at] <= k) at++
    pointer.set(width, at)
    return at === same.length ? undefined : same[at]
  }
  for (let k = 0; k < runs.length; k++) {
    let { start, length } = runs[k]
    if (isEscaped(code, start)) {
      start++
      length--
      if (length === 0) continue
    }
    // With no closer of its length the parser retries from each later
    // backtick of the run against the shorter run left.
    for (let width = length; width >= 1; width--) {
      const closer = closerOf(width, k)
      if (closer === undefined) continue
      const close = runs[closer]
      spans.push([start + length - width, close.start + close.length])
      k = closer
      break
    }
  }
}

/** Whether an odd number of backslashes sits right before `at`. */
function isEscaped(text: string, at: number): boolean {
  let slashes = 0
  while (at - slashes > 0 && text[at - slashes - 1] === '\\') slashes++
  return slashes % 2 === 1
}
