/**
 * Inline style persistence for styles markdown cannot express.
 *
 * BlockNote's markdown pipeline drops inline `styles.textColor` /
 * `styles.backgroundColor` / `styles.underline` in both directions (markdown
 * has no underline syntax at all), so those selections are persisted as
 * Obsidian-compatible raw HTML: `<span style="color:red">…</span>`,
 * `<span style="text-decoration:underline">…</span>`. Bold/italic/strike are
 * left alone — markdown carries those natively.
 *
 * Colors and underline are emitted as SEPARATE nested spans, never merged into
 * one style attribute. A released client rejects an entire span whose style
 * holds any decl it does not know, so merging underline into the color span
 * would make older installs drop the color as well and persist that loss.
 * Nested, an old client simply ignores the underline span and keeps the color.
 * The parse side stays tolerant and still reads a merged span if it meets one.
 *
 * Markdown serializers escape literal `<span>` text inside runs, so both
 * directions go through markdown-inert alphanumeric tokens instead:
 * - serialize: colored runs are wrapped in token runs
 *   (extractInlineColorRuns), serialized normally, then the tokens are
 *   replaced with span tags (restoreInlineColorTokens).
 * - parse: span tags are masked into tokens before the markdown parse
 *   (maskInlineColorSpans), then the tokens are located in the parsed inline
 *   runs and replaced by styles (applyInlineColorTokens).
 *
 * Tokens end (open) / start (close) with punctuation so emphasis markers next
 * to them keep valid CommonMark flanking (`:*em*:` parses, `x*em*x` does not).
 */

import { isBackslashEscaped } from './hard-breaks.ts'
import { isObject } from './is-record.ts'
import type { LegacyReading } from './markdown-code.ts'
import { MASK_WORD } from './mask-word.ts'

export interface InlineColorStyles {
  textColor?: string
  backgroundColor?: string
  underline?: boolean
}

interface InlineNode {
  type: string
  text?: string
  href?: string
  content?: InlineNode[]
  styles?: Record<string, unknown>
  props?: Record<string, unknown>
}

interface BlockNode {
  type?: string
  props?: Record<string, unknown>
  content?: unknown
  children?: BlockNode[]
}

interface TableContent {
  type: 'tableContent'
  rows: Array<{ cells: unknown[] }>
}

// A table cell is a bare `InlineNode[]` in the legacy shape and a
// `{ type: 'tableCell', content: InlineNode[] }` object in BlockNote 0.47+.
// Both shapes must be walked: a cell we fail to recognize on the parse side
// keeps its masking tokens and writes them into the vault as literal text.
function cellInlineContent(cell: unknown): InlineNode[] | null {
  if (Array.isArray(cell)) return cell
  const content = isObject(cell) ? cell.content : undefined
  return Array.isArray(content) ? content : null
}

/** `cell` with its inline content replaced, in whichever shape the cell has. */
function withCellContent(cell: unknown, content: InlineNode[]): unknown {
  return Array.isArray(cell) ? content : { ...(isObject(cell) ? cell : {}), content }
}

function isTableContent(content: unknown): content is TableContent {
  return isObject(content) && content.type === 'tableContent'
}

const openToken = (index: number): string => `MEMRYICO${MASK_WORD}${index}:`
const CLOSE_TOKEN = `:MEMRYICC${MASK_WORD};`
const TOKEN_REGEX = new RegExp(`MEMRYICO${MASK_WORD}(\\d+):|:MEMRYICC${MASK_WORD};`, 'g')

function pickColorStyles(styles: Record<string, unknown>): InlineColorStyles | null {
  const colors: InlineColorStyles = {}
  if (typeof styles.textColor === 'string' && styles.textColor !== 'default') {
    colors.textColor = styles.textColor
  }
  if (typeof styles.backgroundColor === 'string' && styles.backgroundColor !== 'default') {
    colors.backgroundColor = styles.backgroundColor
  }
  return colors.textColor || colors.backgroundColor ? colors : null
}

// `default` is BlockNote's "no colour" value, so a node whose props sit at
// their schema defaults is not coloured and must not be wrapped in anything.
function hasColorOrUnderline(props: Record<string, unknown>): boolean {
  return (
    (typeof props.textColor === 'string' && props.textColor !== 'default') ||
    (typeof props.backgroundColor === 'string' && props.backgroundColor !== 'default') ||
    props.underline === true
  )
}

// Palette values are plain names; reject anything that could break out of the
// style attribute or the decl list.
function isSafeColorValue(value: string): boolean {
  return value.length > 0 && !/[;"'<>]/.test(value)
}

function buildSpanOpen(colors: InlineColorStyles): string {
  const decls: string[] = []
  if (colors.textColor) decls.push(`color:${colors.textColor}`)
  if (colors.backgroundColor) decls.push(`background-color:${colors.backgroundColor}`)
  return `<span style="${decls.join(';')}">`
}

// Underline is emitted as its OWN nested span, never merged into the color span.
// Released clients reject a whole span whose style carries any decl they do not
// know (parseColorDecls -> `else return null`), so merging would make them drop
// the color too and write the loss back to the vault. As a separate span the
// worst an old client does is ignore the underline and keep the color.
const UNDERLINE_SPAN_OPEN = '<span style="text-decoration:underline">'

// ---------------------------------------------------------------------------
// Serialize side
// ---------------------------------------------------------------------------

export function extractInlineColorRuns(blocks: BlockNode[]): {
  blocks: BlockNode[]
  replacements: Map<string, string>
} {
  const replacements = new Map<string, string>()
  let index = 0

  const wrapInline = (items: InlineNode[]): InlineNode[] => {
    let changed = false
    const out: InlineNode[] = []
    // Consecutive runs with identical styles share one span so a parse that
    // split e.g. `**bold** plain` into two runs re-serializes byte-identical.
    // Colors and underline are two independent layers — color span outside,
    // underline span nested inside — so neither can contaminate the other's
    // style attribute. Closing always runs inner-first to keep the tags nested.
    let openColors: InlineColorStyles | null = null
    let openUnderline = false

    const pushToken = (text: string): void => {
      out.push({ type: 'text', text, styles: {} })
    }

    const openSpan = (html: string): void => {
      const open = openToken(index++)
      replacements.set(open, html)
      replacements.set(CLOSE_TOKEN, '</span>')
      pushToken(open)
    }

    const closeUnderline = (): void => {
      if (!openUnderline) return
      pushToken(CLOSE_TOKEN)
      openUnderline = false
    }

    const closeGroup = (): void => {
      closeUnderline()
      if (!openColors) return
      pushToken(CLOSE_TOKEN)
      openColors = null
    }

    const sameColors = (a: InlineColorStyles | null, b: InlineColorStyles | null): boolean =>
      a === b ||
      (!!a && !!b && a.textColor === b.textColor && a.backgroundColor === b.backgroundColor)

    for (const item of items) {
      if (Array.isArray(item.content)) {
        closeGroup()
        const content = wrapInline(item.content)
        if (content !== item.content) {
          out.push({ ...item, content })
          changed = true
        } else {
          out.push(item)
        }
        continue
      }
      // A custom inline node (`wikiLink`) carries its marks in `props`: BlockNote
      // gives custom inline content no `styles` field at all. Colour and
      // underline are the marks markdown cannot express, so the node reaches
      // disk down the same road a coloured text run does — wrapped in token
      // spans — while bold/italic/strike/code ride its own toExternalHTML.
      const nodeStyles =
        typeof item.text !== 'string' && item.props && hasColorOrUnderline(item.props)
          ? item.props
          : null
      const styled =
        typeof item.text === 'string' && item.text.length > 0 && item.styles
          ? item.styles
          : nodeStyles
      const picked = styled ? pickColorStyles(styled) : null
      // An unsafe color value drops only the color span — underline is a
      // hardcoded literal, so it still round-trips on the same run.
      const colors =
        picked &&
        (!picked.textColor || isSafeColorValue(picked.textColor)) &&
        (!picked.backgroundColor || isSafeColorValue(picked.backgroundColor))
          ? picked
          : null
      const underline = styled?.underline === true

      if (!colors && !underline) {
        closeGroup()
        out.push(item)
        continue
      }

      if (!sameColors(openColors, colors)) {
        closeGroup()
        if (colors) {
          openSpan(buildSpanOpen(colors))
          openColors = colors
        }
      }
      if (underline !== openUnderline) {
        if (underline) {
          openSpan(UNDERLINE_SPAN_OPEN)
          openUnderline = true
        } else {
          closeUnderline()
        }
      }
      if (nodeStyles) {
        // Pass the node through untouched. Its colours live in its props, and
        // this function builds a new array for the serialization copy — the
        // props are the document's own record, while the token spans emitted
        // around the node are what carries the colour to disk.
        out.push(item)
      } else {
        const { textColor: _t, backgroundColor: _b, underline: _u, ...rest } = styled ?? {}
        out.push({ ...item, styles: rest })
      }
      changed = true
    }
    closeGroup()
    return changed ? out : items
  }

  const wrapTable = (content: TableContent): TableContent | null => {
    let changed = false
    const rows = content.rows.map((row) => {
      const cells = row.cells.map((cell) => {
        const inline = cellInlineContent(cell)
        if (!inline) return cell
        const wrapped = wrapInline(inline)
        if (wrapped === inline) return cell
        changed = true
        return withCellContent(cell, wrapped)
      })
      return { ...row, cells }
    })
    return changed ? { ...content, rows } : null
  }

  const wrapBlocks = (input: BlockNode[]): BlockNode[] => {
    let changed = false
    const out = input.map((block) => {
      let next = block
      // Code content is literal. Wrapping it would write span html inside the
      // fence, and the parse side deliberately skips fences — so it could never
      // be unmasked and would corrupt the user's code permanently. Blocks
      // nested under a code block are not code, so their runs are still wrapped.
      if (block.type === 'codeBlock') {
        // content is left as it is
      } else if (Array.isArray(block.content)) {
        const content = wrapInline(block.content)
        if (content !== block.content) next = { ...next, content }
      } else if (isTableContent(block.content)) {
        const table = wrapTable(block.content)
        if (table) next = { ...next, content: table }
      }
      if (Array.isArray(block.children) && block.children.length > 0) {
        const children = wrapBlocks(block.children)
        if (children !== block.children) next = { ...next, children }
      }
      if (next !== block) changed = true
      return next
    })
    return changed ? out : input
  }

  return { blocks: wrapBlocks(blocks), replacements }
}

/**
 * `markdown` with each token spelled as the tag it stands for. A backslash
 * before a token is the text's own: the writer escapes one only where an escape
 * would have meaning, and the token's first character has none. Before the tag
 * that stands in its place an odd run of backslashes is an escape, which the
 * reader (`maskInlineColorSpans`) takes the tag to be text for, so the run's
 * last backslash is doubled: `C:\` ends a coloured run as `C:\\</span>`.
 */
export function restoreInlineColorTokens(
  markdown: string,
  replacements: Map<string, string>
): string {
  if (replacements.size === 0) return markdown
  return markdown.replace(TOKEN_REGEX, (token, _open: string | undefined, at: number) => {
    const html = replacements.get(token)
    if (html === undefined) return token
    return isBackslashEscaped(markdown, at) ? `\\${html}` : html
  })
}

// ---------------------------------------------------------------------------
// Parse side
// ---------------------------------------------------------------------------

export interface MaskedColorSpan {
  styles: InlineColorStyles
  source: string
  /**
   * Not an open but the `</span>` that closes the run an older build wrote with a
   * backslash before the tag (`C:\</span>`): the backslash stays in the text, and
   * the token takes the tag's place.
   */
  closes?: true
}

// A `<span style="…">` first, which may become a token, then any other `<span>`
// open (it pairs with a close and stays text), then a close.
const SPAN_TAG_REGEX = /<span style="([^"]*)">|<span(?=[\s/>])[^<>]*>|<\/span>/g
/**
 * The inline code spans in `line` as `[start, end)` offsets: a backtick run,
 * non-backtick content, and a run at least as long that closes it, else the
 * first half of the run itself. This is `` /(`+)[^`]*?\1/g `` read in one
 * pass; the regex compared every shorter split of a long run against the rest
 * of the line, quadratic in its length.
 */
function inlineCodeSpans(line: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (let at = line.indexOf('`'); at !== -1;) {
    let run = 0
    while (line[at + run] === '`') run++
    const closer = line.indexOf('`', at + run)
    let closing = 0
    if (closer !== -1) while (closing < run && line[closer + closing] === '`') closing++
    const end = closing === run ? closer + run : run > 1 ? at + run - (run % 2) : -1
    if (end === -1) break
    spans.push([at, end])
    at = line.indexOf('`', end)
  }
  return spans
}

function parseColorDecls(style: string): InlineColorStyles | null {
  const colors: InlineColorStyles = {}
  for (const decl of style.split(';')) {
    if (!decl.trim()) continue
    const colonIndex = decl.indexOf(':')
    if (colonIndex === -1) return null
    const prop = decl.slice(0, colonIndex).trim()
    const value = decl.slice(colonIndex + 1).trim()
    if (!isSafeColorValue(value)) return null
    if (prop === 'color') colors.textColor = value
    else if (prop === 'background-color') colors.backgroundColor = value
    // CSS keywords are case-insensitive, so `Underline` from a hand-authored
    // vault file is the same decoration. A span we reject here is NOT preserved:
    // BlockNote strips unknown inline html, so its styling is dropped on the
    // next save. Recognize what we can, and keep the accepted set narrow.
    else if (prop === 'text-decoration' && value.toLowerCase() === 'underline') {
      colors.underline = true
    } else return null
  }
  return colors.textColor || colors.backgroundColor || colors.underline ? colors : null
}

/** `line` with `onSegment` applied to what lies outside its inline code spans. */
function mapLine(line: string, onSegment: (segment: string) => string): string {
  // Skip inline code segments so literal span text inside backticks survives.
  let out = ''
  let last = 0
  for (const [start, end] of inlineCodeSpans(line)) {
    out += onSegment(line.slice(last, start)) + line.slice(start, end)
    last = end
  }
  return out + onSegment(line.slice(last))
}

/**
 * `legacy.html` reads every `</span>` as closing a coloured span, as builds
 * before raw HTML stayed text did, whatever span it closes.
 *
 * A backslash before a `</span>` is the escape the writer spells the tag as text
 * with, but an older build wrote a run that ends in a backslash as `C:\</span>`:
 * the backslash is the run's own and the tag closes it, and a device with no
 * record of the note reads those bytes. The two spellings are the same bytes, so
 * a `\</span>` closes the run it follows only when the paragraph has no other
 * close for it: this build's writer closes every run it opens with a tag no
 * backslash escapes, so a run its `</span>` text sits in is closed further on,
 * and an older build's run is not. A `\</span>` that closes a `\<span>` the text
 * itself opened, or that follows no coloured run, is text.
 */
export function maskInlineColorSpans(
  markdown: string,
  legacy: LegacyReading = {}
): {
  text: string
  spans: MaskedColorSpan[]
} {
  if (!markdown.includes('</span>')) return { text: markdown, spans: [] }

  const spans: MaskedColorSpan[] = []
  // The `<span>` tags still open across the note, innermost last: whether each
  // became a token, and how many `\<span>` the text opened inside it that a
  // `\</span>` has yet to close. A `</span>` closes the innermost one, and is a
  // token only when that one is: a plain span's close, and one that closes
  // nothing, are text, as the HTML parse reads them.
  const open: Array<{ token: boolean; text: number }> = []
  // The paragraph being read: how many tags it opens and closes in all and so
  // far, and how many of `open` were open before it.
  let opens = 0
  let closes = 0
  let seenOpens = 0
  let seenCloses = 0
  let before = 0

  const isEscaped = (segment: string, at: number): boolean =>
    !legacy.html && isBackslashEscaped(segment, at)

  const countSegment = (segment: string): string =>
    segment.replace(SPAN_TAG_REGEX, (tag, _style: string | undefined, at: number) => {
      if (isEscaped(segment, at)) return tag
      if (tag === '</span>') closes++
      else if (!tag.endsWith('/>')) opens++
      return tag
    })

  const maskSegment = (segment: string): string =>
    segment.replace(SPAN_TAG_REGEX, (tag, style: string | undefined, at: number) => {
      if (isEscaped(segment, at)) {
        const run = open.at(-1)
        if (run === undefined) return tag
        if (tag !== '</span>') {
          if (!tag.endsWith('/>')) run.text++
        } else if (run.text > 0) {
          run.text--
        } else if (run.token && open.length - before + (opens - seenOpens) > closes - seenCloses) {
          open.pop()
          spans.push({ styles: {}, source: tag, closes: true })
          return openToken(spans.length - 1)
        }
        return tag
      }
      if (tag === '</span>') {
        seenCloses++
        const run = open.pop()
        before = Math.min(before, open.length)
        return run?.token || legacy.html ? CLOSE_TOKEN : tag
      }
      if (!tag.endsWith('/>')) seenOpens++
      const styles = style === undefined ? null : parseColorDecls(style)
      if (!tag.endsWith('/>')) open.push({ token: styles !== null, text: 0 })
      if (!styles) return tag
      spans.push({ styles, source: tag })
      return openToken(spans.length - 1)
    })

  const lines = markdown.split('\n')
  // A line is masked unless a fence holds it; a paragraph is the masked lines
  // between two that are blank or held.
  let insideFence = false
  let fenceMarker = ''
  const masked = lines.map((line) => {
    const fenceMatch = line.trimStart().match(/^(```+|~~~+)/)
    if (fenceMatch) {
      if (!insideFence) {
        insideFence = true
        fenceMarker = fenceMatch[1][0]
      } else if (fenceMatch[1][0] === fenceMarker) {
        insideFence = false
      }
      return false
    }
    return !insideFence && line.trim() !== ''
  })

  const readParagraph = (from: number, to: number): void => {
    opens = 0
    closes = 0
    seenOpens = 0
    seenCloses = 0
    before = open.length
    for (let at = from; at < to; at++) mapLine(lines[at], countSegment)
    for (let at = from; at < to; at++) lines[at] = mapLine(lines[at], maskSegment)
  }

  let from = 0
  for (let at = 0; at <= lines.length; at++) {
    if (at < lines.length && masked[at]) continue
    if (at > from) readParagraph(from, at)
    from = at + 1
  }

  // Close tags only matter paired with a masked open; a document with no
  // color-span opens keeps its original text.
  if (spans.length === 0) return { text: markdown, spans: [] }

  return { text: lines.join('\n'), spans }
}

// Any `style` span, not only the decls parseColorDecls accepts: a preview is
// plain text, so a hand-authored span's tags are noise there too.
const PREVIEW_SPAN_TAG_REGEX = /<span style="[^"]*">|<\/span>/g

/**
 * Plain-text previews (note snippets, journal previews) read the vault
 * markdown directly, so a colored or underlined word would show its raw
 * `<span style="…">` tags. Drops the tags and keeps the text inside them.
 * The journal preview's Rust mirror (`journal_rules/preview.rs`) matches this
 * exactly; the `journal.json` vectors hold both to it.
 */
export function stripInlineStyleSpanTags(markdown: string): string {
  return markdown.replace(PREVIEW_SPAN_TAG_REGEX, '')
}

function mergeActive(
  styles: Record<string, unknown> | undefined,
  active: InlineColorStyles[]
): Record<string, unknown> | undefined {
  if (active.length === 0) return styles
  return Object.assign({}, styles, ...active)
}

function restoreTokensInText(text: string, spans: MaskedColorSpan[]): string {
  return text.replace(TOKEN_REGEX, (match, openIndex: string | undefined) => {
    if (openIndex === undefined) return '</span>'
    return spans[Number(openIndex)]?.source ?? match
  })
}

/**
 * `node` with its string props spelled as the tags their tokens stand for. The
 * mask reads a line as text where the parser can read a fence's info string or
 * a comment, so a token can land in a code block's language or a comment's
 * source, where no colour applies: the tags are the author's bytes there.
 */
function withTokensInPropsRestored<T extends { props?: Record<string, unknown> }>(
  node: T,
  spans: MaskedColorSpan[]
): T {
  if (!node.props) return node
  const props = Object.fromEntries(
    Object.entries(node.props).map(([key, value]) => [
      key,
      typeof value === 'string' ? restoreTokensInText(value, spans) : value
    ])
  )
  return { ...node, props }
}

export function applyInlineColorTokens(
  blocks: BlockNode[],
  spans: MaskedColorSpan[],
  legacy: LegacyReading = {}
): BlockNode[] {
  const applyInline = (items: InlineNode[], active: InlineColorStyles[]): InlineNode[] => {
    const out: InlineNode[] = []
    for (const item of items) {
      if (Array.isArray(item.content)) {
        // A link's address holds no run either.
        const href =
          typeof item.href === 'string' ? { href: restoreTokensInText(item.href, spans) } : {}
        out.push({ ...item, ...href, content: applyInline(item.content, active) })
        continue
      }
      if (typeof item.text !== 'string') {
        out.push(withTokensInPropsRestored(item, spans))
        continue
      }
      let last = 0
      TOKEN_REGEX.lastIndex = 0
      for (const match of item.text.matchAll(TOKEN_REGEX)) {
        let plain = item.text.slice(last, match.index)
        const openIndex = match[1]
        const span = openIndex === undefined ? undefined : spans[Number(openIndex)]
        // A `\</span>` that closes no run open in this block is the tag as text, and its
        // backslash the escape; where one is open, the backslash is the run's own.
        if (span?.closes && active.length === 0 && plain.endsWith('\\')) plain = plain.slice(0, -1)
        if (plain) {
          out.push({ ...item, text: plain, styles: mergeActive(item.styles, active) })
        }
        last = match.index + match[0].length
        if (openIndex !== undefined) {
          if (span?.closes) {
            if (active.length > 0) active.pop()
            else out.push({ ...item, text: span.source, styles: mergeActive(item.styles, active) })
          } else if (span) {
            active.push(span.styles)
          } else {
            // No matching masked span: the text happened to look like a token.
            out.push({ ...item, text: match[0], styles: mergeActive(item.styles, active) })
          }
        } else if (active.length > 0) {
          active.pop()
        } else if (!legacy.html) {
          // Its open is in an earlier block, where the colour ended with the
          // block: the tag is text.
          out.push({ ...item, text: '</span>', styles: mergeActive(item.styles, active) })
        }
      }
      const tail = item.text.slice(last)
      if (tail) {
        out.push({ ...item, text: tail, styles: mergeActive(item.styles, active) })
      }
    }
    return out
  }

  const applyTable = (content: TableContent): TableContent => ({
    ...content,
    rows: content.rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) => {
        const inline = cellInlineContent(cell)
        if (!inline) return cell
        const applied = applyInline(inline, [])
        return withCellContent(cell, applied)
      })
    }))
  })

  const applyBlocks = (input: BlockNode[]): BlockNode[] =>
    input.map((block) => {
      let next = withTokensInPropsRestored(block, spans)
      if (block.type === 'codeBlock') {
        // Tokens that slipped into code content (e.g. indented code blocks the
        // line-based fence tracking cannot see) are restored verbatim.
        if (Array.isArray(block.content)) {
          next = {
            ...next,
            content: block.content.map((item: InlineNode) =>
              typeof item.text === 'string'
                ? { ...item, text: restoreTokensInText(item.text, spans) }
                : item
            )
          }
        }
      } else if (Array.isArray(block.content)) {
        next = { ...next, content: applyInline(block.content, []) }
      } else if (isTableContent(block.content)) {
        next = { ...next, content: applyTable(block.content) }
      }
      if (Array.isArray(block.children) && block.children.length > 0) {
        next = { ...next, children: applyBlocks(block.children) }
      }
      return next
    })

  return spans.length === 0 ? blocks : applyBlocks(blocks)
}
