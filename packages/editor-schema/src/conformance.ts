/**
 * The shared round-trip conformance corpus (#1848).
 *
 * One table, asserted against BOTH serializers: the renderer pipeline
 * (markdown-utils.ts + normalize-note-blocks.ts, in the renderer suite) and the
 * main/CRDT pipeline (blocknote-converter.ts, in the main suite). Each case's
 * `markdown` is the canonical on-disk bytes; both suites assert their own
 * round-trip returns exactly those bytes, which is what makes cross-serializer
 * agreement a byte-equality fact rather than an assumption — two pipelines that
 * each reproduce the same constant necessarily agree with each other.
 *
 * `pending` marks a case that FAILS against current main because the fix it
 * asserts ships in the named issue (siblings of epic #1843). The
 * suites run those with `it.fails`, so the moment the fix lands the inverted
 * expectation turns red and forces the flag's removal. Remove the flag, never
 * the case.
 */

import { serializeLinkMentionToken } from './inline/link-mention'
import { CALLOUT_TYPE_VALUES } from './blocks/callout-types'
import {
  serializeCalloutBlock,
  serializeMathBlock,
  serializeToggleBlock,
  serializeWhiteboard
} from './blocks/markdown'
import { serializeColumnRegion } from './blocks/columns'
import { serializeDateMentionToken, type DateMentionData } from '@memry/shared/date-mention'

export interface RoundtripCase {
  name: string
  /** Canonical on-disk bytes: round-tripping them must be identity. */
  markdown: string
  /**
   * Set only when `markdown` is a spelling the block tree cannot tell apart
   * from another case's, so identity is unreachable for one of the two on the
   * house-style path. That path must produce exactly these bytes and they must
   * then round-trip to themselves, which pins both the rewrite and the fact
   * that it happens once. Anything reachable by identity states no `canonical`
   * — this is not an escape hatch for a serializer that merely reflows.
   *
   * The source-preserving path (#1915) ignores this field: an untouched
   * document comes back as `markdown`, always.
   */
  canonical?: string
  /** Sibling issue that must land before the marked pipeline can pass. */
  pending?: { renderer?: number; main?: number }
}

const MENTION_URLS = [
  'https://example.com/a_b_c',
  'https://example.com/a*b*c',
  'https://example.com/a!b',
  'https://example.com/~user',
  "https://example.com/it's",
  'https://en.wikipedia.org/wiki/Rust_(programming_language)',
  'https://example.com/100%25',
  'https://example.com/?a=1&b=2&c=x_y',
  'https://example.com/page#section',
  'https://example.com/a b',
  'https://example.com/日本語/ünïcode',
  "https://example.com/x_(y)*z!~'&=#%20 end)"
] as const

function dateMentionData(overrides: Partial<DateMentionData> = {}): DateMentionData {
  return {
    anchorId: 'a1',
    dateISO: '2026-08-14T09:00:00.000Z',
    hasTime: true,
    dateFormat: 'relative',
    remind: 'none',
    timeFormat: 'system',
    ...overrides
  }
}

/**
 * An anchor id whose bytes (0xFF runs, 0xFB 0xEF 0xBE) forced base64url `__`
 * and `--` emphasis runs into the token under the pre-#1845 alphabet — the
 * exact characters remark escaped into unparseable tokens. #1866 closed the
 * alphabet (the two odd base64 symbols are now `,` and `;`), so the same
 * hostile bytes must yield a token with no emphasis character at all;
 * asserted here so a future encoder change that reopens the alphabet fails
 * the corpus loudly instead of silently reviving the bug.
 */
function anchorIdWithEmphasisRuns(): string {
  const anchorId = 'x' + 'ÿ'.repeat(4) + 'ûï¾'.repeat(3)
  const token = serializeDateMentionToken(dateMentionData({ anchorId }))
  if (token.includes('_') || token.includes('-')) {
    throw new Error('the date token alphabet emits markdown emphasis characters again')
  }
  return anchorId
}

const mention = (url: string): string => serializeLinkMentionToken(url)
const date = (data: DateMentionData): string => serializeDateMentionToken(data)

const mentionCases: RoundtripCase[] = [
  ...MENTION_URLS.map((url) => ({
    name: `link mention url ${url}`,
    markdown: `Intro ${mention(url)} outro.`
  })),
  {
    // encodeURIComponent left `!` and `_` raw, and `_` next to punctuation is
    // exactly where remark-stringify escaped it into the token before #1867
    // closed the alphabet.
    name: 'link mention url with underscore next to punctuation',
    markdown: `Intro ${mention('https://example.com/!_bang/x.y_~z')} outro.`
  },
  // Tokens builds before #1844 wrote, `_ * ! ~ '` raw. The seed promotes them
  // like any token (#4478) and the node cannot spell them back, so house style
  // re-encodes them; the source record keeps the file's bytes.
  {
    name: 'legacy link mention token with a raw underscore',
    markdown: `Intro ((mention:${encodeURIComponent('https://example.com/a_b')})) outro.`,
    canonical: `Intro ${mention('https://example.com/a_b')} outro.`
  },
  {
    name: "two legacy link mention tokens with raw * ~ ' !",
    markdown: `See ((mention:${encodeURIComponent("https://x.test/a*b_c'd")})) and ((mention:${encodeURIComponent('https://x.test/e*f~g!')})) here.`,
    canonical: `See ${mention("https://x.test/a*b_c'd")} and ${mention('https://x.test/e*f~g!')} here.`
  },
  {
    name: 'legacy link mention token with a stray space',
    markdown: 'Intro ((mention:https%3A%2F%2Fx.test%2Fpage )) outro.',
    canonical: `Intro ${mention('https://x.test/page')} outro.`
  },
  // A token in a formatted run stays text (#4652): a chip carries no style, so
  // promoting it dropped the backticks or delimiters around it on write-back.
  {
    name: 'link mention token in inline code',
    markdown: `Intro \`${mention('https://example.com/a_b')}\` outro.`
  },
  {
    name: 'link mention token in italics, bold and strikethrough',
    markdown: `See *${mention('https://example.com/a_b')}*, **${mention('https://x.test/c')}** and ~~${mention('https://x.test/d')}~~ here.`
  }
]

const dateCases: RoundtripCase[] = [
  { name: 'date pill in body text', markdown: `Before ${date(dateMentionData())} after.` },
  {
    name: 'date pill whose payload forced emphasis runs pre-#1845',
    markdown: `Before ${date(dateMentionData({ anchorId: anchorIdWithEmphasisRuns() }))} after.`
  },
  {
    name: 'date pill with a reminder, whole paragraph',
    markdown: date(dateMentionData({ remind: '1d', hasTime: false, dateFormat: 'full' }))
  },
  {
    name: 'two date pills in one line',
    markdown: `${date(dateMentionData())} and ${date(dateMentionData({ anchorId: 'b2' }))}`
  },
  // A token in a formatted run stays text, as a link mention's does (#4652).
  { name: 'date token in bold', markdown: `Due **${date(dateMentionData())}** ok.` },
  { name: 'date token in inline code', markdown: `Due \`${date(dateMentionData())}\` ok.` }
]

const calloutCases: RoundtripCase[] = [
  ...CALLOUT_TYPE_VALUES.map((type) => ({
    name: `${type} callout`,
    markdown: serializeCalloutBlock(type, 'Heads up')
  })),
  {
    name: 'callout with a multi-line body',
    markdown: serializeCalloutBlock('info', 'One\nTwo')
  },
  {
    name: 'external > [!note] callout keeps its bytes',
    markdown: '> [!note]\n> A note callout from another app'
  },
  {
    name: 'foreign > [!danger] callout passes through untouched',
    markdown: '> [!danger]\n> A danger callout from another app'
  },
  {
    name: 'uppercase > [!NOTE] alert passes through untouched',
    markdown: '> [!NOTE]\n> A GitHub alert'
  },
  // A quote or a paragraph whose text spells a callout marker came back a callout.
  { name: 'quote whose text spells a callout marker', markdown: '> \\[!info]\n> c' },
  { name: 'quote whose text spells a folded callout marker', markdown: '> \\[!tip]-' },
  {
    name: 'quote of blocks whose first line spells a callout marker',
    markdown: '> \\[!info]\n>\n> z'
  },
  { name: 'paragraph whose text spells a torn callout marker', markdown: '\\[!info]\nc' },
  // A callout's text line, and a line after a run that ends in a break, that
  // spells a block start came back as that block.
  { name: 'callout line spelling a heading', markdown: '> [!note]\n> a\n> \\# x' },
  { name: 'callout opening with a list item spelling', markdown: '> [!note]\n> \\- z' },
  {
    name: 'callout line spelling a table row',
    markdown: '> [!note]\n> a\n> \\| a \\|',
    canonical: '> [!note]\n> a\n> \\| a |'
  },
  { name: 'callout line spelling a setext underline', markdown: '> [!note]\n> a\n> \\---' },
  { name: 'heading spelling after a bold run ending in a break', markdown: '**b**\n\\# x' },
  { name: 'list item spelling after an italic run ending in a break', markdown: '*b*\n\\- z' },
  {
    name: 'list item spelling after a link ending in a break',
    markdown: '[l](https://e.com)\n\\- z'
  },
  {
    name: 'callout line spelling a heading after a link',
    markdown: '> [!note]\n> [l](https://e.com)\n> \\# x'
  },
  {
    name: 'quote line spelling a heading after a bold run',
    markdown: '> lead\n>\n> **b**\n> \\# x'
  },
  {
    name: 'callout with a title after the marker',
    markdown: '> [!info] Title here\n> Body'
  },
  {
    // The second paragraph is the callout's child block (#3186).
    name: 'callout with a multi-paragraph body',
    markdown: '> [!info]\n> One\n>\n> Two'
  },
  // A callout owns child blocks: a list, a heading, a list under its own line (#3186).
  { name: 'callout holding a bullet list', markdown: '> [!info]\n> - a\n> - b' },
  { name: 'callout holding a numbered list', markdown: '> [!success]\n> 1. a\n> 2. b' },
  { name: 'callout holding a heading', markdown: '> [!warning]\n> # Title\n>\n> Body' },
  // #3192: the flat quote path dropped the `[ ]` markers. The editor never
  // promotes these to tasks, so the structured path writes no task ids.
  { name: 'callout holding a checkbox list', markdown: '> [!info]\n> - [ ] a\n> - [x] b' },
  { name: 'quote holding a checkbox list', markdown: '> - [ ] a\n> - [x] b' },
  // #3191: the renderer's wiki-link paste rule promoted the whole `<li>`.
  { name: 'bullet holding only a wiki link', markdown: '- [[Note]]\n- b' },
  { name: 'callout line then a list', markdown: '> [!info]\n> Intro\n>\n> - see [[Note]]\n> - b' },
  {
    name: 'callout line with a lazy list',
    markdown: '> [!info]\n> Intro\n> - a',
    canonical: '> [!info]\n> Intro\n>\n> - a'
  },
  {
    name: 'nested foreign callouts pass through untouched',
    markdown:
      '> [!note] Outer callout\n> Outer body text\n>\n> > [!warning] Inner callout\n> > Inner body text'
  },
  {
    name: 'plain quote with a blank separator line',
    markdown: '> One\n>\n> Two'
  },
  {
    name: 'quote with a fenced code block after a blank line',
    markdown: '> Intro\n>\n> ```ts\n> const x = 1\n> ```'
  },
  {
    name: 'quote with a list after a blank line',
    markdown: '> Intro\n>\n> - one\n> - two'
  },
  {
    // #1877's defect one splitter over: the renderer reads callout and quote
    // runs BEFORE the blank-line scanner, so the splitter itself has to carry
    // the gap at their edge (#1892). Main reads them after the scanner.
    name: 'extra blank line next to a callout survives',
    markdown: `Before\n\n\n${serializeCalloutBlock('info', 'Body')}\n\n\nAfter`
  },
  {
    name: 'extra blank line next to a structured quote survives',
    markdown: 'Before\n\n\n> One\n>\n> Two\n\n\n\nAfter'
  },
  {
    // Lazy continuation, the one shape in this group that cannot be identity:
    // it parses to the same block tree as `plain quote with a blank separator
    // line` nested, and the tree has nowhere to record which of the two
    // spellings it was read from, so only one of them can round-trip. It
    // normalizes onto the separator form in one write and stops moving. What
    // was actually at stake is the `>` level: before this, the flat fallback
    // deleted it and the run came back `> Outer\n> Inner`.
    name: 'lazily continued nested quote normalizes onto the separator form',
    markdown: '> Outer\n> > Inner',
    canonical: '> Outer\n>\n> > Inner'
  },
  {
    // The same normalization on the shape #1881 was filed over: an Obsidian
    // callout nested lazily. The flat fallback used to demote it to literal
    // `[!warning]` text in the outer quote.
    name: 'lazily continued nested callout keeps its nesting',
    markdown: '> Outer\n> > [!warning] Inner\n> > Inner body',
    canonical: '> Outer\n>\n> > [!warning] Inner\n> > Inner body'
  },
  {
    // No outer paragraph to anchor the claim: the inner markdown parses to a
    // lone quote, which becomes the child of a quote with empty own content.
    // The flat fallback used to drop the outer level (#1896).
    name: 'nested quote with no outer paragraph keeps both levels',
    markdown: '> > Inner only'
  },
  // Any block a flat quote cannot hold is claimed once its canonical form
  // settles: the fallback turned a table into its cells' text and a callout
  // into a quote with `[!note]` in it.
  {
    name: 'callout holding a table',
    markdown: '> [!note]\n> | a | b |\n> |---|---|\n> | c | d |',
    canonical: '> [!note]\n> | a | b |\n> | - | - |\n> | c | d |'
  },
  {
    name: 'quote opening on a table',
    markdown: '> | a | b |\n> |---|---|\n> | c | d |',
    canonical: '> | a | b |\n> | - | - |\n> | c | d |'
  },
  {
    name: 'quote line then a heading',
    markdown: '> a\n> # h',
    canonical: '> a\n>\n> # h'
  },
  {
    name: 'quote line then a table',
    markdown: '> x\n>\n> | a | b |\n> |---|---|\n> | c | d |',
    canonical: '> x\n>\n> | a | b |\n> | - | - |\n> | c | d |'
  },
  {
    name: 'quoted list item holding a paragraph',
    markdown: '> - a\n>\n>   para\n> - c',
    canonical: '> - a\n>\n> para\n>\n> - c'
  },
  {
    name: 'callout body in another spelling',
    markdown: '> [!tip]\n> Use __bold__',
    canonical: '> [!tip]\n> Use **bold**'
  }
]

const toggleCases: RoundtripCase[] = [
  { name: 'empty toggle', markdown: serializeToggleBlock('Summary', '') },
  { name: 'toggle with a body', markdown: serializeToggleBlock('Summary', 'Body line') },
  {
    name: 'nested toggles',
    markdown: serializeToggleBlock('Outer', serializeToggleBlock('Inner', 'Deep body'))
  },
  {
    name: 'toggle body with blank lines',
    markdown: serializeToggleBlock('Summary', 'One\n\nTwo')
  },
  {
    name: 'toggle body with a code fence',
    markdown: serializeToggleBlock('Summary', '```ts\nconst x = 1\n```')
  },
  {
    name: 'toggle body with an image',
    markdown: serializeToggleBlock(
      'Summary',
      '![pic.png](memry-file://local/v/attachments/n/pic.png)'
    )
  },
  {
    // splitMarkdownByToggles declines the region, but the leftover raw-HTML
    // lines then hit BlockNote's parser, which drops them (#1883).
    name: 'unterminated toggle stays literal markdown',
    markdown: '<details data-memry-toggle>\n<summary>Unterminated</summary>\n\nBody'
  },
  {
    name: 'expanded toggle keeps its open attribute',
    markdown: serializeToggleBlock('Summary', 'Body line', null, true)
  },
  {
    name: 'expanded toggle nested in a collapsed one',
    markdown: serializeToggleBlock('Outer', serializeToggleBlock('Inner', 'Deep body', null, true))
  },
  {
    // splitMarkdownByToggles trims the gap out of its markdown segments before
    // the blank-line scanner runs, so the user's spacing collapses on save.
    name: 'extra blank line next to a toggle survives',
    markdown: `Before\n\n\n${serializeToggleBlock('Summary', 'Body line')}\n\n\nAfter`
  },
  {
    // A gap with a toggle on BOTH sides: the whole run is one seam, so a
    // splitter that counted it twice would double the user's spacing.
    name: 'extra blank line between two toggles survives',
    markdown: `${serializeToggleBlock('A', 'a')}\n\n\n${serializeToggleBlock('B', 'b')}`
  },
  {
    name: 'two extra blank lines before a toggle survive',
    markdown: `Before\n\n\n\n${serializeToggleBlock('Summary', 'Body line')}`
  },
  // A callout or math block against the block above it opens where the
  // parser opens a block. Read as text there, it became the block on the
  // next seed of its canonical form, which puts a blank line between them.
  {
    name: 'callout under a paragraph line',
    markdown: 'one\n> [!tip]\n> d',
    canonical: 'one\n\n> [!tip]\n> d'
  },
  {
    name: 'callout under a heading',
    markdown: '# H\n> [!tip]\n> d',
    canonical: '# H\n\n> [!tip]\n> d'
  },
  {
    name: 'callout under a list item',
    markdown: '- a\n> [!tip]-\n> d',
    canonical: '- a\n\n> [!tip]-\n> d'
  },
  {
    name: 'callout under a table',
    markdown: '| a |\n| - |\n| 1 |\n> [!tip]\n> d',
    canonical: '| a |\n| - |\n| 1 |\n\n> [!tip]\n> d'
  },
  {
    name: 'callout line without its space',
    markdown: '> [!note]\n> body\n>more',
    canonical: '> [!note]\n> body\n> more'
  },
  {
    name: 'callout after a quote and its lazy line',
    markdown: '> a\nlazy\n> [!tip]\n> d',
    canonical: '> a\n> lazy\n\n> [!tip]\n> d'
  },
  { name: 'math under a heading', markdown: '# H\n$$\ny\n$$', canonical: '# H\n\n$$\ny\n$$' },
  { name: 'math above a heading', markdown: '$$\ny\n$$\n# H', canonical: '$$\ny\n$$\n\n# H' },
  // The parser ends a paragraph before a line with a setext underline below it.
  {
    name: 'math above a setext heading',
    markdown: '$$\ny\n$$\nH\n---',
    canonical: '$$\ny\n$$\n\n## H'
  },
  {
    name: 'math above a setext heading underlined with equals',
    markdown: '$$\ny\n$$\nH\n===',
    canonical: '$$\ny\n$$\n\n# H'
  },
  { name: 'math under a list item', markdown: '- a\n$$\ny\n$$', canonical: '- a\n\n$$\ny\n$$' },
  {
    name: 'math under a callout',
    markdown: '> [!info]\n> c\n$$\ny\n$$',
    canonical: '> [!info]\n> c\n\n$$\ny\n$$'
  },
  {
    name: 'math under a fence',
    markdown: '```js\nx\n```\n$$\ny\n$$',
    canonical: '```js\nx\n```\n\n$$\ny\n$$'
  },
  {
    name: 'math under a table',
    markdown: '| a |\n| - |\n| 1 |\n$$\ny\n$$',
    canonical: '| a |\n| - |\n| 1 |\n\n$$\ny\n$$'
  },
  { name: 'math fences inside a paragraph stay its text', markdown: 'text\n$$\nx\n$$' },
  // An image the parser lifts or reads indented is written on a line of its
  // own, which the next seed reads as the marker block it spells.
  {
    name: 'youtube image inside text',
    markdown: 'see ![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)',
    canonical: 'see\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)'
  },
  {
    name: 'indented whiteboard line',
    markdown: 'a\n\n  ![whiteboard](memry://canvas/abc)',
    canonical: 'a\n\n![whiteboard](memry://canvas/abc)'
  },
  { name: 'image without an address', markdown: '![x]()', canonical: '![x](<>)' },
  { name: 'file marker whose JSON does not read', markdown: '<!-- file:{bad} -->' },
  {
    name: 'bold run around a lifted image',
    markdown: '**see ![x](attachments/x.png)** now',
    canonical: '**see**  now\n\n![x](attachments/x.png)'
  },
  // A table row is one line, so a backslash ending it is the last cell's text,
  // which the hard-break mask took.
  {
    name: 'header row ending in a backslash',
    markdown: '| a \\\n|---|\n| b |',
    canonical: '| a \\\\ |\n| ---- |\n| b    |'
  },
  {
    name: 'body row ending in a backslash',
    markdown: '| a |\n|---|\n| b \\\n| c |',
    canonical: '| a    |\n| ---- |\n| b \\\\ |\n| c    |'
  },
  // A blank line ending a note came back one line longer on every write: the
  // writer spelled a trailing gap like a gap between two blocks.
  { name: 'blank line ending a note', markdown: 'Hello\n\n' },
  { name: 'two blank lines ending a note', markdown: 'Hello\n\n\n' },
  {
    name: 'blank lines after a toggle ending a note',
    markdown: `${serializeToggleBlock('Summary', 'Body line')}\n\n\n`
  },
  {
    // The colors marker sits between the gap and the toggle, and finding it
    // must not eat the gap on the way past.
    name: 'extra blank line before a colored toggle survives',
    markdown: `Before\n\n\n${serializeToggleBlock('Summary', 'Body line', '<!-- colors:{"backgroundColor":"blue"} -->')}`
  },
  {
    // No `<summary>` at all is the other way readToggleRegion declines, and
    // the open line is dropped by the same parser (#1883).
    name: 'unterminated toggle with no summary keeps its open line',
    markdown: '<details data-memry-toggle>\n\nBody'
  },
  {
    name: 'unterminated expanded toggle keeps its open and summary lines',
    markdown: '<details data-memry-toggle open>\n<summary>Unterminated</summary>\n\nBody'
  },
  {
    // A `<details>` without our attribute is somebody else's bytes — Obsidian's
    // usually. It was never claimed as a toggle, and it was never preserved
    // either: all three markup lines went to the same parser that drops raw
    // HTML, so a hand-written collapsible section came back as its body alone.
    name: 'foreign details block stays the bytes its author wrote',
    markdown: '<details>\n<summary>Foreign</summary>\n\nBody\n\n</details>'
  },
  {
    name: 'orphan closing details tag stays literal markdown',
    markdown: 'Body\n\n</details>'
  },
  {
    // A backslash already in front of a bracket pairs with the escape the
    // splitter adds, so `\<` became `\\<`: one literal backslash, and `<path>`
    // raw again for the parser to drop.
    name: 'declined details markup keeps a backslash next to its bracket',
    markdown: '<details data-memry-toggle>\n<summary>C:\\<path></summary>\n\nBody'
  },
  {
    name: 'declined details markup keeps a backslash that ends the line',
    markdown: '<details data-memry-toggle>\n<summary>ends\\</summary>\n\nBody'
  },
  {
    // The other side of that fix: doubling every backslash must not change a
    // line whose backslashes are nowhere near a bracket. This case passes
    // before and after, and fails if the escaping ever over-reaches.
    name: 'declined details markup keeps a backslash away from its bracket',
    markdown: '<details>\n<summary>C:\\Users\\me</summary>\n\nBody\n\n</details>'
  },
  // The parser drops a `<details>` line as raw HTML, so in a quote, a callout
  // or a heading the markup went as it did in a paragraph before #1883.
  {
    name: 'details markup in a quote',
    markdown: '> <details>\n> <summary>O</summary>\n>\n> ob\n>\n> </details>'
  },
  {
    name: 'details markup in a one-paragraph quote',
    markdown: '> <details>\n> <summary>O</summary>'
  },
  { name: 'details markup in a callout', markdown: '> [!info]\n> <details>\n>\n> b' },
  {
    name: 'details lines under a quote line',
    markdown: '> q\n<details>\n<summary>O</summary>\n\nob\n\n</details>',
    canonical: '> q\n> <details>\n> <summary>O</summary>\n\nob\n\n</details>'
  },
  // A quote's paragraph runs on past its details line, which is text, so the
  // image on its lazy line was dropped with the flat quote.
  {
    name: 'details markup quote line, then a lazy line holding an image',
    markdown: '> <details>\nsee ![x](u)',
    canonical: '> <details>\n> see\n>\n> ![x](u)'
  },
  // The writer spells a break after the markup as two spaces, which hid the
  // line from the escape, and the parser dropped it.
  {
    name: 'details markup quote line ending in a hard break',
    markdown: '> <details>\n<br>b',
    canonical: '> <details>  \n> b'
  },
  // Three breaks or more are written `<br>`, on the markup's own line.
  {
    name: 'details markup line before three breaks',
    markdown: '<details>\n<br>b',
    canonical: '<details><br><br><br>b'
  },
  {
    name: 'details closing tag before three breaks',
    markdown: '<details>\n<summary>S</summary>\n\nb\n\n</details>\n<br>b',
    canonical: '<details>\n<summary>S</summary>\n\nb\n\n</details><br><br><br>b'
  },
  { name: 'details closing tag as a heading', markdown: '## </details>' },
  {
    name: 'details closing tag over a setext underline',
    markdown: '<details>\n<summary>O</summary>\n\nob\n\n</details>\n---',
    canonical: '<details>\n<summary>O</summary>\n\nob\n\n## </details>'
  }
]

const mathCases: RoundtripCase[] = [
  { name: 'math block', markdown: serializeMathBlock('E = mc^2') },
  {
    name: 'multi-line math block',
    markdown: serializeMathBlock('\\begin{aligned}\na &= b + c \\\\\nd &= e\n\\end{aligned}')
  },
  {
    // The block a slash-menu insert writes before anything is typed. It must
    // survive a save/open cycle as a block, not decay into two `$$` lines.
    name: 'empty math block',
    markdown: serializeMathBlock('')
  },
  {
    // Backslashes, braces, `_` and `^` are markdown-significant everywhere else
    // in a note; inside the fence nothing may be escaped.
    name: 'math block with emphasis characters in its source',
    markdown: serializeMathBlock('\\frac{a_1}{b^2} \\cdot \\sum_{i=0}^{n} x_i')
  },
  {
    name: 'math block between paragraphs',
    markdown: `Before\n\n${serializeMathBlock('x^2 + y^2 = z^2')}\n\nAfter`
  },
  {
    name: 'math block in a toggle body',
    markdown: serializeToggleBlock('Summary', serializeMathBlock('E = mc^2'))
  },
  {
    // `$$` is somebody else's notation too. A one-line span is not the shape
    // Memry writes, so it stays the paragraph its author wrote.
    name: 'one-line $$ span passes through untouched',
    markdown: 'Einstein wrote $$E = mc^2$$ in 1905.'
  },
  {
    name: 'a fence glued to the paragraph above it stays text',
    markdown: 'Cost\n$$\n5\n$$'
  },
  {
    name: 'an unterminated fence stays text',
    markdown: '$$\nE = mc^2'
  },
  {
    name: 'a math fence inside a code block stays code',
    markdown: '```text\n$$\nE = mc^2\n$$\n```'
  }
]

/**
 * Table bytes are the form the serializers emit — remark pads every cell to the
 * column width, so the canonical form of a table is the padded one.
 */
function tableOf(header: [string, string], row: [string, string]): string {
  const width = (i: 0 | 1): number => Math.max(header[i].length, row[i].length, 3)
  const pad = (text: string, i: 0 | 1): string => text.padEnd(width(i))
  return [
    `| ${pad(header[0], 0)} | ${pad(header[1], 1)} |`,
    `| ${'-'.repeat(width(0))} | ${'-'.repeat(width(1))} |`,
    `| ${pad(row[0], 0)} | ${pad(row[1], 1)} |`
  ].join('\n')
}

const containerCases: RoundtripCase[] = [
  {
    // A cell serializes its inline content through ProseMirror's `toDOM`, which
    // BlockNote builds from `render` — so before #1865 the renderer's rich
    // linkMention chip was the serializer here, and this row came back as
    // `[example.com](https://example.com/plain)`: the token, and the domain,
    // title, favicon and siteName riding on it, gone from disk. The date
    // mention shares the row because it always survived — its renderer render
    // emits the token — which is what makes the mention half the measurement
    // rather than a guess about tables in general.
    name: 'mention and date tokens in table cells',
    markdown: tableOf(['a', 'b'], [mention('https://example.com/plain'), date(dateMentionData())])
  },
  {
    // Same hole, first instance: the rich wikiLink render emits the ALIAS, so
    // `[[Roadmap]]` was written back as bare `Roadmap` and the link never came
    // back. `#work` is here for the same reason the date mention is above — an
    // unstyled hash tag's render is already its own text, so it survived, and a
    // row where one cell breaks and the other does not is what pins the cause
    // to the spec's render rather than to the table serializer.
    name: 'wiki link and hash tag in table cells',
    markdown: tableOf(['a', 'b'], ['[[Roadmap]]', '#work'])
  },
  {
    // The two inline nodes #1865 did not name. The checkbox is the one that
    // broke on the 0.51 serializer rewrite (`<input>` is neither element-with-
    // text nor text, so `| [x] task |` came back `| task |`); the image shares
    // the row because its render and its on-disk form happen to agree, which
    // makes it the control.
    name: 'inline checkbox and inline image in table cells',
    markdown: tableOf(['a', 'b'], ['[x] done', '![alt](img.png)'])
  },
  {
    // The escaped pipe is the only spelling of an aliased link that survives a
    // cell: 0.51's parser treats a bare `|` as the cell delimiter. On 0.47.1
    // this row was not a fixed point at all, so it is pinned now that it is.
    name: 'aliased wiki link and marked runs in table cells',
    markdown: tableOf(['a', 'b'], ['[[Roadmap\\|the plan]]', '**bold** *it* ~~s~~'])
  },
  {
    // The renderer's wiki-link paste rule used to promote the whole `<td>`,
    // dropping the bold around the link (#3191).
    name: 'marked wiki link in a table cell',
    markdown: tableOf(['a', 'b'], ['**[[A]]**', date(dateMentionData())])
  },
  {
    name: 'mention and date tokens in list items',
    markdown: `- ${mention('https://example.com/plain')}\n- ${date(dateMentionData())}`
  },
  {
    name: 'mention and date tokens in a toggle body',
    markdown: serializeToggleBlock(
      'Summary',
      `${mention('https://example.com/plain')} and ${date(dateMentionData())}`
    )
  },
  {
    name: 'wiki link, hash tag and mention in a sentence',
    markdown: `See [[Roadmap]] and #tag and ${mention('https://x.com')} inline.`
  },
  {
    name: 'callout inside a toggle body',
    markdown: serializeToggleBlock('Summary', serializeCalloutBlock('warning', 'Inside'))
  }
]

/**
 * A block indented under a list item, written with nesting markers. Both
 * pipelines read it back under its parent and write the same bytes (#2365).
 */
function nestedUnderBullet(child: string): string {
  return [
    '- parent',
    '<!-- memry:block-nesting-level=1 -->',
    child,
    '<!-- memry:block-nesting-level=0 -->'
  ].join('\n\n')
}

const nestedUnderListCases: RoundtripCase[] = [
  {
    name: 'callout nested under a list item',
    markdown: nestedUnderBullet(serializeCalloutBlock('info', 'Heads up'))
  },
  {
    name: 'task block nested under a list item',
    markdown: nestedUnderBullet('- [ ] a task {task:t1}')
  },
  {
    name: 'file marker nested under a list item',
    markdown: nestedUnderBullet(
      '<!-- file:{"url":"memry-file://local/v/a/x.pdf","name":"x.pdf","size":1234,"mimeType":"application/pdf"} -->'
    )
  },
  {
    name: 'youtube embed marker nested under a list item',
    markdown: nestedUnderBullet('![embed](https://www.youtube.com/watch?v=dQw4w9WgXcQ)')
  },
  {
    name: 'bookmark marker nested under a list item',
    markdown: nestedUnderBullet('![bookmark](https://example.com/a)')
  },
  // A callout, a quote or math indented in a list item read as BlockNote reads
  // it, a quote holding `[!info]` and a paragraph holding `$$`, and its
  // canonical form, under nesting markers, read as the block.
  {
    name: 'callout indented under a list item',
    markdown: '- a\n\n  > [!info]\n  > c',
    canonical: nestedUnderBullet('> [!info]\n> c').replace('- parent', '- a')
  },
  {
    name: 'math indented under a list item',
    markdown: '- a\n\n  $$\n  x\n  $$',
    canonical: nestedUnderBullet('$$\nx\n$$').replace('- parent', '- a')
  },
  {
    name: 'math indented under a numbered item',
    markdown: '1. a\n\n   $$\n   x\n   $$',
    canonical: nestedUnderBullet('$$\nx\n$$').replace('- parent', '1. a')
  },
  {
    name: 'math indented under a to-do item',
    markdown: '- [ ] t\n\n  $$\n  x\n  $$',
    canonical: nestedUnderBullet('$$\nx\n$$').replace('- parent', '- [ ] t')
  },
  {
    name: 'quote of two paragraphs indented under a list item',
    markdown: '- a\n\n  > x\n  >\n  > y',
    canonical:
      '- a\n\n<!-- memry:block-nesting-level=1 -->\n\n> x\n\n<!-- memry:block-nesting-level=2 -->\n\ny\n\n<!-- memry:block-nesting-level=0 -->'
  },
  {
    name: 'callout indented under a list item, then the next item',
    markdown: '- a\n\n  > [!info]\n  > c\n- b',
    canonical: `${nestedUnderBullet('> [!info]\n> c').replace('- parent', '- a')}\n\n- b`
  },
  {
    name: 'paragraph then a callout indented under a list item',
    markdown: '- a\n\n  para\n\n  > [!info]\n  > c',
    canonical: nestedUnderBullet('para\n\n> [!info]\n> c').replace('- parent', '- a')
  },
  {
    name: 'callout then an item indented under a list item',
    markdown: '- a\n\n  > [!info]\n  > c\n\n  - sub\n\nafter',
    canonical: `${nestedUnderBullet('> [!info]\n> c\n\n- sub').replace('- parent', '- a')}\n\nafter`
  },
  {
    name: 'quote line in a code block under a list item stays code',
    markdown: '- a\n\n  ```\n  > [!info]\n  ```',
    canonical: nestedUnderBullet('```\n> [!info]\n```').replace('- parent', '- a')
  },
  // The blocks after a claimed one went to the top level.
  {
    name: 'math then a paragraph nested under a list item',
    markdown: nestedUnderBullet('$$\nx\n$$\n\npara')
  },
  {
    name: 'callout then an item nested under a list item',
    markdown: nestedUnderBullet('> [!info]\n> c\n\n- sub')
  }
]

const blockMarkerCases: RoundtripCase[] = [
  {
    name: 'youtube embed marker',
    markdown: '![embed](https://www.youtube.com/watch?v=dQw4w9WgXcQ)'
  },
  {
    // Obsidian's form: claimed as a youtube embed, the empty alt kept.
    name: 'youtube embed with an empty alt',
    markdown: '![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)'
  },
  {
    name: 'youtube embed with a foreign alt',
    markdown: '![Embedded YouTube video](https://www.youtube.com/embed/dQw4w9WgXcQ)'
  },
  { name: 'bookmark marker', markdown: '![bookmark](https://example.com/a)' },
  {
    name: 'file marker',
    markdown:
      '<!-- file:{"url":"memry-file://local/v/a/x.pdf","name":"x.pdf","size":1234,"mimeType":"application/pdf"} -->'
  },
  { name: 'task block line', markdown: '- [ ] a task {task:t1}' },
  { name: 'centred paragraph', markdown: '<!-- align:center -->\nCentred' },
  { name: 'right-aligned heading', markdown: '<!-- align:right -->\n## Title' },
  { name: 'justified paragraph', markdown: '<!-- align:justify -->\nJustified' },
  {
    name: 'centred callout',
    markdown: `<!-- align:center -->\n${serializeCalloutBlock('info', 'Heads up')}`
  },
  {
    name: 'coloured callout',
    markdown: `<!-- colors:{"textColor":"red"} -->\n${serializeCalloutBlock('warning', 'Careful')}`
  },
  {
    name: 'table with a dragged column width',
    markdown: `<!-- table-layout:{"columnWidths":[120,null]} -->\n${tableOf(['Name', 'Status'], ['Ship', 'Done'])}`
  },
  {
    // The two table markers in on-disk order; a table can carry both and the
    // second pass has to reproduce that order exactly.
    name: 'table with cell colours and a dragged column width',
    markdown: [
      '<!-- table-colors:{"0:0":{"textColor":"red"}} -->',
      '<!-- table-layout:{"columnWidths":[120,null]} -->',
      tableOf(['Name', 'Status'], ['Ship', 'Done'])
    ].join('\n')
  },
  {
    name: 'table with aligned cells',
    markdown: `<!-- table-align:{"0:1":"center","1:1":"right"} -->\n${tableOf(['Name', 'Status'], ['Ship', 'Done'])}`
  },
  // The link-card marker (#2845): display settings of a wiki link that is the
  // whole of its paragraph. The seed leaves the link as text and the marker has
  // to promote it, or the settings are gone on the first open.
  {
    name: 'link card with every setting',
    markdown: '<!-- link-card:{"size":"medium","cover":true,"preview":true} -->\n[[Dune]]'
  },
  {
    name: 'link card with one setting',
    markdown: '<!-- link-card:{"size":"small"} -->\n[[Dune]]'
  },
  {
    name: 'link card keeps the alias and the bold mark',
    markdown: '<!-- link-card:{"cover":true} -->\n**[[Dune|the sequel]]**'
  },
  {
    name: 'link card between paragraphs, after an alignment marker',
    markdown:
      'Above\n\n<!-- align:center -->\n<!-- link-card:{"preview":true} -->\n[[Dune]]\n\nBelow with [[Arrakis]]'
  }
]

/**
 * A Mermaid diagram is a ```` ```mermaid ```` fence on disk (#1870), and the
 * fence is the whole compatibility story: it is what Obsidian, GitHub and
 * GitLab already render, and it is what a Memry build WITHOUT the block reads
 * back as a plain code block rather than as nothing at all.
 *
 * So what these cases pin is that the block is invisible to the file. The
 * source's own indentation is why there is more than one of them: BlockNote's
 * markdown parser indents the HTML it builds, and the repair that strips that
 * artifact out of prose had to learn that a diagram's bytes are literal —
 * without it `graph TD\n    A[Start]` came back one space short, and the note
 * was rewritten a space shorter on every open.
 */
const diagramCases: RoundtripCase[] = [
  {
    name: 'mermaid fence',
    markdown: '```mermaid\ngraph TD\n    A[Start] --> B[Stop]\n```'
  },
  {
    // Deeper and uneven indentation, which is where a per-line strip shows up
    // as a diagram that walks left one space at a time.
    name: 'mermaid fence with nested indentation',
    markdown:
      '```mermaid\nsequenceDiagram\n    Alice->>John: Hello\n        Note right of John: thinking\n    John-->>Alice: Great\n```'
  },
  {
    // What `/mermaid` leaves behind when the author clears the starter source.
    name: 'empty mermaid fence',
    markdown: '```mermaid\n```'
  },
  {
    // Two trailing spaces are a hard break in prose and two trailing spaces in
    // a diagram, so the mask has to give the spelling back here exactly as it
    // does inside a code fence.
    name: 'mermaid fence with trailing spaces',
    markdown: '```mermaid\ngraph TD  \n  A --> B\n```'
  },
  {
    name: 'mermaid fence between paragraphs',
    markdown: 'Before\n\n```mermaid\ngraph LR\n  A --> B\n```\n\nAfter'
  },
  {
    // The neighbour that must NOT be claimed. `runsBefore: ['codeBlock']` lets
    // the diagram's parse rule go first, so a fence tagged anything else has
    // to come back a code block with its language intact.
    name: 'javascript fence is not claimed by the diagram block',
    markdown: '```js\nconst a = 1\n```'
  }
]

/**
 * A whiteboard is `![whiteboard](memry://canvas/<id>)` on disk, claimed only
 * as a whole line pointing at a canvas id. What the cases around the plain
 * marker pin is the claim's edges: an image with the same alt text and an
 * ordinary URL is somebody's image, and a marker quoted in a code block is
 * documentation, not a board.
 */
const WHITEBOARD_ID = 'V1StGXR8_Z5jdHi6B-myT'

const whiteboardCases: RoundtripCase[] = [
  { name: 'whiteboard marker', markdown: serializeWhiteboard(WHITEBOARD_ID) },
  {
    name: 'whiteboard between paragraphs',
    markdown: `Before\n\n${serializeWhiteboard(WHITEBOARD_ID)}\n\nAfter`
  },
  {
    name: 'whiteboard in a toggle body',
    markdown: serializeToggleBlock('Summary', serializeWhiteboard(WHITEBOARD_ID))
  },
  {
    name: 'a whiteboard alt text on a non-canvas url stays an image',
    markdown: '![whiteboard](https://example.com/board.png)'
  },
  {
    name: 'a whiteboard marker inside a code block stays code',
    markdown: `\`\`\`text\n${serializeWhiteboard(WHITEBOARD_ID)}\n\`\`\``
  }
]

/**
 * A view block is a ```` ```memry-view ```` fence holding its definition as
 * JSON (#2488). In every pipeline it is a plain `codeBlock` — only the desktop
 * renderer draws it as a live list — so these cases pin that the fence and the
 * two-space JSON inside it come back byte for byte, which is what lets an older
 * build and Obsidian carry the block as code without touching it.
 */
const viewBlockCases: RoundtripCase[] = [
  {
    name: 'memry-view fence',
    markdown:
      '```memry-view\n{\n  "source": {\n    "kind": "tag",\n    "tag": "inbox-thought"\n  },\n  "layout": "list"\n}\n```'
  },
  {
    // Escaped quotes inside a filter string, and a template variable that a
    // journal template resolves when the day is created.
    name: 'memry-view fence with a filter and a template variable',
    markdown:
      '```memry-view\n{\n  "source": {\n    "kind": "vault"\n  },\n  "filters": "created after \\"{{date:YYYY-MM-DD}}\\""\n}\n```'
  },
  {
    name: 'empty memry-view fence',
    markdown: '```memry-view\n```'
  },
  {
    name: 'memry-view fence between paragraphs',
    markdown: 'Today\n\n```memry-view\n{"source":{"kind":"vault"}}\n```\n\nLater'
  }
]

/**
 * A portal is a ```` ```memry-portal ```` fence holding its definition as JSON.
 * Like the view block it is a plain `codeBlock` in every pipeline, so the fence
 * and its JSON, unknown keys included, come back byte for byte.
 */
const portalCases: RoundtripCase[] = [
  {
    name: 'memry-portal fence targeting a whole note',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001"\n}\n```'
  },
  {
    name: 'memry-portal fence with a collapsed root',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001",\n  "blocks": [\n    "k3x9a2"\n  ]\n}\n```'
  },
  {
    name: 'memry-portal fence with several roots',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001",\n  "blocks": [\n    "k3x9a2",\n    "p8m2qa"\n  ]\n}\n```'
  },
  {
    name: 'memry-portal fence with show-mode open',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001",\n  "blocks": [\n    "k3x9a2"\n  ],\n  "open": {\n    "k3x9a2": {\n      "show": [\n        "n4c8x1"\n      ]\n    }\n  }\n}\n```'
  },
  {
    name: 'memry-portal fence with hide-mode and nested open',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001",\n  "blocks": [\n    "k3x9a2"\n  ],\n  "open": {\n    "k3x9a2": {\n      "hide": [\n        "b9x1"\n      ]\n    },\n    "n4c8x1": {\n      "hide": []\n    }\n  }\n}\n```'
  },
  {
    name: 'memry-portal fence on a whole note with a hide list',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001",\n  "hide": [\n    "k3x9a2",\n    "p8m2qa"\n  ]\n}\n```'
  },
  {
    name: 'memry-portal search fence',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "search": {\n    "text": "exam",\n    "tag": "bio",\n    "limit": 50\n  }\n}\n```'
  },
  {
    name: 'memry-portal fence keeps keys a build does not know',
    markdown:
      '```memry-portal\n{\n  "v": 1,\n  "note": "9f1c2d3e-0000-4000-8000-000000000001",\n  "blocks": [\n    "k3x9a2"\n  ],\n  "layout": {\n    "future": true\n  }\n}\n```'
  },
  {
    name: 'memry-portal fence between paragraphs',
    markdown: 'Before\n\n```memry-portal\n{"v":1,"note":"n1"}\n```\n\nAfter'
  },
  {
    name: 'a block whose text ends with an anchor',
    markdown: 'Read this chapter ^chl-7f2a'
  }
]

/**
 * Spellings Memry never writes, from files it did not author (#1915). The
 * block tree cannot tell `* One` from `- One`, so `canonical` here records
 * the house style an EDITED region comes back in. What an untouched document
 * comes back as is the author's bytes, asserted by the source-preserving layer
 * both suites run over every case in this corpus.
 */
const foreignSpellingCases: RoundtripCase[] = [
  { name: 'asterisk bullets', markdown: '* One\n* Two', canonical: '- One\n- Two' },
  { name: 'plus bullets', markdown: '+ One\n+ Two', canonical: '- One\n- Two' },
  {
    name: 'underscore emphasis and strong',
    markdown: 'This is _em_ and __strong__.',
    canonical: 'This is *em* and **strong**.'
  },
  {
    name: 'setext heading',
    markdown: 'My Title\n========\n\nBody.',
    canonical: '# My Title\n\nBody.'
  },
  { name: 'setext level-two heading', markdown: 'Sub\n---\n\nBody.', canonical: '## Sub\n\nBody.' },
  {
    name: 'dash thematic break',
    markdown: 'Above\n\n---\n\nBelow',
    canonical: 'Above\n\n***\n\nBelow'
  },
  { name: 'list glued to its paragraph', markdown: 'Text:\n- Item', canonical: 'Text:\n\n- Item' },
  { name: 'four-space nested list indent', markdown: '- a\n    - b', canonical: '- a\n  - b' },
  { name: 'trailing space after a heading', markdown: '# Title ', canonical: '# Title' },
  {
    name: 'list glued to a bold line',
    markdown: '**Bold**\n- Item',
    canonical: '**Bold**\n\n- Item'
  }
]

/**
 * A task block keeps its line as a `title` string, not as inline content, so
 * a title holding markup has to come back from the source line itself. Read
 * from the parsed inline nodes, `**Dune** [[Dune (2021)]]` came back `Dune `
 * and that was written to disk when no task row repaired it.
 */
const taskLineCases: RoundtripCase[] = [
  {
    name: 'task line with bold and a wiki link',
    markdown: '- [ ] **Dune** [[Dune (2021)]] x {task:t1}'
  },
  {
    name: 'task line with a link',
    markdown: '- [ ] Read the [lease](https://example.com/lease) {task:t1}'
  },
  { name: 'task line with inline code', markdown: '- [x] Run `pnpm test` first {task:t1}' },
  {
    name: 'task line with a colour span',
    markdown: '- [ ] Buy <span style="color:red">red</span> paint {task:t1}'
  }
]

/**
 * A checkbox kept as a checkbox carries `{check}` at the end of its line, the
 * `plain` prop in the document (`@memry/shared/plain-checkbox`). The marker is
 * stripped on the way in and written back on the way out, so an untouched line
 * must come back byte for byte, whatever else is on it.
 */
const plainCheckboxCases: RoundtripCase[] = [
  { name: 'plain checkbox', markdown: '- [ ] Passport {check}' },
  { name: 'ticked plain checkbox with bold', markdown: '- [x] Pack **the** passport {check}' },
  { name: 'empty plain checkbox', markdown: '- [ ] {check}' },
  {
    name: 'plain checkbox beside an ordinary one',
    markdown: '- [ ] Passport {check}\n- [ ] Book flights'
  },
  { name: 'canceled checkbox', markdown: '- [ ] Old errand {canceled}' },
  { name: 'plain canceled checkbox', markdown: '- [ ] Passport {check} {canceled}' }
]

/**
 * An image inside a paragraph or a heading, the shape importers such as
 * OneNote write (#2537). The editor has no inline image outside a table cell,
 * so the parse lifts each one into its own image block after the block it sat
 * in, and house style writes it there. A link around the image stays in the
 * text block with the alt text as its label, so the link target is kept too.
 */
const inlineImageCases: RoundtripCase[] = [
  {
    name: 'image after the text of a paragraph',
    markdown: 'Caption ![photo.png](attachments/photo.png)',
    canonical: 'Caption\n\n![photo.png](attachments/photo.png)'
  },
  {
    name: 'image between the words of a paragraph',
    markdown: 'Before ![photo.png](attachments/photo.png) after\nnext line',
    canonical: 'Before after\nnext line\n\n![photo.png](attachments/photo.png)'
  },
  {
    name: 'plain and linked images in one paragraph keep their order',
    markdown: 'See ![a.png](a.png) and [![b.png](b.png)](https://example.com/b)',
    canonical: 'See and [b.png](https://example.com/b)\n\n![a.png](a.png)\n\n![b.png](b.png)'
  },
  {
    name: 'linked image in a heading',
    markdown: '## [![logo.png](attachments/logo.png)](https://example.com/home)',
    canonical: '## [logo.png](https://example.com/home)\n\n![logo.png](attachments/logo.png)'
  },
  // In a list item the image becomes the item's child block. A quote cannot
  // hold an item's child blocks, so there it follows the item.
  {
    name: 'image between the words of a list item',
    markdown: '- a ![photo.png](attachments/photo.png) b\n- c',
    canonical:
      '- a b\n\n<!-- memry:block-nesting-level=1 -->\n\n![photo.png](attachments/photo.png)\n\n<!-- memry:block-nesting-level=0 -->\n\n- c'
  },
  {
    name: 'image in a quote line',
    markdown: '> a ![photo.png](attachments/photo.png) b',
    canonical: '> a b\n>\n> ![photo.png](attachments/photo.png)'
  },
  {
    name: 'image in a quoted list item',
    markdown: '> - a\n>   - b ![photo.png](attachments/photo.png)\n> - c',
    canonical: '> - a\n>   - b\n>\n> ![photo.png](attachments/photo.png)\n>\n> - c'
  },
  // An item or heading holding only an image keeps its empty line, which the
  // parser read as the text `*` or `#`.
  {
    name: 'list item holding only an image',
    markdown: '- ![photo.png](attachments/photo.png)',
    canonical:
      '-\n\n<!-- memry:block-nesting-level=1 -->\n\n![photo.png](attachments/photo.png)\n\n<!-- memry:block-nesting-level=0 -->'
  },
  {
    name: 'numbered item holding only an image',
    markdown: '1. ![photo.png](attachments/photo.png)',
    canonical:
      '1.\n\n<!-- memry:block-nesting-level=1 -->\n\n![photo.png](attachments/photo.png)\n\n<!-- memry:block-nesting-level=0 -->'
  },
  {
    name: 'heading holding only an image',
    markdown: '# ![photo.png](attachments/photo.png)',
    canonical: '#\n\n![photo.png](attachments/photo.png)'
  },
  { name: 'image address with a space', markdown: '![photo](<attachments/a b.png>)' },
  {
    name: 'image in a callout list item',
    markdown: '> [!note]\n> - a ![photo.png](attachments/photo.png) b',
    canonical: '> [!note]\n> - a b\n>\n> ![photo.png](attachments/photo.png)'
  }
]

/**
 * HTML comments (AF-015) and Obsidian `%%` comments (BBF-26): an `htmlComment`
 * node holds each one, so the bytes come back in house style too, wherever the
 * comment sat.
 */
const htmlCommentCases: RoundtripCase[] = [
  { name: 'comment on a line of its own', markdown: '<!-- hidden [[Alpha]] -->\n\nText' },
  {
    name: 'comment directly above a heading',
    markdown: '<!-- hidden [[Alpha]] -->\n# Heading',
    canonical: '<!-- hidden [[Alpha]] -->\n\n# Heading'
  },
  { name: 'comment glued under a line', markdown: 'Line to edit.\n<!-- under it [[Gamma]] -->' },
  { name: 'comment inside a line', markdown: 'Before <!-- inline [[Delta]] --> after' },
  {
    name: 'multi-line comment holding a blank line, a heading and a fence',
    markdown: '<!--\nDraft [[Epsilon]]\n\n## Inside\n\n```js\nconst x = 1\n```\n-->\n\nText'
  },
  { name: 'comment in a list item', markdown: '- item <!-- li -->\n- two' },
  {
    name: 'comment in a table cell',
    markdown: '| a             | b |\n| ------------- | - |\n| 1 <!-- td --> | 2 |'
  },
  { name: 'comment in a code span stays code', markdown: 'Use `<!-- x -->` here.' },
  { name: 'unclosed <!-- opening the note (BBF-101)', markdown: '<!-- never closes\nmore [[F]]' },
  { name: 'unclosed <!-- after a paragraph (BBF-101)', markdown: 'Top\n\n<!-- open\n\n# Heading' },
  { name: 'comment inside bold (BBF-52)', markdown: '**a <!-- b [[Alpha]] --> c**' },
  { name: 'obsidian comment inside italic (BBF-52)', markdown: '*a %% b %% c*' },
  { name: 'italic nested in bold (BBF-62)', markdown: '**alpha *x y* omega**' },
  { name: 'bold nested in italic (BBF-62)', markdown: '*alpha **x** omega*' },
  // Three stars in a row read as bold italic, so a run whose edge meets an
  // inner run's stars came back as text with stray stars.
  { name: 'italic sentence opening with bold', markdown: '_**Note:** this matters_' },
  { name: 'italic ending in bold', markdown: 'x _this **matters**_ y' },
  { name: 'italic with bold at both ends', markdown: '_**a** b **c**_' },
  {
    name: 'bold ending in italic',
    markdown: '**this _matters_**',
    canonical: '__this *matters*__'
  },
  { name: 'italic ending in bold before a word', markdown: 'a _b **c**_d' },
  { name: 'bold opening with italic', markdown: '**_x_ y**', canonical: '***x* y**' },
  // An escaped star at a run's edge meets no delimiter, and an underscore in
  // the block would pair with underscore delimiters unless it is escaped.
  { name: 'italic run ending in an escaped star', markdown: '*a\\**' },
  { name: 'bold run ending in an escaped star', markdown: '**a\\***' },
  // Runs side by side whose stars would touch read as bold italic.
  { name: 'italic run then a bold run', markdown: '*a*__b__' },
  // A run's delimiters are written around the link that continues it, so the
  // `!` before them sits against the `[`.
  { name: 'escaped image mark before a link in a bold run', markdown: '**c \\![x](y)**' },
  { name: 'bold run then an italic run', markdown: '**a**_b_' },
  { name: 'italic run then a bold run in a quote of blocks', markdown: '> *a*__b__\n>\n> z' },
  { name: 'escaped edge star beside a word underscore', markdown: '*a\\** b_c' },
  { name: 'underscore line above an italic run opening with bold', markdown: '\\_\n_**a** b_' },
  {
    name: 'underscore inside an italic run opening with bold',
    markdown: '_**Note:** use snake\\_case_'
  },
  {
    name: 'underscore line in a quote above an italic run',
    markdown: '> \\_\n> *a\\**\n>\n> z',
    canonical: '> _\n> *a\\**\n>\n> z'
  },
  {
    name: 'bold stops at a code span (BBF-62)',
    markdown: '**`a` x `c`**',
    canonical: '`a` **x** `c`'
  },
  { name: 'bold run past a link (BBF-62)', markdown: '**[a](https://example.com) x c**' },
  { name: 'link with italic text inside bold (BBF-71)', markdown: '**[a *b*](https://e.com) c**' },
  {
    // House style spells every hard break with two trailing spaces (BBF-85).
    name: 'comment after a hard break after bold (BBF-76)',
    markdown: '**a**<br><!-- b --> c',
    canonical: '**a**  \n<!-- b --> c'
  },
  { name: 'html break inside a paragraph (BBF-85)', markdown: 'a<br>c', canonical: 'a  \nc' },
  {
    name: 'self-closing html break at a line end (BBF-85)',
    markdown: 'a<br />\nc',
    canonical: 'a  \nc'
  },
  { name: 'html break inside a code span (BBF-85)', markdown: '`a <br>c` d' },
  { name: 'html break between spaces (BBF-85)', markdown: 'a <br> b', canonical: 'a  \nb' },
  { name: 'two html breaks in a row (BBF-85)', markdown: 'a<br><br>b', canonical: 'a  \nb' },
  {
    name: 'html break and a trailing hard break on one line (BBF-85)',
    markdown: 'a<br>b  \nc',
    canonical: 'a  \nb  \nc'
  },
  { name: 'html break inside bold (BBF-85)', markdown: '**a<br>b**', canonical: '**a  \nb**' },
  // A break closing a run at a paragraph's end was written inside the run's
  // delimiters, which the writer trims, or after them, as a blank line.
  { name: 'bold run then a break ending a paragraph', markdown: '**a**<br>' },
  { name: 'bold run then a break between paragraphs', markdown: 'x\n\n**a**<br>\n\ny' },
  { name: 'bold run ending in two breaks', markdown: '**a<br>**', canonical: '**a**<br><br>' },
  { name: 'italic run ending in a soft break', markdown: '*a\n*', canonical: '*a*<br>' },
  { name: 'strike run ending in a soft break', markdown: '~~a\n~~', canonical: '~~a~~<br>' },
  // The space before such a break went outside the run on the next seed.
  { name: 'italic run ending in a space and a break', markdown: '*a \n*b', canonical: '*a* \nb' },
  {
    name: 'italic run ending a paragraph in a space and a break',
    markdown: '_a \n_',
    canonical: '*a* <br>'
  },
  {
    // In a quote the tag keeps the soft break it always parsed to.
    name: 'html break inside a quote stays soft (BBF-85)',
    markdown: '> a<br>b',
    canonical: '> a\n> b'
  },
  {
    // A lazy continuation line belongs to the quote above it.
    name: 'html break on a lazy quote line stays soft (BBF-85)',
    markdown: '> a\nb<br>c',
    canonical: '> a\n> b\n> c'
  },
  // The flat quote dropped an image on its lazy line, and a quote of blocks
  // ended at one.
  {
    name: 'image on a lazy quote line',
    markdown: '> q\nsee ![x](https://e.com/a.png)',
    canonical: '> q\n> see\n>\n> ![x](https://e.com/a.png)'
  },
  {
    name: 'lazy line after a quote of blocks',
    markdown: '> q\n>\n> r\nlazy',
    canonical: '> q\n>\n> r\n> lazy'
  },
  {
    name: 'line after a quoted heading is no lazy line',
    markdown: '> # h\nz',
    canonical: '> # h\n\nz'
  },
  { name: 'hard break inside a quote (BBF-99)', markdown: '> a  \n> b' },
  {
    name: 'backslash hard break inside a quote (BBF-99)',
    markdown: '> a\\\n> b',
    canonical: '> a  \n> b'
  },
  { name: 'hard break inside a list item (BBF-99)', markdown: '- a  \n  b' },
  {
    name: 'hard break before a lazy list line (BBF-99)',
    markdown: '- a  \nb',
    canonical: '- a  \n  b'
  },
  {
    name: 'hard breaks in an ordered list item (BBF-99)',
    markdown: '1. a  \n   b\\\n   c',
    canonical: '1. a  \n   b  \n   c'
  },
  { name: 'soft break in a list item next to a hard one (BBF-99)', markdown: '- a  \n  b\n- c' },
  { name: 'hard break in a task list item (BBF-99)', markdown: '- [ ] a  \n  b' },
  { name: 'hard break in a nested list item (BBF-99)', markdown: '- a\n  - b  \n    c' },
  {
    // An ATX heading is one line, so the next line is a paragraph of its own.
    name: 'trailing spaces on a heading (BBF-99)',
    markdown: '# h  \nx',
    canonical: '# h\n\nx'
  },
  {
    // The link splits at a break in its text, as it does for a soft break.
    name: 'hard break inside link text (BBF-103)',
    markdown: '[a  \nb](u)',
    canonical: '[a](u)  \n[b](u)'
  },
  {
    name: 'backslash hard break inside link text mid-paragraph (BBF-103)',
    markdown: 'p [a\\\nb](u) q',
    canonical: 'p [a](u)  \n[b](u) q'
  },
  { name: 'hard break inside image alt text (BBF-103)', markdown: '![a  \nb](i.png)' },
  // A break in link text splits the link; marks stay whole and no space grows (BBF-104).
  {
    name: 'soft break inside link text (BBF-104)',
    markdown: '[a\nb](u)',
    canonical: '[a](u)\n[b](u)'
  },
  { name: 'soft break between two links (BBF-104)', markdown: '[a](u)\n[b](u)' },
  { name: 'soft break after a link (BBF-104)', markdown: '[a](u)\nb' },
  {
    name: 'soft break inside link text mid-paragraph (BBF-104)',
    markdown: 'p [a\nb](u) q',
    canonical: 'p [a](u)\n[b](u) q'
  },
  {
    name: 'italic before a soft break inside link text (BBF-104)',
    markdown: '[*a*\nb](u)',
    canonical: '*[a](u)*\n[b](u)'
  },
  {
    name: 'bold before a hard break inside link text (BBF-104)',
    markdown: '[**a**  \nb](u)',
    canonical: '**[a](u)**  \n[b](u)'
  },
  {
    name: 'code span before a hard break inside link text (BBF-104)',
    markdown: '[`a`  \nb](u)',
    canonical: '[`a`](u)  \n[b](u)'
  },
  // A code span in link text keeps its link (BBF-105).
  { name: 'code span as link text (BBF-105)', markdown: '[`a`](u)' },
  { name: 'code span as link text mid-line (BBF-105)', markdown: 'x [`a`](u)' },
  { name: 'code span then text in link text (BBF-105)', markdown: '[`a` b](u)' },
  { name: 'code span with a backtick in link text (BBF-105)', markdown: '[``a`b``](u)' },
  { name: 'code span with markdown syntax in link text (BBF-105)', markdown: '[`a*b_[c]`](u)' },
  {
    name: 'bold code span in link text (BBF-105)',
    markdown: '[**`a`**](u)',
    canonical: '**[`a`](u)**'
  },
  {
    name: 'code span before a soft break in link text (BBF-105)',
    markdown: '[`a`\nb](u)',
    canonical: '[`a`](u)\n[b](u)'
  },
  {
    name: 'bold across a soft break inside link text (BBF-104)',
    markdown: '[**a\nb**](u)',
    canonical: '**[a](u)\n[b](u)**'
  },
  // A soft break in list-item link text stays one link, no blank line (BBF-106).
  { name: 'soft break inside list-item link text (BBF-106)', markdown: '- [a\nb](u)' },
  { name: 'soft break inside list-item link text mid-line (BBF-106)', markdown: '- x [a\nb](u) y' },
  { name: 'two soft breaks inside list-item link text (BBF-106)', markdown: '1. [a\nb\nc](u)' },
  { name: 'soft break inside task-item link text (BBF-106)', markdown: '- [ ] [a\nb](u)' },
  {
    name: 'soft break inside nested list-item link text (BBF-106)',
    markdown: '- p\n  - [a\nb](u)'
  },
  // A list in a quote or a callout keeps its markers and the link (BBF-110).
  { name: 'list in a quote (BBF-110)', markdown: '> - a\n> - b' },
  { name: 'soft break in quoted list-item link text (BBF-110)', markdown: '> - [a\n> b](u)' },
  {
    name: 'lazy soft break in quoted list-item link text (BBF-110)',
    markdown: '> - [a\nb](u)',
    canonical: '> - [a\n> b](u)'
  },
  {
    name: 'soft break in foreign callout list-item link text (BBF-110)',
    markdown: '> [!danger]\n>\n> - [a\n> b](u)'
  },
  {
    name: 'lazy soft break in foreign callout list-item link text (BBF-110)',
    markdown: '> [!danger]\n> - [a\nb](u)',
    canonical: '> [!danger]\n>\n> - [a\n> b](u)'
  },
  {
    // A Memry callout whose body opens on a list has an empty own line and
    // writes the list directly under the marker, as `callout holding a bullet
    // list` does.
    name: 'soft break in callout list-item link text (BBF-110)',
    markdown: '> [!note]\n> - [a\n> b](u)'
  },
  {
    name: 'lazy soft break in callout list-item link text (BBF-110)',
    markdown: '> [!note]\n> - [a\nb](u)',
    canonical: '> [!note]\n> - [a\n> b](u)'
  },
  {
    name: 'blank line before a callout list normalizes away',
    markdown: '> [!note]\n>\n> - [a\n> b](u)',
    canonical: '> [!note]\n> - [a\n> b](u)'
  },
  // A fence in a quote stays a fence: `- ` inside it is code, not a list, and
  // an untagged fence stays untagged (BBF-113). A line after the closed fence
  // continues no paragraph, so it is a paragraph of its own.
  {
    name: 'quoted fence, lazy line (BBF-113)',
    markdown: '> ```\n> - x\n> ```\nz',
    canonical: '> ```\n> - x\n> ```\n\nz'
  },
  {
    name: 'quoted item, bare fence (BBF-113)',
    markdown: '> - a\n> ```\n> b\n> ```',
    canonical: '> - a\n>\n> ```\n> b\n> ```'
  },
  { name: 'quoted item, gap, bare fence (BBF-113)', markdown: '> - a\n>\n> ```\n> b\n> ```' },
  // An untagged fence stays untagged wherever it sits, the quoted one and the
  // top-level one beside it alike (BBF-114).
  { name: 'bare fence (BBF-114)', markdown: '```\nc\n```' },
  {
    name: 'bare fence beside a quoted bare fence (BBF-114)',
    markdown: '> a\n>\n> ```\n> b\n> ```\n\n```\nc\n```'
  },
  {
    name: 'bare fence beside a quoted item and bare fence (BBF-114)',
    markdown: '> - a\n>\n> ```\n> b\n> ```\n\n```\nc\n```'
  },
  // Shapes the join leaves alone keep main's output (BBF-106).
  {
    name: 'escaped bracket before a soft break in a list item (BBF-106)',
    markdown: '- [a\\]\nb](u)',
    canonical: '- [a]\n\nb](u)'
  },
  {
    name: 'link title after a soft break in list-item link text (BBF-106)',
    markdown: '- [a\nb](u "t")',
    canonical: '- [a\n\nb](u "t")'
  },
  {
    name: 'parenthesised url after a soft break in list-item link text (BBF-107)',
    markdown: '- [a\nb](u(y))'
  },
  // Balanced parentheses in a link address are written as they are (BBF-107).
  { name: 'parenthesised link address (BBF-107)', markdown: '[ab](https://e.com/x_(y))' },
  {
    name: 'parenthesised list-item link address (BBF-107)',
    markdown: '- [ab](https://e.com/x_(y))'
  },
  {
    name: 'soft break in list-item link text, parenthesised address (BBF-107)',
    markdown: '- [a\nb](https://e.com/x_(y))'
  },
  { name: 'nested parentheses in a link address (BBF-107)', markdown: '[a](u((y))z(w))' },
  // Backslash escapes in a link address are written as they are (BBF-108).
  { name: 'escaped parentheses in a link address (BBF-108)', markdown: '[a](u\\(y\\))' },
  { name: 'escaped underscore in a link address (BBF-108)', markdown: '[a](u\\_y)' },
  // A link title and a spaced address are written as they are (BBF-109).
  { name: 'double-quoted link title (BBF-109)', markdown: '[a](u "t")' },
  { name: 'single-quoted link title (BBF-109)', markdown: "[a](u 't')" },
  { name: 'parenthesised link title (BBF-109)', markdown: '[a](u (t))' },
  { name: 'link title on a full url (BBF-109)', markdown: '[a](https://e.com/x "T here")' },
  { name: 'angle-bracket address with a space (BBF-109)', markdown: '[a](<u (y)>)' },
  { name: 'angle brackets inside a link address (BBF-109)', markdown: '[a](u(<y>))' },
  { name: 'escaped space in a link address (BBF-111)', markdown: '[a](u\\ y)' },
  {
    name: 'placeholder-shaped text beside a link title (BBF-109)',
    markdown: 'MEMRYLNK0X and [a](u "t")'
  },
  {
    name: 'hard break after a soft break in list-item link text (BBF-106)',
    markdown: '- [a\nb  \nc](u)',
    canonical: '- [a\n\nb  \nc](u)'
  },
  {
    // The parser ends the item at the lazy line, so the `<br>` opens a
    // paragraph: a hard break, where it read a soft one the writer dropped.
    name: 'html break opening a list-item link text line (BBF-106)',
    markdown: '- [a\n<br>b](u)',
    canonical: '- [a\n\n<br><br>b](u)'
  },
  {
    name: 'html break opening a line under a list item',
    markdown: '- x\n<br>b',
    canonical: '- x\n\n<br><br>b'
  },
  // A paragraph of one break was written as nothing, a blank line.
  { name: 'html break alone as a paragraph', markdown: 'a\n\n<br>\n\nb' },
  { name: 'html break alone ending a note', markdown: 'a\n\n<br>' },
  { name: 'html break alone as the note', markdown: '<br>' },
  { name: 'html break alone under a list item', markdown: '- x\n<br>', canonical: '- x\n\n<br>' },
  {
    name: 'bold before a soft break inside list-item link text (BBF-106)',
    markdown: '- [**a**\nb](u)'
  },
  { name: 'leading space in link text mid-line (BBF-103)', markdown: 'x [ a](u) y' },
  { name: 'leading space in link text at line start (BBF-103)', markdown: '[ a](u)' },
  { name: 'leading space in link text after a hard break (BBF-103)', markdown: 'a  \n[ b](u)' },
  // A `<br>` in image alt text is never masked, so the tag is left alone there.
  { name: 'html break inside image alt text (BBF-85)', markdown: '![x<br>y](i.png)' },
  {
    name: 'html break in a table row with no leading pipe (BBF-85)',
    markdown: 'a | b\n--|--\nc<br>d | e',
    canonical: '| a      | b |\n| ------ | - |\n| c<br>d | e |'
  },
  {
    // CommonMark keeps a code span's one-sided space, so the line-start strip skips code.
    name: 'code span with a leading space after a hard break (BBF-76)',
    markdown: 'a  \n` x` y'
  },
  {
    // The cell break stays a break; the code span keeps its own leading space.
    name: 'code span with a leading space after a cell break (BBF-90)',
    markdown: '| h |\n| - |\n| a<br>` x` |',
    canonical: '| h         |\n| --------- |\n| a<br>` x` |'
  },
  {
    name: 'code span with two inner spaces in a cell (BBF-90)',
    markdown: '| h        |\n| -------- |\n| `a  b` c |'
  },
  {
    name: 'code span with a trailing space in a cell (BBF-90)',
    markdown: '| h      |\n| ------ |\n| `x ` b |'
  },
  {
    // A code span is one piece of text: its pipe splits no cell, and the writer escapes it.
    name: 'pipe inside a code span in a cell',
    markdown: '| x | y |\n| - | - |\n| a | `p|q` |',
    canonical: '| x | y      |\n| - | ------ |\n| a | `p\\|q` |'
  },
  {
    // The cells past the header become columns; the header gains empty ones.
    name: 'table row wider than its header',
    markdown: '| a | b |\n| - | - |\n| 1 | 2 | 3 | extra |',
    canonical: '| a | b |   |       |\n| - | - | - | ----- |\n| 1 | 2 | 3 | extra |'
  },
  {
    name: 'table row wider than a header spelled like a delimiter row',
    markdown: '| --- |\n|---|\n| 1 | 2 |',
    canonical: '| --- |   |\n| --- | - |\n| 1   | 2 |'
  },
  {
    // The pipe in the comment's code span ends no cell, so the comment stays one node.
    name: 'comment holding a piped code span in a cell',
    markdown: '| a              | b |\n| -------------- | - |\n| <!-- `x|y` --> | 2 |'
  },
  { name: 'line break in a table cell', markdown: '| h      |\n| ------ |\n| x<br>y |' },
  { name: 'line break in a heading', markdown: '## a<br>b' },
  {
    // An escaped backtick pairs with nothing, in its own cell or the next one.
    name: 'escaped backticks in two cells',
    markdown: '| a   |     |\n| --- | --- |\n| \\`n | m\\` |'
  },
  {
    name: 'escaped backticks around a cell pipe',
    markdown: '| a |\n|---|\n| \\`n|m\\` |',
    canonical: '| a   |     |\n| --- | --- |\n| \\`n | m\\` |'
  },
  { name: 'escaped markup in a paragraph', markdown: 'a \\`n\\` b \\*x\\* \\_y\\_ \\~\\~z\\~\\~' },
  { name: 'escaped markup in a table cell', markdown: '| h       |\n| ------- |\n| \\*x\\* y |' },
  {
    name: 'escaped link syntax',
    markdown: 'a \\[x\\](y) and \\![i\\](y)',
    canonical: 'a [x\\](y) and \\![i\\](y)'
  },
  {
    name: 'escaped block openers at line starts',
    markdown: '\\# h\n\n\\- l\n\n1\\. n\n\n\\> q\n\n\\*\\*\\*\n\n\\[x]: https://e.com'
  },
  { name: 'escaped block opener after a hard break', markdown: 'a  \n\\# b' },
  { name: 'escaped list marker in a quote', markdown: '> \\- x' },
  { name: 'empty list item between two items', markdown: '- a\n-\n- b' },
  { name: 'empty numbered items', markdown: '1.\n2.' },
  // A box after a number is the item's text: only a bullet opens a to-do.
  { name: 'numbered item holding a box', markdown: '1. [ ]' },
  { name: 'empty to-do between two items', markdown: '- [ ]\n- [x]\n- b' },
  // A box is no setext underline, so a to-do opens under any line.
  { name: 'empty to-do under a heading', markdown: '# H\n- [ ]', canonical: '# H\n\n- [ ]' },
  { name: 'empty to-do under a line of text', markdown: 'one\n- [x]', canonical: 'one\n\n- [x]' },
  { name: 'empty to-do under a quote', markdown: '> q\n- [ ]', canonical: '> q\n\n- [ ]' },
  { name: 'empty heading', markdown: '#\n\nb' },
  // The parser opens a heading only flush left, so an indented `#` is text,
  // and the placeholder an empty heading line holds came out in it.
  { name: 'indented hash alone', markdown: 'a\n\n #', canonical: 'a\n\n\\#' },
  { name: 'indented hash after a hard break', markdown: 'a  \n #', canonical: 'a  \n\\#' },
  // The writer wrote a link whose text is its address as the bare address,
  // which reads back as text.
  { name: 'link whose text is its address', markdown: 'see [https://e.com](https://e.com)' },
  {
    name: 'link whose text is its address in a callout',
    markdown: '> [!tip]\n> see [https://e.com](https://e.com)'
  },
  // A link with no text has nothing to hold its address in a document, and the
  // parser dropped the whole link.
  { name: 'empty-label link in a line', markdown: 'x [](u) y' },
  { name: 'empty-label link alone', markdown: '[](u)' },
  { name: 'empty-label link after a paragraph', markdown: 'kq0xkq1x\n\n[](u)' },
  { name: 'blank-label link alone, with a title', markdown: '[ ](u "t")' },
  { name: 'empty-label link in a list item', markdown: '- [](u)' },
  { name: 'empty-label link in bold', markdown: 'a **b [](u) c** d' },
  {
    name: 'empty-label link in a table cell',
    markdown: '| a     |\n| ----- |\n| [](u) |'
  },
  // A link with no label whose address crosses a line stays the text it was.
  { name: 'empty-label link across lines', markdown: '[](u\nv)', canonical: '[\\](u\nv)' },
  {
    name: 'empty-label link across lines, with a title',
    markdown: '[](u\nv "t")',
    canonical: '[\\](u\nv "t")'
  },
  {
    name: 'empty-label link across lines, in a line of text',
    markdown: 'a [](u\nv) b',
    canonical: 'a [\\](u\nv) b'
  },
  {
    name: 'empty-label link across lines, in a quote',
    markdown: '> [](u\n> v)',
    canonical: '> [\\](u\n> v)'
  },
  // An address no markdown writes back as itself keeps the link as text, so the next read finds the same text.
  {
    name: 'empty-label link in a link address',
    markdown: '[b]([](u\nv))',
    canonical: '[b\\]([\\](u\nv))'
  },
  {
    name: 'empty-label link in an image address',
    markdown: '![a]([](u\nv))',
    canonical: '\\![a\\]([\\](u\nv))'
  },
  {
    name: 'link address cut inside a parenthesis',
    markdown: '[b](x(y\nz) w)',
    canonical: '[b\\](x(y\nz) w)'
  },
  {
    name: 'image address cut inside a parenthesis',
    markdown: '![i](x(y z) w)',
    canonical: '\\![i\\](x(y z) w)'
  },
  {
    name: 'link address with a blank and balanced parentheses',
    markdown: '[b](x(y z) w)'
  },
  {
    name: 'code span across lines holding an unwritable link',
    markdown: '`[b](x(y\nz) w)`',
    canonical: '`[b](x(y z) w)`'
  },
  // A language with a backtick cannot follow a fence of backticks, so the block is written with tildes.
  { name: 'code language with a backtick', markdown: '~~~`` x\nc\n~~~' },
  {
    name: 'code language with a backtick, in a backtick fence',
    markdown: '```  `` x\nc\n```',
    canonical: '~~~`` x\nc\n~~~'
  },
  {
    name: 'code language with backticks, a code line of tildes',
    markdown: '~~~~``` x\n~~~\n~~~~'
  },
  {
    name: 'code language with a backtick and tildes before it',
    markdown: '~~~ ~~~`x`\nc\n~~~'
  },
  // The info string ends with its line, so a comment opened in it is text and the next line is code.
  {
    name: 'code language holding a comment that closes on a code line',
    markdown: '```%% a`\n`%%\nc\n```',
    canonical: '~~~%% a`\n`%%\nc\n~~~'
  },
  {
    name: 'code language with a backtick, under a list item',
    markdown:
      '- a\n\n<!-- memry:block-nesting-level=1 -->\n\n~~~`b`\nc\n~~~\n\n<!-- memry:block-nesting-level=0 -->'
  },
  // A block holding only a code span of spaces lost the span, and with it the block.
  { name: 'code span of one space alone', markdown: '` `' },
  { name: 'code span of spaces alone before a paragraph', markdown: '`  `\n\nb' },
  { name: 'list item holding a code span of spaces', markdown: '- `  `' },
  { name: 'numbered item holding a code span of a space', markdown: '1. ` `' },
  // A code span drops the bold around it.
  { name: 'code span of a space in bold', markdown: '**` `**', canonical: '` `' },
  // The parser strips one space off each end of a code span with one at both.
  { name: 'code span with a space at both ends', markdown: 'a `  b  ` c' },
  // The writer fenced a code span with one backtick more than its longest run,
  // and three at a line start open a code block.
  { name: 'code span holding two backticks at a paragraph start', markdown: '`c``c` d' },
  { name: 'code span holding a fence at a paragraph start', markdown: '` ```js `' },
  { name: 'code span holding two backticks mid-line', markdown: 'a `c``c` d' },
  { name: 'code span holding two backticks before a break', markdown: '`c``c`\ny' },
  // A cell is no line start, and the writer escapes the pipes in its code.
  {
    name: 'code span holding two backticks and a pipe in a cell',
    markdown: '| h |\n| --- |\n| `a``\\|b` |',
    canonical: '| h            |\n| ------------ |\n| ```a``\\|b``` |'
  },
  { name: 'code span holding two backticks on a quote line', markdown: '> `c``c`\n> y' },
  // Breaks right after a code span sit in its run, where the writer had no
  // `<br>` for them.
  { name: 'code span then three breaks', markdown: '`a`<br><br><br>b' },
  { name: 'code span then a break ending the paragraph', markdown: '`a`<br>' },
  // A break splits a code run into one span per line, each stripped on its own.
  { name: 'code spans of a led line and of spaces across a break', markdown: 'x ` y`\n`  `' },
  { name: 'code span with a space at both ends after a break', markdown: '`a`\n`  b  `' },
  // A code span opening a paragraph lost the leading space CommonMark keeps.
  { name: 'code span with a leading space opening a paragraph', markdown: '` *a` b' },
  { name: 'code span of one space opening a paragraph', markdown: '` ` b' },
  { name: 'code span with a leading space opening a list item', markdown: '- ` a` b' },
  // A bold run ending at a break closed on the quote's next line.
  { name: 'bold line then a plain line in a callout', markdown: '> [!note]\n> **b**\n> plain' },
  { name: 'italic line then a plain line in a quote', markdown: '> *c*\n> d' },
  // The writer read a backslash ending the block as a break and dropped it.
  { name: 'backslash ending a paragraph', markdown: 'a \\' },
  { name: 'backslash alone in a list item', markdown: '- \\' },
  // The writer trimmed a break at a block's edge.
  { name: 'html break ending a paragraph', markdown: 'a<br>' },
  { name: 'html break opening a quote', markdown: '> <br>a' },
  // Three breaks or more in a row had no spelling but blank lines, which
  // split the paragraph.
  {
    name: 'two hard breaks in a row',
    markdown: 'a\\\n\\\nb',
    canonical: 'a<br><br><br><br>b'
  },
  // A line that starts and ends with a pipe ends a paragraph, so once a lifted
  // image leaves one behind, its pipe is escaped.
  {
    name: 'paragraph line left reading as a table row',
    markdown: 'x | y\n![i](attachments/i.png) | z |',
    canonical: 'x | y\n\\| z |\n\n![i](attachments/i.png)'
  },
  {
    name: 'paragraph line left reading as a table row after a code span',
    markdown: '``a|`b``\n![i](attachments/i.png) | v |',
    canonical: '``a|`b``\n\\| v |\n\n![i](attachments/i.png)'
  },
  // Text that pairs with nothing keeps its bytes: intraword underscores, a lone
  // `*` or `_`, a wiki link's target.
  {
    name: 'unpaired markup characters stay as written',
    markdown: 'a_b_c and 5 * 3 and [[_draft]]'
  },
  { name: 'table pipe line after a hard break in a paragraph', markdown: '| a  \nb' },
  {
    name: 'comment after a link inside bold (BBF-62)',
    markdown: '**[l](https://example.com) <!-- b --> c**'
  },
  { name: 'obsidian comment inside a line', markdown: 'Tail %% [[Topic]] secret %% end.' },
  { name: 'obsidian block comment', markdown: '%%\nblock [[Other]] secret\n%%\n\nText' },
  { name: 'obsidian comment in a code span stays code', markdown: 'Use `%% x %%` here.' },
  { name: 'unpaired %% stays text', markdown: 'Sale 50%% off' }
]

const columnSettings = (...lines: string[]): string =>
  ['```column-settings', ...lines, '```'].join('\n')

const columnCases: RoundtripCase[] = [
  {
    name: 'two column region',
    markdown: serializeColumnRegion('r1', columnSettings('Number of Columns: 2'), ['Left', 'Right'])
  },
  {
    name: 'column region keeps Obsidian settings it does not draw',
    markdown: serializeColumnRegion(
      'ExampleRegion1',
      columnSettings('number of columns: 3', 'Border: off', 'Column Size: [20%, 30%, 50%]'),
      ['One', 'Two', 'Three']
    )
  },
  {
    name: 'columns holding lists, headings, a toggle and blank lines',
    markdown: [
      'Above',
      '',
      serializeColumnRegion('r2', columnSettings('Number of Columns: 2'), [
        '## Pros\n\n- fast\n- offline',
        `Para one\n\n\nPara two\n\n${serializeToggleBlock('Summary', 'Body')}`
      ]),
      '',
      'Below'
    ].join('\n')
  },
  {
    name: 'empty column',
    markdown: serializeColumnRegion('r3', columnSettings('Number of Columns: 2'), ['', 'Right'])
  },
  {
    name: 'column region spelled the old way is rewritten once',
    markdown: '--- multi-column-start: old\nA\n--- column-break ---\nB\n--- multi-column-end',
    canonical: serializeColumnRegion('old', columnSettings('Number of Columns: 2'), ['A', 'B'])
  },
  {
    name: 'single column region stays text',
    markdown: '--- start-multi-column: solo\n\nOnly\n\n--- end-multi-column'
  }
]

export const ROUNDTRIP_CASES: readonly RoundtripCase[] = [
  ...mentionCases,
  ...dateCases,
  ...calloutCases,
  ...toggleCases,
  ...mathCases,
  ...containerCases,
  ...blockMarkerCases,
  ...taskLineCases,
  ...plainCheckboxCases,
  ...nestedUnderListCases,
  ...diagramCases,
  ...whiteboardCases,
  ...viewBlockCases,
  ...portalCases,
  ...foreignSpellingCases,
  ...inlineImageCases,
  ...columnCases,
  ...htmlCommentCases
]

// ---------------------------------------------------------------------------
// Deterministic fuzz layer — no property-testing dependency in the workspace,
// so a seeded mulberry32 keeps every CI run byte-reproducible.
// ---------------------------------------------------------------------------

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]
}

function stringFrom(random: () => number, alphabet: readonly string[], length: number): string {
  return Array.from({ length }, () => pick(random, alphabet)).join('')
}

/** Every character class the issue names as a breaker, plus plain filler. */
const URL_ALPHABET = [
  ...'abcz019'.split(''),
  '_',
  '*',
  '!',
  '~',
  "'",
  '(',
  ')',
  '%',
  '&',
  '=',
  '#',
  ' ',
  'é',
  '日'
] as const

const ANCHOR_ALPHABET = [
  ...'abcz019'.split(''),
  '-',
  '_',
  '?',
  '~',
  '>',
  '<',
  '&',
  'ÿ',
  'û'
] as const

/**
 * Free text remark-stringify reproduces verbatim. Emphasis pairs (`_x_`,
 * `*x*`), backticks and link brackets are deliberately absent: remark
 * canonicalizes those in ANY paragraph, callout or not — an app-wide behavior
 * outside this suite's contract. The token alphabets above are where the
 * markdown-significant characters belong, because inside a token nothing may
 * be rewritten, ever.
 */
const INERT_TEXT_ALPHABET = [...'abcz019 .,:;?!'.split(''), 'é', '日'] as const

function inertLine(random: () => number): string {
  // Runs of spaces collapse in any paragraph — accepted remark behavior, same
  // rationale as the emphasis exclusions above.
  return (
    stringFrom(random, INERT_TEXT_ALPHABET, 1 + Math.floor(random() * 20))
      .replace(/\s+/g, ' ')
      .trim() || 'x'
  )
}

function fuzzMentionMarkdown(random: () => number): string {
  const path = stringFrom(random, URL_ALPHABET, 1 + Math.floor(random() * 24))
  const url = `https://fuzz.example/${path}`
  return `Fuzz ${serializeLinkMentionToken(url)} tail.`
}

function fuzzDateMarkdown(random: () => number): string {
  const remindValues = ['none', 'at', '5m', '1h', '1d', '1w'] as const
  const data = dateMentionData({
    anchorId: stringFrom(random, ANCHOR_ALPHABET, 1 + Math.floor(random() * 16)),
    hasTime: random() > 0.5,
    dateFormat: random() > 0.5 ? 'full' : 'relative',
    remind: pick(random, remindValues)
  })
  return `Fuzz ${serializeDateMentionToken(data)} tail.`
}

function fuzzCalloutMarkdown(random: () => number): string {
  const lines = 1 + Math.floor(random() * 3)
  const body = Array.from({ length: lines }, () => inertLine(random)).join('\n')
  return serializeCalloutBlock(pick(random, CALLOUT_TYPE_VALUES), body)
}

/**
 * LaTeX-ish source: every character class a formula is made of, minus `$` so
 * the generator cannot write a fence line into the body it is fencing.
 */
const LATEX_ALPHABET = [
  ...'abcxyz019'.split(''),
  '\\',
  '{',
  '}',
  '^',
  '_',
  '+',
  '-',
  '=',
  '&',
  ' '
] as const

function fuzzMathMarkdown(random: () => number): string {
  const line = (): string =>
    stringFrom(random, LATEX_ALPHABET, 1 + Math.floor(random() * 24)).trim() || 'x'
  const lines = Array.from({ length: 1 + Math.floor(random() * 3) }, line)
  return serializeMathBlock(lines.join('\n'))
}

function fuzzToggleMarkdown(random: () => number, depth = 0): string {
  const roll = random()
  const body =
    roll < 0.2
      ? ''
      : roll < 0.4
        ? `${inertLine(random)}\n\n${inertLine(random)}`
        : roll < 0.6
          ? `\`\`\`ts\nconst x = ${Math.floor(random() * 100)}\n\`\`\``
          : roll < 0.8 && depth === 0
            ? fuzzToggleMarkdown(random, depth + 1)
            : inertLine(random)
  return serializeToggleBlock(inertLine(random), body, null, random() < 0.5)
}

/**
 * URL characters whose encoded form is markdown-inert on current main, so the
 * mixed-document family stays green while the mention family above carries the
 * hostile alphabet (and its pending flag) alone.
 */
const SAFE_URL_ALPHABET = [...'abcz019'.split(''), ' ', '(', ')', 'é', '日'] as const

function safeMentionSentence(random: () => number): string {
  const path = stringFrom(random, SAFE_URL_ALPHABET, 1 + Math.floor(random() * 12))
  return `${inertLine(random)} ${serializeLinkMentionToken(`https://fuzz.example/${path}`)} ${inertLine(random)}`
}

/**
 * Whole notes mixing every token family with paragraphs, lists and blank-line
 * gaps — the shape a real vault file has, where a bug in one block's region
 * scanner shreds its NEIGHBOR (a toggle body swallowing the callout after it,
 * a gap growing by one line per save).
 */
function fuzzMixedDocumentMarkdown(random: () => number): string {
  let previousWasList = false
  const nextPart = (): string => {
    const roll = random()
    // Two lists across one blank line are ONE list to CommonMark, so the gap
    // fuses on the way back — accepted canonicalization, not token damage;
    // the generator never produces the shape.
    if (roll < 0.15 && !previousWasList) {
      previousWasList = true
      return `- ${inertLine(random)}\n- ${inertLine(random)}`
    }
    previousWasList = false
    if (roll < 0.35) return safeMentionSentence(random)
    if (roll < 0.55)
      return `${inertLine(random)} ${serializeDateMentionToken(dateMentionData({ anchorId: stringFrom(random, ANCHOR_ALPHABET, 6) }))}`
    if (roll < 0.7) return fuzzCalloutMarkdown(random)
    if (roll < 0.85) return fuzzToggleMarkdown(random, 1)
    return inertLine(random)
  }
  const parts = Array.from({ length: 2 + Math.floor(random() * 4) }, nextPart)
  // Joined on a gap, not a plain paragraph break: an extra blank line next to
  // a toggle or a callout is exactly what #1877 collapsed, so the generator
  // now puts one at every seam and the family fails if it ever collapses again.
  return parts.join('\n\n\n')
}

/**
 * The read-direction corpus (N102), for the `note-blocks` vector class.
 *
 * **Why it is here and not in `@memry/contracts`.** A vector has to come out
 * of a production code path, and the production path that turns blocks into
 * `prosemirror` bytes is BlockNote's own — which lives in this package's
 * dependency, not in contracts. `conformance-ydoc.ts` beside this file does
 * the authoring; contracts imports the result, the way it already imports
 * `ROUNDTRIP_CASES`.
 *
 * **What it has to cover, and why the count is asserted.** FR-040's registry
 * is 18 blocks, 8 inline types and 7 styles
 * (`registry-manifest.json`, chapter 12 §12.9). `extract_blocks` had no vector
 * class at all, and the self-consistency test it did have compared two walks
 * of one port against each other — which agree whether or not either is
 * right. That is precisely how dropping `divider` went unnoticed. So the
 * corpus is checked against the manifest rather than eyeballed: a type nobody
 * wrote a case for is a failing test.
 */
export interface NoteBlockCase {
  name: string
  /** What this case is here to catch, in one sentence. */
  pins: string
  /**
   * BlockNote blocks, in the shape `blocksToYXmlFragment` takes. Loosely
   * typed on purpose: pinning the precise generic here would make every case
   * a type-level puzzle, and the schema validates them at authoring time.
   */
  blocks: unknown[]
}

/** A paragraph carrying one styled run, for the style cases. */
function styled(text: string, styles: Record<string, unknown>): NoteBlockCase['blocks'] {
  return [{ type: 'paragraph', content: [{ type: 'text', text, styles }] }]
}

export const NOTE_BLOCK_CASES: readonly NoteBlockCase[] = [
  {
    name: 'paragraph',
    pins: 'the simplest block, and the one every unknown type falls back to',
    blocks: [{ type: 'paragraph', content: 'One plain paragraph.' }]
  },
  {
    name: 'headings at every level',
    pins: 'all six levels survive as a `level` prop; the shell renders six, not three',
    blocks: [1, 2, 3, 4, 5, 6].map((level) => ({
      type: 'heading',
      props: { level },
      content: `Level ${level}`
    }))
  },
  {
    name: 'bulletListItem',
    pins: 'a bullet list, including a nested child that arrives one depth deeper',
    blocks: [
      {
        type: 'bulletListItem',
        content: 'Outer',
        children: [{ type: 'bulletListItem', content: 'Inner' }]
      },
      { type: 'bulletListItem', content: 'Second' }
    ]
  },
  {
    name: 'numberedListItem',
    pins: 'three items that a shell must number 1, 2, 3 — the core emits no marker',
    blocks: ['First', 'Second', 'Third'].map((content) => ({
      type: 'numberedListItem',
      content
    }))
  },
  {
    name: 'checkListItem',
    pins: 'the `checked` prop, both ways',
    blocks: [
      { type: 'checkListItem', props: { checked: true }, content: 'Done' },
      { type: 'checkListItem', props: { checked: false }, content: 'Not done' }
    ]
  },
  {
    name: 'divider',
    pins: 'THE REGRESSION THIS CLASS EXISTS FOR: a divider must reach the shell as a block, between two paragraphs that prove it did not swallow them',
    blocks: [
      { type: 'paragraph', content: 'Above' },
      { type: 'divider' },
      { type: 'paragraph', content: 'Below' }
    ]
  },
  {
    name: 'quote',
    pins: 'a quote is a block, not a paragraph with a marker',
    blocks: [{ type: 'quote', content: 'Someone said this.' }]
  },
  {
    name: 'callout',
    pins: 'the callout `type` survives, which `extract_text` drops',
    blocks: [
      { type: 'callout', props: { type: 'warning' }, content: 'Mind the gap.' },
      { type: 'callout', props: { type: 'info' }, content: 'For your information.' },
      { type: 'callout', props: { type: 'note' }, content: 'Worth noting.' }
    ]
  },
  {
    name: 'codeBlock',
    pins: 'the language survives and the newline inside the code is not a block break',
    blocks: [
      {
        type: 'codeBlock',
        props: { language: 'typescript' },
        content: 'const x = 1\nconsole.log(x)'
      }
    ]
  },
  {
    name: 'toggleListItem',
    pins: 'the open state is a prop and the body arrives as a child one depth deeper',
    blocks: [
      {
        type: 'toggleListItem',
        content: 'Summary line',
        children: [{ type: 'paragraph', content: 'Hidden body.' }]
      }
    ]
  },
  {
    name: 'taskBlock',
    pins: 'the Memry task block is `content: none` — its text is the `title` PROP, so a reader that only walks inline content shows an empty row',
    blocks: [
      {
        type: 'taskBlock',
        props: { taskId: 't1', title: 'A task in a note', checked: false }
      }
    ]
  },
  {
    name: 'image',
    pins: 'a picture block: the url, name and caption cross as props, the bytes do not',
    blocks: [
      {
        type: 'image',
        props: { url: 'attachment://a1.png', name: 'a1.png', caption: 'A picture' }
      }
    ]
  },
  {
    name: 'video',
    pins: 'metadata only, and the block must not fall through to an empty paragraph',
    blocks: [{ type: 'video', props: { url: 'attachment://clip.mp4', name: 'clip.mp4' } }]
  },
  {
    name: 'audio',
    pins: 'same, for audio',
    blocks: [{ type: 'audio', props: { url: 'attachment://note.m4a', name: 'note.m4a' } }]
  },
  {
    name: 'file',
    pins: 'a file block carries its own name and size and needs no bytes to render a row',
    blocks: [{ type: 'file', props: { url: 'attachment://spec.pdf', name: 'spec.pdf' } }]
  },
  {
    name: 'bookmark',
    pins: 'a bookmark card is entirely props; nothing is fetched to draw it',
    blocks: [
      {
        type: 'bookmark',
        props: { url: 'https://example.com/a', title: 'Example', description: 'A site' }
      }
    ]
  },
  {
    name: 'youtubeEmbed',
    pins: 'the video url survives so a shell can offer to open it',
    blocks: [
      { type: 'youtubeEmbed', props: { videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }
    ]
  },
  {
    name: 'diagram',
    pins: 'a Mermaid diagram is plain-content source text, newlines and all; the rendering is never in the document',
    blocks: [{ type: 'diagram', content: 'graph TD\n  A[Start] --> B{Ship?}' }]
  },
  {
    name: 'mathBlock',
    pins: 'a math block is `content: none` — the LaTeX is the `latex` PROP, so a reader that only walks inline content shows an empty row',
    blocks: [{ type: 'mathBlock', props: { latex: '\\int_0^1 x^2 \\, dx = \\frac{1}{3}' } }]
  },
  {
    name: 'whiteboard',
    pins: 'a whiteboard is `content: none` and holds only the `canvasId` PROP — the drawing lives in its own canvas file, never in the note',
    blocks: [{ type: 'whiteboard', props: { canvasId: WHITEBOARD_ID } }]
  },
  {
    name: 'columnList',
    pins: 'a column list is a block with no content whose columns are blocks one depth deeper, each holding its own blocks a further depth down; `width` and the MCM `regionId` are props',
    blocks: [
      {
        type: 'columnList',
        props: { regionId: 'r1' },
        children: [
          {
            type: 'column',
            props: { width: 0.5 },
            children: [{ type: 'paragraph', content: 'Left' }]
          },
          {
            type: 'column',
            props: { width: 1.5 },
            children: [{ type: 'bulletListItem', content: 'Right' }]
          }
        ]
      }
    ]
  },
  {
    name: 'table',
    pins: 'THE SECOND REGRESSION: a mixed header/cell table with a set colwidth and a coloured cell, which a flat block list cannot express',
    blocks: [
      {
        type: 'table',
        content: {
          type: 'tableContent',
          columnWidths: [180, undefined],
          headerRows: 1,
          rows: [
            {
              cells: [
                {
                  type: 'tableCell',
                  content: [{ type: 'text', text: 'Name', styles: {} }],
                  props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'text', text: 'Value', styles: {} }],
                  props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
                }
              ]
            },
            {
              cells: [
                {
                  type: 'tableCell',
                  content: [{ type: 'text', text: 'alpha', styles: {} }],
                  props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'text', text: '1', styles: {} }],
                  props: {
                    colspan: 1,
                    rowspan: 1,
                    backgroundColor: 'yellow',
                    textAlignment: 'center'
                  }
                }
              ]
            }
          ]
        }
      }
    ]
  },
  {
    name: 'inline: link',
    pins: 'a link carries its href as an attribute, not as text',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'see ', styles: {} },
          { type: 'link', href: 'https://example.com/a', content: 'the docs' }
        ]
      }
    ]
  },
  {
    name: 'inline: wikiLink',
    pins: 'a wiki link points at a TITLE, and its alias is a separate prop',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'see ', styles: {} },
          { type: 'wikiLink', props: { target: 'Dune Messiah', alias: 'the sequel' } }
        ]
      }
    ]
  },
  {
    name: 'inline: hashTag',
    pins: 'a tag is an inline node, not a `#` a shell has to parse back out of text',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'filed under ', styles: {} },
          { type: 'hashTag', props: { tag: 'reading' } }
        ]
      }
    ]
  },
  {
    name: 'inline: dateMention',
    pins: 'the whole date payload survives, which Phase G needs and `extract_text` drops',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'due ', styles: {} },
          {
            type: 'dateMention',
            props: {
              anchorId: 'a1',
              dateISO: '2026-08-14T09:00:00.000Z',
              display: 'date',
              remindMe: false
            }
          }
        ]
      }
    ]
  },
  {
    name: 'inline: linkMention',
    pins: 'the mention url, which encodes seven characters beyond encodeURIComponent',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'via ', styles: {} },
          { type: 'linkMention', props: { url: "https://example.com/x_(y)*z!~'" } }
        ]
      }
    ]
  },
  {
    name: 'inline: inlineImage and inlineCheckbox in a table cell',
    pins: 'both inline types exist ONLY inside a table cell (§12.7.1), so this is the only shape that can carry them',
    blocks: [
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            {
              cells: [
                {
                  type: 'tableCell',
                  content: [
                    { type: 'inlineCheckbox', props: { checked: true } },
                    { type: 'text', text: ' ', styles: {} },
                    { type: 'inlineImage', props: { src: 'attachment://i.png', alt: 'i' } }
                  ],
                  props: { colspan: 1, rowspan: 1 }
                }
              ]
            }
          ]
        }
      }
    ]
  },
  {
    name: 'inline: htmlComment beside text',
    pins: 'an HTML comment is a node holding its own bytes in `source`, never text (AF-015)',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Before ', styles: {} },
          { type: 'htmlComment', props: { source: '<!-- hidden [[Alpha]] -->' } },
          { type: 'text', text: ' after', styles: {} }
        ]
      }
    ]
  },
  {
    name: 'styles: the five boolean marks',
    pins: 'bold, italic, underline, strike and code all survive as marks on the run',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'bold', styles: { bold: true } },
          { type: 'text', text: ' italic', styles: { italic: true } },
          { type: 'text', text: ' underline', styles: { underline: true } },
          { type: 'text', text: ' strike', styles: { strike: true } },
          { type: 'text', text: ' code', styles: { code: true } }
        ]
      }
    ]
  },
  {
    name: 'styles: textColor and backgroundColor',
    pins: 'THE THIRD REGRESSION: a colour mark must carry its VALUE, or red and blue arrive identical',
    blocks: styled('red on yellow', { textColor: 'red', backgroundColor: 'yellow' })
  },
  {
    name: 'styles: two colours in one paragraph',
    pins: 'two runs of the same mark with different values, which a name-only reader collapses',
    blocks: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'red', styles: { textColor: 'red' } },
          { type: 'text', text: ' and ', styles: {} },
          { type: 'text', text: 'blue', styles: { textColor: 'blue' } }
        ]
      }
    ]
  },
  {
    name: 'block props: alignment and colours',
    pins: 'block-level textAlignment, textColor and backgroundColor, which `props_of` returned and nothing read',
    blocks: [
      {
        type: 'paragraph',
        props: { textAlignment: 'center', textColor: 'blue', backgroundColor: 'gray' },
        content: 'Centred and coloured.'
      }
    ]
  },
  {
    name: 'an empty document',
    pins: 'no blocks at all is an empty list, never one empty paragraph',
    blocks: []
  },
  {
    name: 'a non-ASCII body',
    pins: 'the walk is byte-transparent over UTF-8, including astral code points',
    blocks: [{ type: 'paragraph', content: 'Grüße, 世界 — «citation» 🙂' }]
  }
]

/**
 * The write-direction corpus (N107), for the `block-edit` vector class.
 *
 * **What it compares, and why not update bytes.** A write case has to hold a
 * document `yrs` produced against one `yjs` produced, and update bytes cannot
 * do that: an update encodes `clientID` and per-client clocks, and struct
 * ordering, origin ids and run-length packing are free choices an
 * implementation may make differently while still converging. Two different
 * updates that converge are *both correct*. So a case records a base
 * document, one operation, and the **expected resulting document**, and a port
 * applies the operation and re-renders through the canonical fragment form.
 *
 * **Both documents are authored through BlockNote.** That makes the assertion
 * "the writer produces the document BlockNote would have produced", which is
 * exactly what §12.5.0 demands: y-prosemirror answers a node its schema cannot
 * construct by DELETING the element, silently, and the next desktop to open
 * the note renders it without the block. A writer held only to its own idea of
 * the shape cannot catch that.
 *
 * **Ids are explicit on every block**, because an operation that inserts or
 * deletes one shifts every positional id after it, and the base and the
 * expected result have to name the same blocks.
 */
export interface BlockEditCase {
  name: string
  pins: string
  /** The document before the edit. */
  base: unknown[]
  /** The operation, in the shape the core's `BlockEdit` enum takes. */
  op: BlockEditOp
  /** The document the edit must produce. */
  expected: unknown[]
  /**
   * Set when the case FAILS against the current writer because the fix it
   * asserts has not landed yet. The Rust harness runs these inverted, so the
   * moment the writer is fixed the case turns red and forces the flag's
   * removal. Remove the flag, never the case — the same convention
   * `ROUNDTRIP_CASES` uses.
   */
  pending?: { reason: string; task: string }
}

export type BlockEditOp =
  | { kind: 'setText'; blockId: string; text: string }
  | { kind: 'setProp'; blockId: string; name: string; value: string }
  | { kind: 'insertParagraph'; afterBlockId?: string; text: string; newBlockId: string }
  | { kind: 'setCellText'; tableId: string; row: number; column: number; text: string }
  | {
      kind: 'setCellProp'
      tableId: string
      row: number
      column: number
      name: string
      value: string
    }
  | { kind: 'delete'; blockId: string }
  /**
   * `start` and `end` count UTF-8 bytes of the block's text, the unit of the
   * core's documents (`OFFSET_KIND`, `crates/memry-core/src/crdt/registry.rs`).
   */
  | {
      kind: 'setMark'
      blockId: string
      start: number
      end: number
      mark: string
      value?: string
    }
  | {
      kind: 'insertInline'
      blockId: string
      start: number
      end: number
      inlineKind: string
      text: string
      attrs: Record<string, string>
    }

/** Two paragraphs, the base most cases start from. */
const TWO_PARAGRAPHS: unknown[] = [
  { id: 'p1', type: 'paragraph', content: 'First paragraph.' },
  { id: 'p2', type: 'paragraph', content: 'Second paragraph.' }
]

const EDITABLE_TABLE = [
  {
    id: 'tbl1',
    type: 'table',
    content: {
      type: 'tableContent',
      columnWidths: [180, undefined],
      headerRows: 1,
      rows: [
        {
          cells: [
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'Name', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            },
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'Value', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            }
          ]
        },
        {
          cells: [
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'alpha', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            },
            {
              type: 'tableCell',
              content: [{ type: 'text', text: '1', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            }
          ]
        }
      ]
    }
  }
]

/** The same table with one body cell rewritten. */
const TABLE_WITH_EDITED_CELL = [
  {
    id: 'tbl1',
    type: 'table',
    content: {
      type: 'tableContent',
      columnWidths: [180, undefined],
      headerRows: 1,
      rows: [
        {
          cells: [
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'Name', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            },
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'Value', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            }
          ]
        },
        {
          cells: [
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'alpha', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            },
            {
              type: 'tableCell',
              content: [{ type: 'text', text: '42', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            }
          ]
        }
      ]
    }
  }
]

/** The same table with one body cell given a background colour. */
const TABLE_WITH_COLOURED_CELL = [
  {
    id: 'tbl1',
    type: 'table',
    content: {
      type: 'tableContent',
      columnWidths: [180, undefined],
      headerRows: 1,
      rows: [
        {
          cells: [
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'Name', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            },
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'Value', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            }
          ]
        },
        {
          cells: [
            {
              type: 'tableCell',
              content: [{ type: 'text', text: 'alpha', styles: {} }],
              props: { colspan: 1, rowspan: 1, textAlignment: 'left' }
            },
            {
              type: 'tableCell',
              content: [{ type: 'text', text: '1', styles: {} }],
              props: {
                colspan: 1,
                rowspan: 1,
                backgroundColor: 'yellow',
                textAlignment: 'left'
              }
            }
          ]
        }
      ]
    }
  }
]

export const BLOCK_EDIT_CASES: readonly BlockEditCase[] = [
  {
    name: 'setText replaces one block and leaves its sibling alone',
    pins: 'the edit is scoped to the block it names; FR-041 rests on the untouched sibling',
    base: TWO_PARAGRAPHS,
    op: { kind: 'setText', blockId: 'p1', text: 'Rewritten.' },
    expected: [
      { id: 'p1', type: 'paragraph', content: 'Rewritten.' },
      { id: 'p2', type: 'paragraph', content: 'Second paragraph.' }
    ]
  },
  {
    name: 'setText on an empty string empties the block without removing it',
    pins: 'an emptied paragraph is still a paragraph, not a deleted block',
    base: TWO_PARAGRAPHS,
    op: { kind: 'setText', blockId: 'p2', text: '' },
    expected: [
      { id: 'p1', type: 'paragraph', content: 'First paragraph.' },
      { id: 'p2', type: 'paragraph' }
    ]
  },
  {
    name: 'setText keeps a nested child, which lives in its own block',
    pins: 'a list item’s children are their own blocks with their own ids and must survive a text replace',
    base: [
      {
        id: 'l1',
        type: 'bulletListItem',
        content: 'Outer',
        children: [{ id: 'l2', type: 'bulletListItem', content: 'Inner' }]
      }
    ],
    op: { kind: 'setText', blockId: 'l1', text: 'Outer rewritten' },
    expected: [
      {
        id: 'l1',
        type: 'bulletListItem',
        content: 'Outer rewritten',
        children: [{ id: 'l2', type: 'bulletListItem', content: 'Inner' }]
      }
    ]
  },
  {
    name: 'setProp ticks a check list item',
    pins: 'a prop crosses as the string the document stores; the core does not know which props are numbers',
    base: [{ id: 'c1', type: 'checkListItem', props: { checked: false }, content: 'A task' }],
    op: { kind: 'setProp', blockId: 'c1', name: 'checked', value: 'true' },
    expected: [{ id: 'c1', type: 'checkListItem', props: { checked: true }, content: 'A task' }]
  },
  {
    name: 'setProp cancels a check list item',
    pins: 'canceled is a boolean prop on checkListItem alongside checked and plain',
    base: [
      {
        id: 'c1',
        type: 'checkListItem',
        props: { checked: false, canceled: false },
        content: 'A task'
      }
    ],
    op: { kind: 'setProp', blockId: 'c1', name: 'canceled', value: 'true' },
    expected: [
      {
        id: 'c1',
        type: 'checkListItem',
        props: { checked: false, canceled: true },
        content: 'A task'
      }
    ]
  },
  {
    name: 'setProp changes a callout type',
    pins: 'the callout type is a prop rather than a separate block type',
    base: [{ id: 'k1', type: 'callout', props: { type: 'info' }, content: 'Mind the gap.' }],
    op: { kind: 'setProp', blockId: 'k1', name: 'type', value: 'warning' },
    expected: [{ id: 'k1', type: 'callout', props: { type: 'warning' }, content: 'Mind the gap.' }]
  },
  {
    name: 'setProp changes a heading level',
    pins: 'all six levels are reachable by a prop edit, which is what the shell now renders',
    base: [{ id: 'h1', type: 'heading', props: { level: 2 }, content: 'A heading' }],
    op: { kind: 'setProp', blockId: 'h1', name: 'level', value: '5' },
    expected: [{ id: 'h1', type: 'heading', props: { level: 5 }, content: 'A heading' }]
  },
  {
    name: 'delete removes one block and nothing else',
    pins: 'the surviving sibling is byte-identical, which is the whole of FR-041 for a delete',
    base: [
      { id: 'p1', type: 'paragraph', content: 'First paragraph.' },
      { id: 'p2', type: 'paragraph', content: 'Second paragraph.' },
      { id: 'p3', type: 'paragraph', content: 'Third paragraph.' }
    ],
    op: { kind: 'delete', blockId: 'p2' },
    expected: [
      { id: 'p1', type: 'paragraph', content: 'First paragraph.' },
      { id: 'p3', type: 'paragraph', content: 'Third paragraph.' }
    ]
  },
  {
    name: 'delete takes a block’s children with it',
    pins: 'children live inside the container, and leaving them behind would reparent a list’s items to the body',
    base: [
      {
        id: 'l1',
        type: 'bulletListItem',
        content: 'Outer',
        children: [{ id: 'l2', type: 'bulletListItem', content: 'Inner' }]
      },
      { id: 'p1', type: 'paragraph', content: 'After.' }
    ],
    op: { kind: 'delete', blockId: 'l1' },
    expected: [{ id: 'p1', type: 'paragraph', content: 'After.' }]
  },
  {
    name: 'insertParagraph after a block',
    pins: 'THE §12.5.0 CASE: the writer must produce the node shape BlockNote produces, defaults included, or a peer cannot construct it',
    base: TWO_PARAGRAPHS,
    op: { kind: 'insertParagraph', afterBlockId: 'p1', text: 'Inserted.', newBlockId: 'p1a' },
    expected: [
      { id: 'p1', type: 'paragraph', content: 'First paragraph.' },
      { id: 'p1a', type: 'paragraph', content: 'Inserted.' },
      { id: 'p2', type: 'paragraph', content: 'Second paragraph.' }
    ]
  },
  {
    name: 'insertParagraph at the end of the body',
    pins: 'an absent `after` appends, and the writer must locate the existing blockGroup rather than adding a second top-level child',
    base: TWO_PARAGRAPHS,
    op: { kind: 'insertParagraph', text: 'Appended.', newBlockId: 'p3' },
    expected: [
      { id: 'p1', type: 'paragraph', content: 'First paragraph.' },
      { id: 'p2', type: 'paragraph', content: 'Second paragraph.' },
      { id: 'p3', type: 'paragraph', content: 'Appended.' }
    ]
  },
  {
    name: 'setCellText rewrites one cell and leaves the rest of the table alone',
    pins: 'a cell is addressed by table id plus row and column, because a cell carries no blockContainer id of its own (Q1)',
    base: EDITABLE_TABLE,
    op: { kind: 'setCellText', tableId: 'tbl1', row: 1, column: 1, text: '42' },
    expected: TABLE_WITH_EDITED_CELL
  },
  {
    name: 'setCellProp colours one cell',
    pins: 'a cell colour is what desktop regenerates the table-colors marker from, so it has to land on the cell rather than on the table',
    base: EDITABLE_TABLE,
    op: {
      kind: 'setCellProp',
      tableId: 'tbl1',
      row: 1,
      column: 1,
      name: 'backgroundColor',
      value: 'yellow'
    },
    expected: TABLE_WITH_COLOURED_CELL
  },
  {
    name: 'setMark over Turkish and an emoji counts bytes',
    pins: 'a range after non-ASCII text lands on the characters it names (#3601): the core counts UTF-8 bytes, BlockNote UTF-16 units',
    base: [{ id: 'p1', type: 'paragraph', content: 'Çağrı ışık 🙂 漢字 e\u0301' }],
    // "Çağrı " is 9 bytes, "ışık 🙂" 12.
    op: { kind: 'setMark', blockId: 'p1', start: 9, end: 21, mark: 'bold' },
    expected: [
      {
        id: 'p1',
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Çağrı ', styles: {} },
          { type: 'text', text: 'ışık 🙂', styles: { bold: true } },
          { type: 'text', text: ' 漢字 e\u0301', styles: {} }
        ]
      }
    ]
  },
  {
    name: 'insertInline after an emoji keeps the formatted CJK tail',
    pins: 'the tail after an inline node is rebuilt in bytes with its marks (#3601); counting characters dropped text and moved the bold',
    base: [
      {
        id: 'p1',
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Çağrı 🙂 ', styles: {} },
          { type: 'text', text: '漢字', styles: { bold: true } },
          { type: 'text', text: ' e\u0301', styles: {} }
        ]
      }
    ],
    // "Çağrı 🙂 " is 14 bytes.
    op: {
      kind: 'insertInline',
      blockId: 'p1',
      start: 14,
      end: 14,
      inlineKind: 'hashTag',
      text: '',
      attrs: { tag: 'etiket', color: '', icon: '' }
    },
    expected: [
      {
        id: 'p1',
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Çağrı 🙂 ', styles: {} },
          { type: 'hashTag', props: { tag: 'etiket', color: '', icon: '' } },
          { type: 'text', text: '漢字', styles: { bold: true } },
          { type: 'text', text: ' e\u0301', styles: {} }
        ]
      }
    ]
  }
]

export interface FuzzFamily {
  name: string
  generate: (random: () => number) => string
  pending?: { renderer?: number; main?: number }
}

export const FUZZ_FAMILIES: readonly FuzzFamily[] = [
  { name: 'link mention urls', generate: fuzzMentionMarkdown },
  { name: 'date pill payloads', generate: fuzzDateMarkdown },
  { name: 'callout bodies', generate: fuzzCalloutMarkdown },
  // Nothing inside a `$$` fence may be escaped, and every character above is
  // one remark escapes in a paragraph.
  { name: 'math sources', generate: fuzzMathMarkdown },
  { name: 'toggle summaries and bodies', generate: (random) => fuzzToggleMarkdown(random) },
  {
    name: 'mixed documents',
    generate: fuzzMixedDocumentMarkdown
  }
]
