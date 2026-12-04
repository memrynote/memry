import { maskMarkdownCode } from '@memry/shared/markdown-code'
import { endsParagraphBefore } from '../blocks/block-starts'
import { codeSpansIn } from './code-spans'
import { scanRawHtml } from './raw-html'

/**
 * `maskMarkdownCode` for a scan that has to read code as BlockNote's parser
 * does, which differs from CommonMark in two ways.
 *
 * A fence opens on any line of up to three spaces (past its content indent, in
 * a list item) and a run of backticks or tildes, ``` ```a`b ``` included:
 * `tokenize` takes the rest of the line as the language, which holds no link.
 * Anywhere else a fence line is text, and a link on it is a link. CommonMark opens no backtick fence on a line whose info string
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
 * table row and a setext heading are one line, and a heading's equals-sign
 * underline starts no block. The text is read left to right
 * as `parseInline` reads it (`code-spans.ts`): a backtick inside a strike, a
 * bold or an italic run, or a link, that opened before it, is that run's text
 * and not a span's opener. The text between the runs a span pairs, line breaks
 * kept, becomes blanks.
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
  let text: { from: number; to: number; quote: boolean; lazy: boolean } | null = null
  /** The list item the lines being read are in, if any. */
  let item: Item | null = null
  const flush = (): void => {
    if (text) texts.push([text.from, text.to])
    text = null
  }
  /** Whether the line being read is the underline of the heading above it, which starts no block. */
  let underline = false
  let offset = 0
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const start = offset
    const end = start + line.length
    offset += raw.length + 1
    if (underline) {
      underline = false
      continue
    }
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
      const found = FENCE.exec(inItem(fence.item, line))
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
    // `tokenize` reads an item's lines with its content's indent cut off.
    const own = inItem(item, line)
    const opener = FENCE.exec(own)
    const next = lines[index + 1]
    let opens = opener !== null && (text === null || /^[`~]/.test(own))
    if (opens) flush()
    else if (text) {
      // A fence indented one to three spaces is text here: a paragraph stops only for one at the line's start.
      const stops = opener ? isUnderlined(next) : endsParagraphBefore(line, next)
      // A quote line after a lazy line opens another quote, and a rule ends a lazy line (`tokenize`).
      const ends = text.quote
        ? QUOTE_LINE.test(line)
          ? text.lazy
          : stops || RULE.test(line)
        : stops
      if (!ends) {
        text.to = end
        if (text.quote && !QUOTE_LINE.test(line)) text.lazy = true
        continue
      }
      // The paragraph an indented fence ends by underlining it is over, and the fence opens its block.
      opens = opener !== null && !text.quote
      flush()
    }
    if (opens && opener) {
      fenceLines.add(index)
      fence = { char: opener[1][0], length: opener[1].length, item: own === line ? null : item }
      continue
    }
    // A marker with only blanks after it, two or more, ends in a hard break when a line follows:
    // the break's token takes the blanks `tokenize` needs after a marker, and the line is text.
    const bare = BARE_MARKER.test(line) && next !== undefined && next.trim() !== ''
    const head = RULE.test(line) || bare ? null : ITEM_LINE.exec(line)
    if (head) {
      const task = head[4] as string | undefined
      // An item with nothing after its marker is read as if one blank followed it.
      const blanks = task === undefined && head[5] === '' ? 1 : head[3].length
      item = {
        indent: head[1].length,
        content: head[1].length + head[2].length + blanks + (task?.length ?? 0)
      }
      texts.push([start, end])
    } else if (QUOTE_LINE.test(line)) text = { from: start, to: end, quote: true, lazy: false }
    else if (!bare && (RULE.test(line) || endsParagraphBefore(line, next))) {
      texts.push([start, end])
      // `tokenize` takes a line and the equals signs under it as one heading, so they start no paragraph.
      underline = !RULE.test(line) && !ATX_HEADING.test(line) && SETEXT_UNDERLINE.test(next ?? '')
    } else text = { from: start, to: end, quote: false, lazy: false }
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
  if (fenced.includes('`')) for (const [from, to] of texts) codeSpansIn(fenced, from, to, spans)
  let out = ''
  let last = 0
  for (const [start, end] of spans) {
    out += fenced.slice(last, start) + fenced.slice(start, end).replace(/[^\n]/g, SPAN_FILL)
    last = end
  }
  // `maskMarkdownCode` reads indented code and the rest of what a line holds. The fill is no
  // blank, which at a line's start would read as an indented code block; and a backtick or a tilde
  // left is text (this walk has blanked every fence), so it is no run for that pass to close on one
  // past a span, and a fence line indented in a paragraph opens no fence there. The mask keeps
  // each length, so a placeholder it left is the note's own character at that place, which a
  // control character the note holds is too.
  return maskMarkdownCode((out + fenced.slice(last)).replaceAll('`', TICK).replaceAll('~', TILDE))
    .replaceAll(SPAN_FILL, ' ')
    .replace(PLACEHOLDERS, (_placeholder, at: number) => blanked[at])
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
/** `tokenize`'s ATX heading, which it reads before a setext one. */
const ATX_HEADING = /^#{1,6}\s+./
/** `tokenize`'s setext heading underline: it takes `=` signs only, a dashed one is a rule. */
const SETEXT_UNDERLINE = /^=+\s*$/
/** A list item's line: its indent, marker, the blanks after it, a task box and what follows. */
const ITEM_LINE = /^(\s*)([-*+]|\d+[.)])(\s+)(?!\s)(\[[ xX]\] )?(.*)$/
const BARE_MARKER = /^\s*(?:[-*+]|\d+[.)])[ \t]{2,}$/
/** `tokenize`'s thematic break, a dashed one included, which `endsParagraphBefore` leaves to a setext underline. */
const RULE = /^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/
const SPAN_FILL = '\u0000'
const TICK = '\u0001'
const TILDE = '\u0002'
const PLACEHOLDERS = new RegExp(`[${TICK}${TILDE}]`, 'g')

/** Whether `line` underlines the one above it as a setext heading. */
const isUnderlined = (line: string | undefined): boolean =>
  line !== undefined && /^[=-]+\s*$/.test(line)

/** The column a list item's own lines start at, and the one its marker is at. */
interface Item {
  indent: number
  content: number
}

const indentOf = (line: string): number => line.length - line.trimStart().length

/** `line` as `tokenize` reads it in `item`: past the item's content indent, when it reaches it. */
const inItem = (item: Item | null, line: string): string =>
  item && indentOf(line) >= item.content ? line.slice(item.content) : line

/** Whether `line` is one of the lines `tokenize` takes into `item`: indented to its text, or a nested item. */
function belongsTo(item: Item, line: string): boolean {
  const indent = indentOf(line)
  return indent >= item.content || (indent > item.indent && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line))
}
