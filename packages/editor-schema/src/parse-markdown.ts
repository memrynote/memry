import { markdownToHTML } from '@blocknote/core'
import { escapeWikiLinkPipesInTableRows, fenceIndentedCodeBlocks } from '@memry/shared/empty-lines'
import {
  dropHardBreakTokens,
  maskHardBreaks,
  restoreHardBreakSpelling,
  unmaskHardBreaks
} from '@memry/shared/hard-breaks'
import {
  decodeHtmlCommentTokens,
  hasHtmlCommentToken,
  maskHtmlComments,
  splitHtmlCommentTokens
} from '@memry/shared/html-comments'
import type { LegacyReading } from '@memry/shared/markdown-code'
import {
  escapePrefixedDetailsMarkup,
  hasDetailsMarkupToken,
  restoreDetailsMarkup
} from './blocks/markdown'
import { dropEmptyBlockPlaceholders, maskEmptyBlockLines } from './empty-blocks'
import { maskCellCodeSpans, restoreCellCodeSpans } from './inline/cell-code-spans'
import { maskEmptyLinks } from './inline/empty-links'
import { escapeUnwritableLinks } from './inline/unwritable-links'
import { type InlineItem, trimEmphasisEdges } from './inline/emphasis-runs'
import { linkCodeAsText } from './inline/link-code-spans'
import { maskLinkDestinations, restoreLinkDestinations } from './inline/link-destinations'
import { maskRawHtml, restoreRawHtml } from './inline/raw-html'
import { maskInlineTokens, restoreInlineTokens } from './inline/token-masking'
import { liftImagesOutOfTextBlocks } from './lift-images'
import { widenTables } from './table-width'

/**
 * Markdown to blocks, with BlockNote 0.51+'s markdown regressions repaired.
 *
 * 0.51 replaced the unified/remark markdown pipeline with a hand-written one
 * and lost several things the vault format depends on. Each is handled by a
 * mask applied before the parse and undone after it; see the individual
 * helpers for what each one measured.
 *
 * Shared by both surfaces on purpose. Main writes the vault file and the
 * renderer parses the same markdown for paste, templates and non-CRDT notes,
 * so a repair applied to one and not the other means the same bytes parse to
 * two different documents depending on which process read them. That is the
 * class of bug `@memry/editor-schema` exists to prevent, so the repair lives
 * with the schema rather than beside either caller.
 */

/** The slice of a BlockNote editor this needs. Both surfaces' editors satisfy it. */
export interface MarkdownParsingEditor {
  tryParseMarkdownToBlocks(markdown: string): Promise<unknown[]>
  tryParseHTMLToBlocks(html: string): Promise<unknown[]> | unknown[]
}

/**
 * BlockNote 0.51+ pretty-prints the HTML it builds on the way from markdown to
 * blocks, so a break arrives as `<br>\n` rather than `<br>`. The DOM parser
 * turns the `<br>` into a newline and then collapses the newline that follows
 * it into a space, so `kaan\nuraz` parses as `kaan\n uraz` and every
 * soft-broken paragraph in the vault gains one leading space per line on the
 * next write-back. Two passes compound it.
 *
 * Repaired in the block tree rather than at the serializer: the bytes are
 * already wrong there, so anything reading the doc — search, the editor, the
 * CRDT — sees the phantom space too.
 */
const BREAK_ARTIFACT = /\n[^\S\n]/g

/**
 * The same artifact, at the start of a run.
 *
 * The pretty-printer breaks a line wherever it likes, so the indent it adds
 * lands after a newline INSIDE a run in the common case and before the very
 * first character when the break fell on the block boundary. Measured on
 * `para\n\n    code`: 0.54 returns a second paragraph whose text is
 * `" const x = 1\nconst y = 2"`, while the same block first in the document
 * comes back with no leading space at all \u2014 the inconsistency is what makes it
 * the printer's and not the author's.
 *
 * Only the FIRST run of a block, and never a code block. A later run may open
 * with a real space (`**bold** tail` gives `" tail"`), and a fenced block's
 * first line may be indented on purpose. A block's first run may not: every
 * markdown block grammar eats its own leading whitespace.
 *
 * A later run that follows a run ending in a newline opens a line too, so it
 * gets the same strip (BBF-76): `**a**\nc` parses as bold `a\n` and ` c`, and
 * each write-back added one more space before `c`.
 */
const LEADING_BREAK_ARTIFACT = /^[^\S\n]/

interface InlineRun {
  type?: string
  text?: string
}

interface BlockLike {
  type?: string
  props?: Record<string, unknown>
  content?: unknown
  children?: unknown
}

interface TableContent {
  rows?: Array<{ cells?: unknown[] }>
}

/**
 * A table cell is a bare `InlineRun[]` in the legacy shape and a
 * `{ type: 'tableCell', content: InlineRun[] }` object in BlockNote 0.47+.
 * Both are walked: a cell missed here keeps its placeholders and writes them
 * into the vault as literal text.
 */
function cellRuns(cell: unknown): InlineRun[] | null {
  if (Array.isArray(cell)) return cell
  if (typeof cell !== 'object' || cell === null || !('content' in cell)) return null
  return Array.isArray(cell.content) ? cell.content : null
}

interface Masks {
  /** The spelling each hard-break token replaced. Empty when none was masked. */
  breaks: string[]
  /** The `((…))` payloads, by placeholder index. */
  tokens: string[]
  /** The whitespace and pipes masked in table-row code spans, by placeholder index. */
  codeChars: string[]
  /** The spaced link destinations, by placeholder index. */
  destinations: string[]
  /** The raw HTML the editor has no node for, by placeholder index. */
  html: string[]
  /** True when the masked source contains a `<details>` token. */
  hasDetails: boolean
  /** True when the masked source contains an HTML comment token. */
  hasComments: boolean
  /** True when any non-break mask may appear in parsed blocks. */
  hasTextMasks: boolean
}

/**
 * Every mask but the hard break's, undone in one string: a run's text, a link's
 * address, a prop. Runs only the masks that were actually produced for this
 * input, in the reverse of the order they were applied in.
 */
function restoreMasks(value: string, masks: Masks): string {
  if (!masks.hasTextMasks) return value
  let out = value
  if (masks.codeChars.length > 0) out = restoreCellCodeSpans(out, masks.codeChars)
  if (masks.html.length > 0) out = restoreRawHtml(out, masks.html)
  if (masks.tokens.length > 0) out = restoreInlineTokens(out, masks.tokens)
  if (masks.destinations.length > 0) out = restoreLinkDestinations(out, masks.destinations)
  if (masks.hasDetails) out = restoreDetailsMarkup(out)
  return out
}

/**
 * Nothing was masked, so nothing is touched: a run that merely looks like it
 * carries a token is then the author's own bytes.
 */
function unmaskRun(text: string, code: boolean, breaks: string[]): string {
  if (breaks.length === 0) return text
  return code ? restoreHardBreakSpelling(text, breaks) : unmaskHardBreaks(text)
}

/**
 * True when `run` ends its line. A link's soft break lands inside its text, so
 * `[a](u)\n[b](u)` parses as link `a\n`, then ` `, and each write-back added
 * one more space before the second link (BBF-104).
 */
function endsLine(run: StyledRun | undefined): boolean {
  const content = run?.content
  if (run?.type === 'link' && Array.isArray(content)) return endsLine(content.at(-1))
  return run?.text?.endsWith('\n') === true
}

function repairRuns(runs: InlineRun[], code: boolean, masks: Masks, startsLine = true): void {
  const hasBreaks = masks.breaks.length > 0
  const hasAnyMask = masks.hasTextMasks || hasBreaks
  let emptied: Set<InlineRun> | null = null
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index]
    // Link text is prose too, and a hard break in it carries a token (BBF-103).
    const link = run as StyledRun | undefined
    const linkContent = link?.type === 'link' ? link.content : null
    if (hasAnyMask && link?.href) {
      // A break is no part of an address, so its token is dropped, not spelled.
      const address = hasBreaks ? dropHardBreakTokens(link.href) : link.href
      link.href = restoreMasks(address, masks)
    }
    // An inline node's props: an image in a table cell keeps its address and
    // alt here, and any mask can sit in either.
    if (masks.hasTextMasks && (run as BlockLike | undefined)?.props) {
      restoreStringProps(run, (value) => restoreMasks(value, masks))
    }
    // A leading space in link text is the author's: CommonMark keeps it.
    if (Array.isArray(linkContent)) repairRuns(linkContent, code, masks, false)
    if (run?.type !== 'text' || typeof run.text !== 'string') continue
    // A newline followed by a space is the parser's artifact in prose and the
    // author's own indentation in a code block, so the strip is prose-only.
    const original = run.text
    let stripped = original
    if (!code) {
      if (stripped.includes('\n')) stripped = stripped.replace(BREAK_ARTIFACT, '\n')
      if (stripped.length > 0) {
        const first = stripped.charCodeAt(0)
        // Only char codes <= 32 (excluding \n = 10) or >= 160 can match [^\S\n].
        if (first !== 10 && (first <= 32 || first >= 160)) {
          // CommonMark keeps a code span's one-sided leading space: it is the
          // author's, at a block's start too.
          const codeSpan = (run as StyledRun).styles?.code === true
          const opensLine = !codeSpan && ((index === 0 && startsLine) || endsLine(runs[index - 1]))
          if (opensLine) stripped = stripped.replace(LEADING_BREAK_ARTIFACT, '')
        }
      }
    }
    if (hasAnyMask) {
      const codeSpan = (run as StyledRun).styles?.code === true
      // Unmask after stripping, never before: the token sits directly against
      // the newline it marks, and the phantom space lands between the two.
      //
      // A code block gets the spelling back rather than the break: its bytes are
      // literal, so two trailing spaces mean two trailing spaces there. So does a
      // code span, which reads a line end as a space and keeps the `\` or the
      // spaces before it.
      const unmasked = unmaskRun(stripped, code || codeSpan, masks.breaks)
      // A token left after restore was inside a hidden tag, whose source the
      // restore just brought back (`<x a="<br>">`): it is the spelling the
      // author wrote.
      const restored = restoreMasks(unmasked, masks)
      run.text = hasBreaks ? restoreHardBreakSpelling(restored, masks.breaks) : restored
    } else if (stripped !== original) {
      run.text = stripped
    }
    if (stripped === '' && original !== '') {
      emptied ??= new Set<InlineRun>()
      emptied.add(run)
    }
  }
  // A run that held only the artifact would split the marks around it:
  // `**[a](u)\n[b](u)**` came back as two bold runs (BBF-104).
  if (emptied !== null) {
    for (let index = runs.length - 1; index >= 0; index--) {
      if (emptied.has(runs[index])) runs.splice(index, 1)
    }
  }
}

interface StyledRun extends InlineRun {
  styles?: { code?: boolean }
  content?: unknown
  href?: string
}

function runsHaveHtmlCommentToken(runs: InlineRun[]): boolean {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i] as StyledRun | undefined
    if (run?.type === 'text') {
      if (typeof run.text === 'string' && hasHtmlCommentToken(run.text)) return true
    } else if (run?.type === 'link' && Array.isArray(run.content)) {
      const innerRuns: StyledRun[] = run.content
      for (let j = 0; j < innerRuns.length; j++) {
        const inner = innerRuns[j]
        if (typeof inner?.text === 'string' && hasHtmlCommentToken(inner.text)) return true
      }
    }
  }
  return false
}

/**
 * Each HTML comment token turned into an `htmlComment` node (AF-015).
 *
 * Literal text cannot hold a node, and neither can a code span or a link's
 * label, so a token there becomes the comment's own text again: the bytes the
 * author wrote, kept as code or as part of the label. No token is ever left in
 * the document.
 *
 * A comment reaches a code span when it crosses lines: the comment scan reads a
 * span within one line, and the parser pairs the backticks across the whole
 * paragraph. `literalHtml: false` is how builds before this read it, as a node
 * between the span's runs, which ends the span.
 */
function withHtmlCommentNodes(runs: InlineRun[], code: boolean, literalHtml: boolean): InlineRun[] {
  if (!runsHaveHtmlCommentToken(runs)) return runs
  const out: InlineRun[] = []
  for (const run of runs as StyledRun[]) {
    if (run?.type === 'link' && Array.isArray(run.content)) {
      const innerRuns: StyledRun[] = run.content
      for (const inner of innerRuns) {
        if (typeof inner.text === 'string') inner.text = decodeHtmlCommentTokens(inner.text)
      }
      out.push(run)
      continue
    }
    if (run?.type !== 'text' || typeof run.text !== 'string' || !hasHtmlCommentToken(run.text)) {
      out.push(run)
      continue
    }
    if (code || (literalHtml && run.styles?.code === true)) {
      out.push({ ...run, text: decodeHtmlCommentTokens(run.text) })
      continue
    }
    for (const part of splitHtmlCommentTokens(run.text)) {
      out.push(
        part.kind === 'text'
          ? { ...run, text: part.text }
          : ({ type: 'htmlComment', props: { source: part.source } } as InlineRun)
      )
    }
  }
  return out
}

/**
 * Every block whose text is LITERAL — BlockNote's `content: 'plain'` kinds.
 *
 * The distinction the repairs turn on is not "is it a code block" but "did the
 * author write these bytes". Inside a fence, a newline followed by a space is
 * indentation somebody typed; in prose it is the pretty-printer's artifact.
 *
 * `diagram` joined `codeBlock` here with the Mermaid block (#1870), and the
 * loss was measurable the moment it did not: `graph TD\n    A[Start]` came back
 * from the parse as `graph TD\n   A[Start]`, one space short, and the note was
 * rewritten one space shorter on every open.
 */
const LITERAL_TEXT_BLOCK_TYPES: ReadonlySet<string> = new Set(['codeBlock', 'diagram'])

/**
 * Code blocks are walked like everything else.
 *
 * They used to be skipped whole, on the reasoning that a token inside a fence
 * is the author writing about the syntax. That reasoning holds for a fence and
 * only for a fence: both masks skip fenced regions, so no token ever enters
 * one. A token CAN reach a code block another way — BlockNote maps a raw
 * `<pre>` block onto `codeBlock`, and `<pre>` is prose to the masks — and
 * skipping the block meant that token was never restored. Measured: a vault
 * note holding `<pre><code>A  \nB</code></pre>` came back with `MEMRYHBK;`
 * written into the code fence, and stayed that way on every later save.
 */
function repairBlocks(blocks: BlockLike[], masks: Masks, literalHtml: boolean): void {
  const hasAnyMask = masks.hasTextMasks || masks.breaks.length > 0
  for (const block of blocks) {
    const code = LITERAL_TEXT_BLOCK_TYPES.has(block.type ?? '')
    // An image's alt text is a prop, not a run: it gets the author's spelling back.
    if (hasAnyMask && block.props) {
      restoreStringProps(block, (value) => {
        // The breaks ran first, so a hidden tag or a spaced address holds theirs.
        const restored = restoreMasks(value, masks)
        return masks.breaks.length > 0 ? restoreHardBreakSpelling(restored, masks.breaks) : restored
      })
    }
    if (Array.isArray(block.content)) {
      repairRuns(block.content, code, masks)
      if (masks.hasComments) {
        block.content = withHtmlCommentNodes(block.content, code, literalHtml)
      }
    } else if (block.content && typeof block.content === 'object') {
      // A table: its runs live two levels down, in the cells.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- block.content is `unknown`; a table's content is the TableContent shape and `?? []` already tolerates a missing rows
      for (const row of (block.content as TableContent).rows ?? []) {
        const cells = row?.cells ?? []
        for (let index = 0; index < cells.length; index++) {
          const cell = cells[index]
          const runs = cellRuns(cell)
          if (!runs) continue
          repairRuns(runs, false, masks)
          if (masks.hasComments) {
            const expanded = withHtmlCommentNodes(runs, false, literalHtml)
            if (expanded !== runs) {
              if (Array.isArray(cell)) cells[index] = expanded
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- cellRuns returned runs for a non-array cell, so it is an object with a `content` array
              else (cell as { content: unknown }).content = expanded
            }
          }
        }
      }
    }
    if (Array.isArray(block.children)) repairBlocks(block.children, masks, literalHtml)
  }
}

/**
 * Each block's runs, table cells included, with the whitespace at a bold,
 * italic or strike run's edge outside it, as the writer spells it.
 */
function trimBlockEmphasisEdges(blocks: BlockLike[]): void {
  for (const block of blocks) {
    if (LITERAL_TEXT_BLOCK_TYPES.has(block.type ?? '')) continue
    if (Array.isArray(block.content)) {
      const runs: InlineItem[] = block.content
      block.content = trimEmphasisEdges(runs)
    } else if (block.content && typeof block.content === 'object') {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as in repairBlocks: a table's content is the TableContent shape
      for (const row of (block.content as TableContent).rows ?? []) {
        const cells = row?.cells ?? []
        for (const [index, cell] of cells.entries()) {
          const runs = cellRuns(cell)
          if (!runs) continue
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a parsed run always carries its type
          const trimmed = trimEmphasisEdges(runs as InlineItem[])
          if (Array.isArray(cell)) cells[index] = trimmed
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as in repairBlocks: a non-array cell holds its runs in `content`
          else (cell as { content: unknown }).content = trimmed
        }
      }
    }
    if (Array.isArray(block.children)) trimBlockEmphasisEdges(block.children)
  }
}

function restoreStringProps(node: BlockLike, restore: (value: string) => string): void {
  const props = node.props
  if (!props) return
  for (const key in props) {
    if (!Object.hasOwn(props, key)) continue
    const value = props[key]
    if (typeof value === 'string') props[key] = restore(value)
  }
}

/**
 * Parse `markdown` into blocks through `editor`, repairing what 0.51+ breaks.
 *
 * Every markdown→blocks conversion on either surface goes through here, so a
 * body, a toggle summary, a callout run and a quote run all get the same
 * treatment.
 *
 * `htmlComments: false` parses as builds before #2741 did, dropping every
 * comment, and `losslessBlocks: false` as builds before lossless blocks did,
 * splitting a table row on a code span's pipe, cutting it to its header's
 * width, dropping a list item's images and reading an empty list item or
 * heading as text, and `literalHtml: false` as builds before raw HTML stayed
 * text did, dropping the tags the editor has no node for and making a node of a
 * comment inside a code span, for reading a source the way an older build read
 * it.
 */
export async function parseMarkdownToBlocksRepaired<T>(
  editor: MarkdownParsingEditor,
  markdown: string,
  {
    htmlComments = true,
    losslessBlocks = true,
    literalHtml = true
  }: { htmlComments?: boolean; losslessBlocks?: boolean; literalHtml?: boolean } = {}
): Promise<T[]> {
  const legacy: LegacyReading = { tables: !losslessBlocks, html: !literalHtml }
  // A `[[target|alias]]` already in a vault table has to be escaped before the
  // parse or 0.51's table parser splits the row on it and drops the alias.
  //
  // HTML comments come off first, as one token each (AF-015). The callers that
  // split a note into blocks before this mask them already; a caller that
  // hands in raw markdown (paste, a template) gets the same treatment here.
  const commentsMasked = htmlComments ? maskHtmlComments(markdown, { legacy }) : markdown
  const wikiEscaped = fenceIndentedCodeBlocks(escapeWikiLinkPipesInTableRows(commentsMasked))
  // A link with no label has no text to hold its address, so it travels as a
  // comment's token too. After the pipe escape, which still reads a `[[` that
  // opens in front of one.
  //
  // A link whose address no markdown writes back stays text, unless the source
  // is one an earlier build recorded: that build's document holds the link cut
  // at its first blank, and the source proves against it only when read the
  // same way.
  const fenced = losslessBlocks
    ? maskEmptyLinks(legacy.html ? wikiEscaped : escapeUnwritableLinks(wikiEscaped), legacy)
    : wikiEscaped
  // `<details>` markup in a quote stays text, before a break masks the two
  // spaces the writer ends its line with.
  const source = losslessBlocks ? escapePrefixedDetailsMarkup(fenced) : fenced
  // A hard break and a soft break now parse to the same single newline, so the
  // hard one is marked to keep them apart.
  const { markdown: breaksMasked, breaks } = maskHardBreaks(source, legacy)
  // A link's title and a spaced address live in its `href` (BBF-109).
  const { markdown: masked, destinations } = maskLinkDestinations(breaksMasked)
  // `((mention:…))` and `((date:…))` are opaque payloads the parser will apply
  // intraword emphasis inside.
  const { markdown: tokensMasked, tokens } = maskInlineTokens(masked)
  // Raw HTML the editor has no node for stays text. After every mask whose
  // region it must not read (comments, empty links, details markup, breaks,
  // link addresses and inline tokens), so a hidden tag can hold their
  // placeholders, and before the cell mask, which reads the text it leaves.
  const { markdown: htmlMasked, sources: rawHtml } = literalHtml
    ? maskRawHtml(tokensMasked)
    : { markdown: tokensMasked, sources: [] }
  // A table cell collapses the whitespace in its code spans, and a row splits
  // on the pipes in them.
  const { markdown: codeMasked, chars: codeChars } = maskCellCodeSpans(htmlMasked, {
    pipes: losslessBlocks,
    legacy
  })
  // A row wider than its table's header keeps its extra cells, and an empty
  // list item or heading stays one.
  const withTokensMasked = losslessBlocks
    ? maskEmptyBlockLines(widenTables(codeMasked))
    : codeMasked

  // BlockNote parses markdown by way of this same HTML, so the detour changes
  // nothing but the lifted images and the code in link text, and a note with
  // neither keeps the direct call.
  const linkCode = withTokensMasked.includes('`') && /\]|<a\b/i.test(withTokensMasked)
  const html =
    linkCode || /!\[|<img\b/i.test(withTokensMasked) ? markdownToHTML(withTokensMasked) : null
  const lifted =
    html !== null && /!\[|<img\b/i.test(withTokensMasked)
      ? (liftImagesOutOfTextBlocks(html, losslessBlocks) ?? html)
      : html
  const repaired = lifted === null ? null : linkCodeAsText(lifted)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parsing editor returns unknown[]; BlockNote's blocks are what BlockLike describes, and repairBlocks only reads the fields it declares
  const parsed = (await (repaired === null || repaired === html
    ? editor.tryParseMarkdownToBlocks(withTokensMasked)
    : editor.tryParseHTMLToBlocks(repaired))) as BlockLike[]
  const hasComments = hasHtmlCommentToken(fenced)
  const hasDetails = hasDetailsMarkupToken(source)
  const hasTextMasks =
    hasDetails ||
    tokens.length > 0 ||
    codeChars.length > 0 ||
    destinations.length > 0 ||
    rawHtml.length > 0
  repairBlocks(
    parsed,
    {
      breaks,
      tokens,
      codeChars,
      destinations,
      html: rawHtml,
      hasDetails,
      hasComments,
      hasTextMasks
    },
    literalHtml
  )
  if (losslessBlocks) {
    dropEmptyBlockPlaceholders(parsed)
    trimBlockEmphasisEdges(parsed)
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- T is the caller's block type, which this package cannot name without its schema
  return parsed as T[]
}
