# 12 — The note body format

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

This is the chapter FR-041 and SC-010 rest on. A body written by one client and
read by another must be byte-identical where this chapter says it is.

## 12.1 Who converts markdown — Q12.2

> **Ownership change.** From the Tauri desktop build, the core owns markdown conversion in both directions, in `crates/memry-core/src/markdown/`, per `docs/adr/0001-desktop-on-tauri-v2.md`. The converter is a Rust port of the TypeScript one, behind the cargo feature `markdown` (§12.1.4). The TypeScript converter named in the rules below is frozen until the cutover step, and it stays the oracle that generates the `markdown-convert` vectors. The citations below name the Rust that implements each rule, and the TypeScript only where no Rust owns the rule; §12.1.4 names the tests that hold the Rust to the vectors.

**Normative. A build of the core with the cargo feature `markdown` converts markdown in both
directions, through `Converter` (`crates/memry-core/src/markdown/convert/api.rs:41`), and the
`markdown-convert` vector class is the proof that it matches the TypeScript converter below. A
build without the feature, which is the iOS build, never serialises a document to markdown, and
it parses markdown in one module, `markdown_seed`, for the four writes of §12.1.0. Every other
path carries markdown verbatim.**

The TypeScript converter is a headless BlockNote editor in the Electron main process
(`ServerBlockNoteEditor`),
built from the schema factory the renderer uses (`createMemrySchema`,
`packages/editor-schema/src/schema.ts:180`;
`apps/desktop-tauri/src/renderer/src/components/note/content-area/editor-schema.ts:35`). The iOS app
converts no markdown. It changes a body through the core's block operations (`BlockEdit`,
`crates/memry-core/src/crdt/body_edit/mod.rs:57`), which write the Y.Doc directly.

The directions:

| Direction              | Mechanism                                                                                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| markdown to document   | `Converter::seed_body` (`crates/memry-core/src/markdown/convert/api.rs:116`), the port of `markdownToYFragment` with the repairs of §12.1.1; in the iOS build, `markdown_seed` for the four writes of §12.1.0 and no others |
| document to markdown   | `Converter::serialize_note_body` (`crates/memry-core/src/markdown/convert/api.rs:186`), the port of the vault write-back's `serializeNoteBody`                                                                              |
| document to plain text | `extract_text`, a plain-text walk of the `prosemirror` fragment that keeps headings and list markers, drops everything else, and claims no markdown fidelity (§12.1.3)                                                      |

### 12.1.0 The core's markdown seed

`markdown_seed` (`crates/memry-core/src/crdt/markdown_seed/mod.rs`) builds blocks from markdown
for four writes and no others:

| Write                                | Entry point                                                                                                                                                                                                                                          | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a journal day opened from a template | `seed_document` (`crates/memry-core/src/crdt/markdown_seed/mod.rs:416`), called through `seed_empty_body_in` (`crates/memry-core/src/domain/body_write.rs:348`) by `open_day_from_template` (`crates/memry-core/src/domain/journal_ops/seed.rs:112`) | seeds an **empty** body only. A body that holds anything is refused, because a second tree beside the first is the whole-fragment replace §12.5.0.1 forbids (`crates/memry-core/src/crdt/markdown_seed/mod.rs:413-415`, `:422-424`)                                                                                                                                                                                                                                                                                                                                                           |
| a note created from a template       | `seed_document`, through `seed_empty_body_in` (`crates/memry-core/src/domain/body_write.rs:348`), called by `create_note` in the note's create transaction (`crates/memry-core/src/domain/templates.rs:162`)                                         | seeds the new, empty body with the `{{title}}`-substituted content, the same bytes as the payload `content` and `seed_markdown`. The same empty-body rule as the journal row                                                                                                                                                                                                                                                                                                                                                                                                                  |
| a filed inbox article                | `append_markdown_in` (`crates/memry-core/src/crdt/markdown_seed/mod.rs:436`), through `append_markdown` (`crates/memry-core/src/domain/body_write.rs:139`)                                                                                           | appends after whatever the body holds, under the article's link mention, as desktop's `generateNoteContent` does (`crates/memry-desktop/src/services/inbox_items/filed_note.rs:120-123`)                                                                                                                                                                                                                                                                                                                                                                                                      |
| text pasted into a block on iOS      | `plan` (`crates/memry-core/src/crdt/markdown_seed/mod.rs:302`), through `BlockEdit::PasteMarkdown` (`crates/memry-core/src/crdt/body_edit/paste.rs:25`)                                                                                              | reads the text as desktop's converter reads a vault file, not as BlockNote's own paste of `text/plain` (`apps/desktop-tauri/src/renderer/src/components/note/content-area/table-cell-paste.ts:69-88`), which builds no callout, math block, toggle or embed (`crates/memry-core/src/crdt/markdown_seed/mod.rs:18-22`); each `\r\n` and `\r` reads as `\n` (`:302-303`). The blocks go in at the caret: below the text before it, above the text after it, which moves to a block of the target's type, and in place of an empty block (`crates/memry-core/src/crdt/body_edit/paste.rs:50-60`) |

**The seeded document MUST be the one desktop builds from the same bytes.** Each stage of
desktop's conversion is ported with its quirks, and
`packages/contracts/test-vectors/markdown-seed.json` pins the result, generated through the
production parse path (`crates/memry-core/src/crdt/markdown_seed/mod.rs:12-22`). The built set
is paragraphs, headings, bullet, numbered and check lists, quotes, code blocks, mermaid diagrams,
dividers, pipe tables, images and videos (a line of their own, lifted out of a paragraph or a
heading, or inline in a table cell), the YouTube, bookmark, whiteboard and file marker lines,
callouts, `$$` math blocks, quotes of more than one paragraph or heading, Memry's
`<details data-memry-toggle>` toggles, inline bold, italic, strike, code and links, the
`((date:…))` and `((mention:…))` tokens of an unstyled run as their nodes (§12.1.1.1,
§12.1.1.2), and raw HTML the editor has no node for, as text (`:24-40`). A construct outside it
keeps its source lines as literal text, one paragraph per
non-blank line. A construct that changes how desktop reads the whole text, such as CriticMarkup,
a link reference definition or a column region, sends every line there. A fallback drops no
text (`:42-52`). A built table keeps every cell, as desktop's converter does: a `|` inside a code
span splits no cell, and a body row wider than the header row widens the table, the header and the
shorter rows padded with empty cells. A header row spelled like a delimiter row (`| --- |`) widens
like any other (`:54-59`, `crates/memry-core/src/crdt/markdown_seed/table.rs:22-38`;
`packages/editor-schema/src/inline/cell-code-spans.ts:178-197`,
`packages/editor-schema/src/table-width.ts:82-91`, `:119-142`). A callout or a structured quote is
claimed as desktop claims it: when serializing its parsed body gives back its bytes, or when
the canonical form it would write instead settles, and a quote that parses to one paragraph
stays a flat quote
(`packages/editor-schema/src/blocks/markdown.ts:254-274`, `:298-309`,
`packages/editor-schema/src/blocks/quote.ts:183-204`, `:262-296`;
`crates/memry-core/src/crdt/markdown_seed/claims.rs:158-185`, `:257-270`, `:305-329`). A
quote's last paragraph takes the lines after the run that open no block (not blank, a list item,
a heading, a fence, a quote, an HTML tag, a table row, a rule or a setext underline), so `> q\nsee`
is one quote and `> q\n>\n> r\nlazy` ends in the paragraph `r` and `lazy`; a run whose last line
opens a block or holds a fence takes none, and a callout's body ends at its last `>` line
(`packages/editor-schema/src/blocks/quote.ts:83-140`,
`crates/memry-core/src/crdt/markdown_seed/claims.rs:371-407`, `:432-457`). A `$$` math run owns its
paragraph where the parser ends one after it, which includes a line a setext underline sits under
(`$$\ny\n$$\nH\n---` is math and a heading)
(`packages/editor-schema/src/blocks/block-starts.ts:71-83`,
`packages/editor-schema/src/blocks/markdown.ts:565-591`,
`crates/memry-core/src/crdt/markdown_seed/block_starts.rs:159-180`,
`crates/memry-core/src/crdt/markdown_seed/claims.rs:267-289`). The core
serializes a body of paragraphs and headings exactly and keeps a run holding any other block (a
table, a code block, an image), a list, a nested quote or a comment as literal text
(`crates/memry-core/src/crdt/markdown_seed/roundtrip.rs:1-7`). The serializer writes text as
desktop's writer does, which escapes with a backslash each character that would read back as
markup, judged on the block as spelled: a `*` or `_` that pairs, a backtick that is not alone, a
`~` beside a `~`, a `]` before `(` or inside link text, a `!` before `[` (past the delimiters of
a run that goes on into the link), a `\` before an escapable character, a newline or the block's
end, and the first character of a line that opens a block (`#`, `>`, `-`, `+`, `*`, `1.`, a
thematic break, a table delimiter row, and a table row after the first line), which a run's
closing delimiters and a link's `](address)` before the break do not hide. Text that holds none
keeps its bytes, a break in a heading is `<br>`, a link whose
text is its address keeps its brackets (`[a](a)`), a code span with a space at both ends gains
one at each end, and an empty heading is written `#`
(`packages/editor-schema/src/inline/markdown-escapes.ts:45`, `:155-168`, `:170-188`, `:190-223`,
`:254-264`, `:295-325`, called from `packages/editor-schema/src/inline/html-comment.ts:198`;
`packages/editor-schema/src/inline/markdown-escapes.ts:190`, `:229`, `:382`;
`crates/memry-core/src/crdt/markdown_seed/escapes.rs:50`, `:266`, `:294`). A mark's delimiters
stay outside its run's edge whitespace and breaks, a break belongs to the run it was split from,
and a run the parser would misread with stars is spelled with underscores: an italic run whose
content starts with a star or ends in a bare one, a bold run whose content ends in a bare one (a
star the escaper escaped, as in `*a\**`, meets no delimiter), and a run with no leading edge
whose stars would touch the stars of the run closed right before it (`*a*__b__`, `**a**_b_`).
The underscores stay only where the parser reads them: not between two word characters, not
beside another underscore, and not after a bare `_` earlier in the paragraph that could open a
run, and a block whose escaped runs are spelled with underscores escapes every `_` in its text
(`packages/editor-schema/src/inline/emphasis-runs.ts:318`, `:343`, `:363`, `:395`, `:411`;
`crates/memry-core/src/crdt/markdown_seed/run_writer.rs:37`, `:88`, `:109`, `:163`, `:237`,
`crates/memry-core/src/crdt/markdown_seed/escapes.rs:77-89`). A code span is fenced with the
fewest backticks no backtick run inside it has, with a space each side when it starts or ends in
a backtick (`c``c` stays `` `c``c` ``)
(`packages/editor-schema/src/inline/emphasis-runs.ts:254`,
`crates/memry-core/src/crdt/markdown_seed/roundtrip.rs:155`). A block holding a mark beside another, link text with a backtick, a link address with a
backslash, angle bracket, whitespace or unbalanced parenthesis, a break in a code run, or a break
at a paragraph's start or end or in a run of three or more, is not decided and stays literal
(`packages/editor-schema/src/inline/emphasis-runs.ts:67`, `:143`, `:225`;
`crates/memry-core/src/crdt/markdown_seed/items.rs:31`,
`crates/memry-core/src/crdt/markdown_seed/roundtrip.rs:23`, `:36`, `:44`, `:136-147`). A code block's `language`is its
fence's info string,`""`for an untagged fence or an indented run, never BlockNote's`javascript` default (`packages/editor-schema/src/schema.ts:80-89`,
`crates/memry-core/src/crdt/markdown_seed/blocks.rs:290-316`).
BlockNote trims it, so ` `  ` x `is the language `` ``` x ``, with or without a backtick in it (desktop's
code-span mask leaves such a line alone,`packages/editor-schema/src/inline/cell-code-spans.ts:50`, `:188`). No backtick fence can
hold a language with a backtick, so write-back spells such a block with a tilde fence, longer than any
run of tildes in the code, and a space before a language that opens with a tilde
(`packages/shared/src/code-fence-language.ts:24`, `:46`, called from the Electron desktop's converters;
the Rust converter's `crates/memry-core/src/markdown/shared/code_fence_language.rs:25`, `:54`, called from
`crates/memry-core/src/markdown/convert/serialize.rs:35`, `:43`); a reader
takes the tilde fence as it takes any other.

**Comments, and what the core follows from the parse rather than from the markdown.**

- **`%% … %%` comments are `htmlComment` nodes (§12.7).** Desktop masks every comment outside
  code before any line is split (`crates/memry-core/src/markdown/convert/body.rs:207-214`,
  `packages/shared/src/html-comments.ts:173`, boundaries from `walkMarkdown`,
  `packages/shared/src/markdown-code.ts:281`, including a comment that crosses a table cell end
  as text and a code span's pipe as part of the cell, `:473`), and again on each chunk it parses.
  The core walks the text the same way and masks each `%%` comment to one word, then turns the
  word into a node once the blocks exist, in the block's marks, and back into its bytes inside a
  code span, a link label and a code block, and in a prop
  (`crates/memry-core/src/crdt/markdown_seed/comments.rs:106`, `:333`;
  `crates/memry-core/src/crdt/markdown_seed/comment_nodes.rs:88`;
  `packages/editor-schema/src/parse-markdown.ts:241`, `:313`, `:323`). A `%%` that never closes,
  or sits in code, is text. The scan reads a code span within one line and BlockNote pairs the
  backticks across the paragraph, so a comment that crosses lines inside a span is masked before
  the span is read and comes back as the span's bytes. Its `\n` becomes a hard break between two
  runs that keep the span's or the label's marks, as `inlineContentToNodes` makes of any `\n` in a
  run, and a code block keeps the `\n` in its text
  (`crates/memry-core/src/crdt/markdown_seed/runs.rs:361`). Desktop serializes a comment back as
  its source, so it decides a callout or a quote whose body holds one by a proof the core does not
  run: a body of one paragraph stays a flat quote, any other keeps its lines as literal text
  (`crates/memry-core/src/crdt/markdown_seed/claims.rs:213-219`).
- **A backtick is read as the parser reads it, so a comment between two is a node or code the
  same way on both sides.** A backslash makes the backtick after it text. A run of backticks
  closes on the next run of exactly its length; with none, the parser retries from each later
  backtick of the run against the shorter run left, longest first, so ` a`x b`c `` is `a`, the
  span `x b`, then `c`. A run of three or more that opens a line is a fence's and pairs only
  with a run of its own length. A fence opens on any such line, a backtick in its info string
  included (`` ```a`b ``), and what is inside it is code to its closer, where CommonMark would
  read the line as text and the closer as an opener. The comment scan opens such a fence where the
  parser does, flush left or up to three spaces in at a block start, so its info string ends with
  its line: a comment opened there that does not close on it is text, and a comment in the lines
  after it is code. A block starts on the first line and after a blank line, a heading (`#` alone
  included), a fence's closing line or a thematic break, a list item's first line, a bare item
  marker on the first line or under a blank line or an item, a quote line whose content is a
  heading, a thematic break or a list item, a setext `=` underline under a line that is no
  heading, rule or fence line, and a table's delimiter or body row when the fence line holds no
  pipe. The line above is read as the parser reads it: as written, or, when it closes a comment
  that crossed lines, as the text before the comment on its opening line, one word, and the text
  after its close, so `# h %% a\nb %%` ends a block and `%% a\n# b %%` does not. A list item's
  later lines are left out: whether a fence under one leaves the item depends on the item's
  content indent. The comment walk and the search for a comment's close share that test
  (`packages/shared/src/markdown-code.ts:149`, `:176`, `:324`, `:508`;
  `crates/memry-core/src/crdt/markdown_seed/comments.rs:152`, `:368`, `:375`;
  `crates/memry-core/src/crdt/markdown_seed/block_starts.rs:93`;
  `crates/memry-core/src/crdt/markdown_seed/comment_closes.rs:42`, `:89`). A span crosses lines within its paragraph or its
  quote, and stops at a heading, a list item's first line, a table row and any line that starts
  a block. The parser reads that text from left to right, and a strike, a bold or an italic run or
  a link takes its text to its closer before a later token is read, so a backtick inside one that
  opened before it is that text and opens no span, and a link's address is read as written: an
  empty-label link after such a backtick is a node whatever backtick follows it
  (`packages/editor-schema/src/inline/code-spans.ts:218`;
  `crates/memry-core/src/crdt/markdown_seed/inline.rs:119`, `:155`). A fence indented one to three
  spaces ends the paragraph above it when the next line underlines it, and opens a block there; the
  equals signs under a line are that line's heading, and start no paragraph, so a fence indented
  after them opens a block too
  (`packages/editor-schema/src/inline/code-mask.ts:60`, `:109`, `:134`;
  `crates/memry-core/src/crdt/markdown_seed/block_starts.rs:159`). In a list item the fence is read
  past the item's content indent. Anywhere else a fence line is a line of the paragraph or quote it
  sits in, indented by a tab or four spaces, or under a list marker whose blanks are a hard break,
  and a link on it is read as on any line of that text. A quote line after a quote's lazy lines
  opens another quote, and a rule ends the lazy lines
  (`packages/editor-schema/src/inline/code-mask.ts:89`, `:100`, `:119`;
  `crates/memry-core/src/crdt/markdown_seed/tokens.rs:63`). Every scan that has to agree with
  the parser follows the same
  rule: the comment walk and a cell's pipe, the cell's blanks, and the empty-label link scan
  (`packages/shared/src/markdown-code.ts:542`, `:625`;
  `packages/editor-schema/src/inline/cell-code-spans.ts:152`;
  `packages/editor-schema/src/inline/code-mask.ts:38`, `packages/editor-schema/src/inline/code-spans.ts:247`;
  `crates/memry-core/src/crdt/markdown_seed/backtick_runs.rs:68`, `:90`, `:112`). So
  `` \`%%x%%\` `is a backtick, a comment node and a backtick, and` a``%%x%%b`c `` holds the
  comment in its span as the bytes `%%x%%b`. A row's blanks in a code span are kept unless the
  row holds a bracket or a tag, and an empty-label link outside code is no bracket, because it
  is a token by then (`crates/memry-core/src/crdt/markdown_seed/table.rs:99`, `:122`).
- **A link with no label is an `htmlComment` node (§12.7).** Desktop masks `[](u)`, a blank label
  and a title included, to a comment's token after the pipe escape, outside code, an image and an
  escape, and only when the whole link is on one line
  (`packages/editor-schema/src/inline/empty-links.ts:90`,
  `packages/editor-schema/src/parse-markdown.ts:412`). The core reads the link where its parse
  finds it and writes the same node. One whose address crosses a line is no node: it stays the
  text it was, a soft break in it included, in every block that holds text. Desktop escapes the
  `[` and `]` of such a link so the parse reads no link there, and leaves it alone inside a
  link's address or an image, where the parse reads the text as written, and on a fence's info
  line (`packages/editor-schema/src/inline/empty-links.ts:141`); the core builds the same text
  where its inline parse finds the link (`crates/memry-core/src/crdt/markdown_seed/inline.rs:202-206`).
- **A link or an image whose address no markdown writes back as itself is text.** The parse ends an
  address at its first blank, so `[b](x(y\nz) w)` is a link to `x(y`, `![i](x(y z) w)` an image of
  it, and `[b]([](u\nv))` a link to `[](u`. Written, `x(y` gains a backslash the parser keeps, so each
  save changed the address, and an image's address went out bare and was read as no image. An
  address that leaves a parenthesis open, or holds a line break (`[b](<x\ny>)`), stays the text it was
  with its `[` and `]` escaped, the link inside it too; a hard break is no line break there. A blank in an
  address with its parentheses closed is still the link, whole (BBF-109). Desktop escapes the
  brackets before it masks the empty-label links, reading a code span as BlockNote does, across a
  line (`packages/editor-schema/src/inline/unwritable-links.ts:45`,
  `packages/editor-schema/src/inline/code-mask.ts:38`,
  `packages/editor-schema/src/parse-markdown.ts:412`; the Rust converter's
  `crates/memry-core/src/markdown/schema/unwritable_links.rs:55`, `crates/memry-core/src/markdown/schema/parse_markdown.rs:86`); the core's seed reads the same text
  (`crates/memry-core/src/crdt/markdown_seed/links.rs:34`,
  `crates/memry-core/src/crdt/markdown_seed/inline.rs:188`, `:285`). Seed, write, seed builds the
  document the first seed built, and the second write the bytes of the first
  (`crates/memry-core/tests/markdown_proptest.rs:188`).
- **A `<!--` comment is not built.** It keeps the block-level fallback above, and a `<!--`
  comment that spans lines sends every line to it, because desktop reads the lines around it
  as one word (`crates/memry-core/src/crdt/markdown_seed/comments.rs:310`).
  The one place a `<!--` comment is built is the `<summary>` line of a `<details>` block that is no
  toggle: desktop has masked it to a word by then, so it is a node among the line's text, and the
  core turns each closed one outside a code span into the same token before it hides the line's `<`
  (`crates/memry-core/src/crdt/markdown_seed/comments.rs:281`,
  `crates/memry-core/src/crdt/markdown_seed/toggles.rs:235`).
- **A mask's word never reaches a document.** The read path hides a construct behind a word drawn
  once per process (`MEMRYCMT…X`, `MEMRYHBK…;`, a code span's blanks, a `<details>` tag, a spaced
  address, a raw-HTML tag, a `((mention:…))` token) and swaps it back in every string a block carries: a run's
  text, a link's address, and every prop, a code fence's language, an image's alt and address, a
  `$$` block's formula and a marker line's address among them. A comment there is its bytes. A
  hard break is no part of an address, so `[a](u  \nv)` is the address `u`, the one the parser
  reads with no mask. The core restores the same strings in one pass over the plan
  (`crates/memry-core/src/crdt/markdown_seed/props.rs:25`, `:37`;
  `crates/memry-core/src/crdt/markdown_seed/runs.rs:201`), as desktop does
  (`packages/editor-schema/src/parse-markdown.ts:133`, `:177`, `:308`;
  `packages/editor-schema/src/note-markdown.ts:104`; `packages/shared/src/hard-breaks.ts:420`).
  A word left in a document would be written into the vault as text no other process can decode.
- **A token an older build left in a document never reaches the file.** A build that missed one
  of those strings stored its placeholder in the document, and the word went with the process
  that drew it, so no later process can put it back. Write-back drops every placeholder of the
  shapes a build made, from every string a block holds: `MEMRY`, a kind (`HBK`, `DLT`, `CSP`,
  `TKN`, `ICO`, `ICC`, `EMO`, `EMC`, `EMK`, `EMU`, `LNK`, `CMT`, `EMB`), a word of twelve
  capitals, the payload that kind has (digits, hex, one `S` or `T`, or none) and its end mark
  (`;`, `X` or `:`, and `:MEMRYICC<word>;` takes its colon). A hidden `<details>` tag comes back
  as the `<` it stood for and every other token is dropped, so `[a](uMEMRYHBK<word>0;)` is written
  `[a](u)`. Text that spells a kind with no word is the author's and stays, as `MEMRYHBK0;` does
  (the rule below), and the table probe's and the link card's markers never leave the call that
  made them. Only the writer drops tokens: a seed reads none back out of text. The Rust
  converter drops them on the same write. The scan tries each `MEMRY`
  once, with no backtracking
  (`packages/shared/src/stale-mask-tokens.ts:106`,
  `crates/memry-core/src/markdown/shared/stale_mask_tokens.rs:117`,
  `crates/memry-core/src/markdown/convert/canonical.rs:163`,
  `crates/memry-core/tests/markdown_stale_mask_tokens.rs`,
  `packages/editor-schema/src/stale-mask-tokens.test.ts`).
- **A `((date:…))` or `((mention:…))` token is its node, as desktop's seed makes it (§12.1.1.1,
  §12.1.1.2).** Desktop hides each token outside a fence behind a placeholder before the parse,
  so no `_` or `*` in a payload reads as emphasis, and puts it back in every run
  (`packages/editor-schema/src/inline/token-masking.ts:64`, `:90`, called from
  `packages/editor-schema/src/parse-markdown.ts:424`, `:140`). The raw-HTML scan that follows reads a token as that
  numbered placeholder, so a `<` in a payload opens no tag. The core does the same, then writes each
  placeholder as a word that carries the token's bytes in hex (`MEMRYTKN<word><hex>X`), which needs
  no table to put back
  (`crates/memry-core/src/crdt/markdown_seed/mentions.rs:81`, `:111`, `:142`, called from
  `crates/memry-core/src/crdt/markdown_seed/blocks.rs:52` and
  `crates/memry-core/src/crdt/markdown_seed/runs.rs:355`). Once the blocks exist, each token in
  a run with no mark, of any block but a code block or a diagram, table cells and children
  included, becomes the node `inline_tokens` decides
  (`crates/memry-core/src/crdt/markdown_seed/mod.rs:337`,
  `crates/memry-core/src/crdt/markdown_seed/mentions.rs:185-198`,
  `crates/memry-core/src/crdt/inline_tokens/mod.rs:161`). That includes the literal paragraphs
  a block's fallback keeps. A fallback of the whole text returns before the promotion, so its
  tokens stay text (`crates/memry-core/src/crdt/markdown_seed/mod.rs:325-335`). A token the core
  cannot decide keeps its block's lines as literal text, reported as "mention or date token this
  port cannot decide" (`crates/memry-core/src/crdt/markdown_seed/prepare.rs:181-182`,
  `crates/memry-core/src/crdt/markdown_seed/mentions.rs:177`): a link whose host the core's URL
  port does not normalize, which is an IPv4 shorthand, a punycode or non-ASCII host, or any
  `file` URL (`crates/memry-core/src/crdt/markdown_seed/web_url.rs:128`,
  `crates/memry-core/src/crdt/inline_tokens/link.rs:35`, `:44`); a date that only salvage
  accepts and whose `dateISO` is not in the ECMAScript date-time format
  (`crates/memry-core/src/crdt/inline_tokens/date.rs:117`, `:136`); and a date payload whose
  JSON holds a `\u` escape serde refuses (`:66`). A token in a link's address, an image or any other prop is put back as it is in a run,
  after the raw-HTML tag that held it, as desktop's `restoreMasks` does
  (`packages/editor-schema/src/parse-markdown.ts:133`;
  `crates/memry-core/src/crdt/markdown_seed/props.rs:25`,
  `crates/memry-core/src/crdt/markdown_seed/raw_html.rs:399`). The `date mention:`
  and `link mention:` cases of the `markdown-seed` vectors pin the document
  (`packages/contracts/scripts/vectors/markdown-seed-cases-mentions.ts:40-121`).
- **An image's `url` is the DOM's `img.src`.** An absolute address is written in the WHATWG
  serialization (`http://e.com` is `http://e.com/`, the scheme and host lowercased, a default
  port dropped, dot segments resolved, `é` and `{` as `%XX`); a relative one stays as written;
  a `<video>` and an `inlineImage` keep the attribute as written. An address the core does not
  serialize (an IPv4 or punycode host, `file:`, a backslash, a special scheme without `//`) keeps
  its line as literal text
  (`crates/memry-core/src/crdt/markdown_seed/web_url.rs:203`,
  `crates/memry-core/src/crdt/markdown_seed/media.rs:284`).
- **A code span keeps its blanks on any line with a pipe.** `maskCellCodeSpans` hides each space
  and tab of a code span on every line that holds a `|` and no `[`, `]` or tag, not only a table
  row, so `` ` |`é `` keeps its leading space and `` ` a`b `` does not
  (`packages/editor-schema/src/inline/cell-code-spans.ts:178-197`,
  `crates/memry-core/src/crdt/markdown_seed/code_spans.rs:37`). A code span at the start of a
  block keeps its leading space too: `` ` *a` b `` is the code ` *a`
  (`packages/editor-schema/src/parse-markdown.ts:189`,
  `crates/memry-core/src/crdt/markdown_seed/runs.rs:296`). A code span of nothing but spaces and
  tabs is hidden the same way on any line, a pipe or not, so a block that holds only such a span
  (`` ` ` ``, `` - `  ` ``) keeps it: read back as plain blanks, the block was empty and went
  with it (`packages/editor-schema/src/inline/cell-code-spans.ts:190`,
  `crates/memry-core/src/crdt/markdown_seed/code_spans.rs:44`).
- **A marker alone on its line is an empty block.** A flush-left heading line of `#` to
  `######` with nothing after it is an empty heading (an indented one gets no placeholder and
  is left to the parser), and a bullet (`-`, `*`, `+`), a number (`1.`, `1)`) or
  a to-do (`- [ ]`, a box only after a bullet) with nothing after it is an empty item, where
  BlockNote's parser reads each as a paragraph of the marker. An item line counts only at the
  top of the text, after a blank line or after another item line, so `-` under paragraph text
  stays text, and never inside a fence; an empty to-do has no box to be a setext underline, so it
  counts after any line (`# H\n- [ ]`, `one\n- [x]`). Desktop gives each such line a placeholder word for the
  parser and takes it back out (`packages/editor-schema/src/empty-blocks.ts:24-30`, `:37-53`,
  `:63-78`, `:29`, `:37`, called from `packages/editor-schema/src/parse-markdown.ts:440`, `:460`), and strips
  any it left inside text, so the last
  line of `1. \n2. ` is an empty numbered item, not a paragraph; the core does the same
  (`crates/memry-core/src/crdt/markdown_seed/empty_blocks.rs:28`, `:140`, `:54`,
  `crates/memry-core/src/crdt/markdown_seed/blocks.rs:63`, `:94`). A placeholder the parser
  does leave in text keeps its chunk literal (`crates/memry-core/src/crdt/markdown_seed/empty_blocks.rs:70`).
- **Whitespace at a mark's edge is outside the mark.** After a block is parsed, each maximal
  run of items holding bold, italic or strike (a link counts when all its text does) loses its
  first item's leading and last item's trailing spaces, and the line breaks after those, to plain
  text beside it, tried for bold
  then italic then strike, and equal neighbours are joined: ``**`a` x `c`**`` is code `a`, a
  space, bold `x`, a space, code `c`, and `**see ![x](u)** now` is bold `see`, then `  now`. A
  code span and a link are not trimmed, a space beside a comment stays, and a code block's
  text is left alone
  (`packages/editor-schema/src/inline/emphasis-runs.ts:463`,
  `packages/editor-schema/src/parse-markdown.ts:338`, `:462`;
  `crates/memry-core/src/crdt/markdown_seed/emphasis_edges.rs:51`, `:82`, `:144`, `:154`, called from
  `crates/memry-core/src/crdt/markdown_seed/blocks.rs:108`).
- **A quoted callout, a quote and a `$$` math block are claimed where the parser opens a
  block, not only after a blank line.** A `>` line opens one unless the line above is a `>`
  line; any other line opens one after a blank line, a heading, a fence, a thematic break, a
  list item (and its indented lines) or a table, counted from the first line the same parse
  reads, which is every line after a claimed block. So `# H\n> [!tip]\n> d` is a heading and a
  callout, and `one\n> [!tip]\n> d\ntwo` a paragraph, a callout and a paragraph. A bare
  `[!info]` still wants a blank line above. A `$$` block also ends at a line where a paragraph
  ends (a heading, fence, quote, rule other than dashes, list item, table row or `<!--`), not
  only at a blank line, and the space after a `>` is optional: `>more` is a quote line
  (`packages/editor-schema/src/blocks/block-starts.ts:46`, `:71`,
  `packages/editor-schema/src/note-markdown.ts:302`, `packages/editor-schema/src/blocks/markdown.ts:580`,
  `packages/editor-schema/src/blocks/quote.ts:105`;
  `crates/memry-core/src/crdt/markdown_seed/block_starts.rs:66`, `:159`,
  `crates/memry-core/src/crdt/markdown_seed/markers.rs:54`,
  `crates/memry-core/src/crdt/markdown_seed/claims.rs:272`, `:383`).
- **An image that would be a marker line is that block, and an unreadable file marker is a
  comment.** After each unclaimed run of lines is parsed, an image block whose caption is empty
  and whose `![name](url)` reads as a YouTube embed, a bookmark or a whiteboard is that block,
  so `see ![](youtube-url)` is a paragraph and an embed and an indented `![whiteboard](…)` is a
  whiteboard. A line of the file-marker shape whose JSON does not parse is an `htmlComment`
  holding the line's bytes. The core decides a JSON text only where `JSON.parse` surely fails
  too (not with a `\u` escape, a `[` or a digit), and keeps the line literal otherwise; an
  address it cannot judge keeps the run literal
  (`packages/editor-schema/src/note-markdown.ts:275`, `:389`, `:494`;
  `crates/memry-core/src/crdt/markdown_seed/media.rs:145`, `:157`,
  `crates/memry-core/src/crdt/markdown_seed/markers.rs:42`, `:98`).
- **Raw HTML the editor has no node for is text.** A lossless parse hides each such tag from
  the markdown parser, which would drop it or split its paragraph, and writes it back as the
  characters it was written with. Hidden are `<kbd>`, `<sup>`, `<mark>`, `<div>`, `<p>`,
  `<summary>`, a `<details>` without `data-memry-toggle`, any name with a hyphen, a `<span>`
  without `style`, `<script>` and `<style>` with their bodies, `<!x>`, `<?x?>`, `<![CDATA[x]]>`.
  Handled, and read as before, are `b strong i em u s del strike code a
  img br` (any case, open, close or self-closing), the tags the parser turns into a node
  (`figure figcaption video audio source h1` to `h6`, `hr blockquote pre ul ol li`, and a table
  with `thead tbody tfoot tr td th caption colgroup col`, each family whole, because a table
  with its cells hidden reads as empty), a `<span>` with `style` and the `</span>`
  that closes it, `<details data-memry-toggle>` and `<input type=checkbox>`. A captioned image is written
  `<figure><img><figcaption>`, so `figure` and `figcaption` are handled for that reason.
  A `<!-- c -->` comment on one line inside a hidden tag (`<kq a="<!-- c -->">`) is part of the
  tag's characters, not a comment node; a comment over more than one line, or a `%%` comment,
  stays a node. A `</span>` closes the innermost `<span>` open in the text: it ends a colour or
  underline span when that is one, and is the text `</span>` when it closes a plain `<span>` or
  none, so neither is lost for a coloured span elsewhere in the note. The writer spells the text
  `<span>` or `</span>` as `\<span>` and `\</span>`, inside a coloured or underlined run too, so
  the next read keeps it as text: a `</span>` typed in a run does not end its colour, and a
  `<span>` left open does not take the run's closing tag, which a note saved twice used to gain
  once more each time. A backslash run before a tag the writer adds is the author's text, so the
  writer doubles its last backslash when the run is odd: `C:\` in a coloured run is written
  `C:\\</span>`, where `C:\</span>` would read as an escaped, textual tag, and the same holds
  before the `<span …>` that opens a run after plain text ending in a backslash, and for an
  underlined run (`packages/shared/src/inline-colors.ts:302-312`; the reader that takes an odd run as
  an escape is `:394`). The core writes no colour or underline span.
  Which handled tags count against the nesting cap is what the HTML parse that reads them holds
  open, not how many the text spells, because that parse recurses once per open element (4000
  unclosed `<b>` took 5 s there, 4000 `<ul><li>` 50 s, and 8000 overflowed the stack). A tag
  opened while 100 are held open is text, and so is the closing tag of that one, 100 being the
  core's `MAX_NESTING`, so no input reaches the parse deeper than that. The count follows the
  parse: an `<li>`, `<td>`, `<th>`, `<tr>`, `<caption>`, a heading or a table section closes the
  one of its kind that is open; a blank line, or the end of a paragraph, heading, list item or table
  cell, ends the marks (`b i u s a code` and their kin) opened in it, but the parse keeps them in
  its list of active formatting elements and opens them again in the next paragraph, three of any
  identical ones at most (a list item is a line that opens a bullet, or a number that may interrupt
  a paragraph, behind quote markers and up to three spaces; a table cell is each cell of a row of a
  table whose header row is followed by its delimiter row, so 105 items `- <i>itemN` or 105 rows
  `| <b>cN |` leave none of those marks past the cap); a tag that closes the paragraph it is in
  (`<ul>`, `<table>`, `<pre>`, `<blockquote>`, a heading) and a tag in an HTML block (a line
  starting with a block tag, up to the next blank line) stay open past a blank line; a second `<a>`
  closes the first. A closing tag pairs with the innermost open tag of its name that its scope can
  see, and one that closes
  nothing is read as it was. `br img hr source col input` hold nothing, a self-closing `<b/>`
  counts as the parse opens it, and so does a handled tag that closes on a later line, which hides
  only its `<` past the cap. Desktop and the core count it the same way.
  A tag that closes on its own line within 1024 UTF-16 units is one piece, so the characters
  in it pair with no mark outside it and `<x a="*">` gains no backslash on a round trip; every
  other `<` that opens a candidate, a tag that closes on a later line, one with no `>`, one
  past the bound and one with a `|` in it (a table row splits at the pipe first), hides only its
  `<` and leaves the rest to the markdown rules. Code spans, fences and the `<` that opens a link
  address (after `](`) hold no tag, and a `<!--` comment keeps its own machinery above.
  A backslash before a `<` that opens a hidden tag hides nothing, so `\<kq>` keeps its
  backslash and its tag as text. A backslash before the `<` of a whole handled tag
  (`b strong i em u s del strike code a img br`, the tags the parser turns into a node and
  `<input type=checkbox>` and a `<span>`, with a `style` or without, but not a
  `<details data-memry-toggle>`, which pairs with its closing tag across lines and is written as
  it is, so a typed one with text after it on its line loses the tag when read back) is the escaped
  `<`: the tag is text and the backslash is not, and `\\<b>` is a backslash and a tag. The writer
  spells the text `<b>` as `\<b>` and the text `</b>` as `\</b>`, so a note that says `<b>` in
  words stays one. Before this rule the text was written bare and the next read took it for a
  mark, and a note that held `\<b>x</b>` read as a backslash and a bold `x`. Such a note now reads
  as the text `<b>x` (the `</b>` after it closes nothing, and the HTML parse drops it as it drops
  any stray closing tag, where `\</b>` is kept) and writes `\<b>x`, which reads back as the same
  text. A note that holds a bare `<b>` is read as a mark, as before. An escaped
  tag counts for nothing against the nesting cap. A backslash before a closing tag that closes an
  open run is the run's own, not an escape: a build before this rule wrote a coloured or
  underlined run that ends in a backslash with it before the closing tag
  (`<span style="color:red">C:\</span> tail`), and read the tag as the close, so a read of those
  bytes with no record of the note (a new device, a re-index) closes the run and keeps the
  backslash as text. For a `</span>` the reader tells the two spellings of the same bytes by the
  paragraph: this build closes every run it writes with a tag no backslash escapes, so a
  `\</span>` closes the run it follows only when the paragraph has no other close for it, and a
  `\</span>` that closes a `\<span>` the text opened, or follows no run, is text. The tag is a
  close where a run is open in the block, and the tag's text where none is. Any other handled
  closing tag (`</u>`, `</b>`, `</a>`) that closes a tag the note holds open is read the same way;
  the core's scan leaves it unhidden, and a block holding the run falls back to desktop as it did
  (`packages/shared/src/inline-colors.ts:403`, `:565`;
  `packages/editor-schema/src/inline/raw-html.ts:420`, `:503`;
  `packages/editor-schema/src/inline/html-nesting.ts:229`;
  `crates/memry-core/src/crdt/markdown_seed/raw_html.rs:124`, `:219`;
  `crates/memry-core/src/crdt/markdown_seed/html_nesting.rs:228`;
  `crates/memry-core/tests/markdown_seed_vectors.rs:262-270`). A tag whose characters a mark boundary cuts
  through (`<kq a="` in plain text, `*` in bold, `">` in plain text) is written whole, with no
  mark on the characters inside it, since the reader keeps what is in a tag as text and the
  delimiters would become characters of the tag; the marks outside it stay. The core builds no
  mark inside a tag, so it needs no such rule. The scan is one pass over the text, with no pattern
  that backtracks. The core builds a line holding a handled tag as literal text, as before, and a
  line with a `<` it cannot place (a `<` before a letter, `/`, `!` or `?` outside code that the
  scan does not cover), or a hidden tag that holds a `<!--`, the same way
  (`packages/editor-schema/src/inline/raw-html.ts:88`, `:333`, `:365`, `:403`, `:446`, `:651`,
  `:659`,
  `packages/editor-schema/src/inline/html-nesting.ts:133`, `:187`, `:235`,
  `packages/editor-schema/src/parse-markdown.ts:430`, `:212`,
  `packages/editor-schema/src/inline/markdown-escapes.ts:123`, `:297`, `:322`, `:362`,
  `packages/shared/src/inline-colors.ts:331`;
  `crates/memry-core/src/crdt/markdown_seed/handled.rs:14`, `:265`, `:280`, `:305`,
  `crates/memry-core/src/crdt/markdown_seed/html_nesting.rs:113`, `:167`, `:234`,
  `crates/memry-core/src/crdt/markdown_seed/nesting.rs:9`,
  `crates/memry-core/src/crdt/markdown_seed/raw_html.rs:24`, `:131`, `:295`, `:329`,
  `crates/memry-core/src/crdt/markdown_seed/blocks.rs:53`, `:191`,
  `crates/memry-core/src/crdt/markdown_seed/escapes.rs:111`, `:174`).
- **`<details>` markup behind quote markers or a heading's `#`s is text.** A lossless parse hides
  the `<` of a `<details>`, `<summary>…</summary>` or `</details>` line that follows any
  `>` markers or `#` to `######` and a space (fenced lines excepted), so `> <details>` seeds a
  quote whose text is `<details>` and `## </details>` a heading `</details>`, where the parser
  used to drop the tag as HTML. The line may end in the breaks the writer puts after the
  markup, two spaces or `<br>` and the rest of the paragraph, so `> <details>  \n> b` and
  `<details><br><br><br>b` keep the tag. A tag the editor handles inside the markup is text as
  well, bare or behind the backslash the writer spells it with: `<summary>\<b>x\</b></summary>`
  and `<summary><b>x</b></summary>` both seed the text `<summary><b>x</b></summary>`. The
  backslash before the `<` of a handled tag is its escape on such a line as it is in a paragraph
  (the escaped-tag rule above) and goes with it, so a line the writer re-spells settles after one
  save; read as text, it gained three backslashes on each. A backslash before any other tag stays
  text, and the core hides the line's `<` the same way. Such a line is text, so a quote's
  paragraph runs on past it: `> <details>\nsee ![x](u)` is a quote holding the image, where the flat quote
  dropped it. The core builds the quote, callout or heading with the markup as its text, as it
  builds any raw HTML the editor does not handle (the next bullet); a run it cannot claim as
  desktop does, such as a nested quote, keeps its lines literal. A callout marker
  with an escaped bracket (`> \[!info]`) is a quote of that text, which the core builds
  (`packages/editor-schema/src/blocks/block-starts.ts:31-33`,
  `packages/editor-schema/src/blocks/markdown.ts:707`, `:764`, `:778`,
  `packages/editor-schema/src/blocks/quote.ts:126`,
  `packages/editor-schema/src/parse-markdown.ts:416`;
  `crates/memry-core/src/crdt/markdown_seed/toggles.rs:250`,
  `crates/memry-core/tests/markdown_seed_vectors.rs:55-67`,
  `crates/memry-core/tests/markdown_seed_details_lines.rs`).
- **A block nesting marker, or a run indented under a list item, keeps the whole source
  literal.** A `<!-- memry:block-nesting-level=N -->` line sets the nesting level of the text
  after it, and keeps that level for the text before the next marker, and a lossless parse reads
  a top-level item, a blank line, then a run indented to the item's text whose first line starts
  with `>` or is `$$` as that block nested under the item, between two markers it writes. The
  core reads no level, so a source holding a marker line, or such a run (not inside a fence,
  not under a deeper item, and only after a blank line), sends every line to the fallback
  (`packages/shared/src/block-nesting.ts:10`,
  `packages/editor-schema/src/blocks/item-children.ts:27`,
  `packages/editor-schema/src/note-markdown.ts:284`;
  `crates/memry-core/src/crdt/markdown_seed/prepare.rs:43`, `:55`, `:71`, `:101`).
- **The writer spells an emphasis run that would meet three stars with underscores.** An
  italic run whose content starts or ends with `*`, or a bold run whose content ends with one,
  is written `_…_` or `__…__` when its content holds no bare `_` and its opener is not between
  two word characters and not after, or its closer before, another `_`; otherwise it keeps its
  stars. A `<br>` ending a run, which a heading's break becomes, stays outside it, and a mark's
  delimiters do not count in deciding whether a break is at a paragraph's start or end. A
  quote body that no longer settles under these spellings is not claimed, so desktop reads it
  as a flat quote, which the core keeps as literal text
  (`packages/editor-schema/src/inline/emphasis-runs.ts:67`, `:318`, `:328`, `:363`,
  `packages/editor-schema/src/inline/markdown-escapes.ts:265`;
  `crates/memry-core/src/crdt/markdown_seed/run_writer.rs:37`, `:163`, `:176`, `:237`, `:280`,
  `crates/memry-core/src/crdt/markdown_seed/escapes.rs:382`).
- **A table row is never read as a hard break.** A line holding a `|` with a delimiter row
  below it opens a table, which runs until a line without a pipe, and a `\` ending
  one of its rows is the last cell's text, never a break token: `| a \` seeds the header cell `a \`
  (`packages/shared/src/hard-breaks.ts:91`, `:171-173`, `:241`;
  `crates/memry-core/src/crdt/markdown_seed/hard_breaks.rs:77`, `:129`).
- **A line end inside a code span is never read as a hard break.** A code span reads a line end
  as a space, so the `\` or the blanks before it are the span's text: `` `a\ ``, a newline and
  `` b` `` seed the code `a\ b`. A list item's line is joined to the lazy line after it only when
  no line kept above it in the paragraph holds a backtick, so no join lands in a span a line
  above opened, and the core writes a join that reaches a span as the `<br>` desktop reads there
  (`packages/shared/src/hard-breaks.ts:161`, `:190`, `:209`, `:255`, `:284`,
  `packages/editor-schema/src/parse-markdown.ts:205`;
  `crates/memry-core/src/crdt/markdown_seed/hard_breaks.rs:81`, `:106`, `:114`, `:144`, `:156`,
  `crates/memry-core/src/crdt/markdown_seed/runs.rs:350`,
  `crates/memry-core/src/crdt/markdown_seed/inline.rs:321`).
- **Text that spells a placeholder stays text.** The read path hides hard breaks, code span
  whitespace, table probes, `<details>` markup, colour spans, inline tokens, link cards, empty
  blocks and comments behind placeholders, and each carries a word drawn once per process
  (`MEMRYHBK<word><n>;`), so no note text spells one: `a  \nMEMRYHBK0;\nb` seeds the line
  `MEMRYHBK0;` as text after its break, and a document holding `MEMRY` text is seeded as any
  other, not kept as literal text (`packages/shared/src/mask-word.ts:11`;
  `crates/memry-core/src/crdt/markdown_seed/mask_word.rs:14`).
- **A paragraph with no visible text collapses its whitespace.** BlockNote's paragraph rule
  declines a `<p>` whose `textContent.trim()` is empty (`@blocknote/core`
  `src/blocks/Paragraph/block.ts:33-36`), so ProseMirror's default parse drops a leading,
  repeated or trailing blank and a blank right after a break: `` `\n`\n`\n` `` is a paragraph
  of one break, while the same breaks around an `x` keep every blank. A paragraph of nothing
  but blanks and no break leaves an empty paragraph or none by the blocks beside it, which the
  core does not decide: it keeps the line as literal text. A code span of spaces is not such a
  paragraph, since its blanks are hidden from the parse (above)
  (`crates/memry-core/src/crdt/markdown_seed/collapse.rs:31`, `:47`,
  `crates/memry-core/src/crdt/markdown_seed/blocks.rs:135`).

**Why the core parses here at all.** A day seeded from a template on the phone would otherwise
hold only `seed_markdown` until desktop built its document, and the first keystroke on the phone
would write blocks into an empty body that desktop's next write-back puts over the template text
(`crates/memry-core/src/crdt/markdown_seed/mod.rs:3-9`; JP022a in
`specs/005-ios-journal-parity/tasks.md:390-396`).

A note created from a template is seeded for the same reason. The core replaces every
`{{title}}` in the template's `content` with the note's title, as desktop's `applyTemplate` does
(`crates/memry-desktop-kernel/src/templates/mod.rs:130-131`, `packages/shared/src/template-placeholders.ts:1-3`),
copies the result into the payload and into `note_bodies.seed_markdown`, and seeds the document
from the same bytes in the same transaction
(`crates/memry-core/src/domain/templates.rs:4-19`, `crates/memry-core/src/domain/templates.rs:138-162`).
Desktop writes that `content` as the new note's file (§12.2 carve-out A).

**The race is the journal row's.** Desktop builds a document from the file only when the note's
fragment is empty (`crates/memry-core/src/domain/external_feed.rs:343-344`, `:383-385`). If desktop opens the
note after the record arrives and before the seeded updates do, both devices have seeded a tree,
and the merge holds the body twice. The window and the outcome are the same as for a journal day
opened from a template on the phone, and neither write closes it.

### 12.1.1 Desktop's pipeline

**Normative, and a client MUST NOT assume otherwise.** Desktop does more than BlockNote's
markdown parse and export.

- **Inbound**, `markdownToYFragment` (`crates/memry-core/src/markdown/convert/apply.rs:115-123`)
  runs `prepareFragmentSeed` (`crates/memry-core/src/markdown/convert/seed.rs:65-71`), which takes writing tools markers, CriticMarkup and link
  reference definitions out of the text before the parse, then `applyFragmentSeed` (`crates/memry-core/src/markdown/convert/apply.rs:63-75`),
  which writes the blocks and those side channels, then `recordMarkdownSourceInYDoc` (`:82`).
  The core's seed promotes the same tokens, except those §12.1.0 keeps as literal text.
- **Outbound**, the vault write-back calls `serializeNoteBody`
  (`crates/memry-core/src/domain/write_back.rs:200`,
  `crates/memry-core/src/markdown/convert/api.rs:186`,
  `crates/memry-core/src/markdown/convert/note_body.rs:98`). It runs `yDocToMarkdown`
  (`crates/memry-core/src/markdown/convert/restore.rs:136`), which serialises with
  `blocksToMarkdownPreserving` and `restoreLinkReferences` (`crates/memry-core/src/markdown/convert/canonical.rs:173-175`) and then runs
  `restoreMarkdownSource` (`crates/memry-core/src/markdown/convert/restore.rs:167`), and it applies `serializeCriticMarkup` last
  (`crates/memry-core/src/markdown/convert/note_body.rs:136`). Before it does, it carries each
  `criticMarkupMarks` element through the edits made since the file was written: it diffs the
  file's text against the doc's and maps the mark's offsets through the diff
  (`crates/memry-core/src/markdown/convert/note_body.rs:196-205`). **Writing the moved offsets
  back into the doc is optional, and the core does not**: its writer never writes a change of
  offsets alone (`crates/memry-core/src/markdown/convert/roots.rs:327-340`). Doc offsets are a
  hint. A reader re-places each mark by the file diff, then by the doc's range, then by a text
  match of its words (`crates/memry-core/src/markdown/convert/note_body.rs:150-168`). For the
  text match the core takes the first free copy of the words (`:279`), a known defect; the
  Electron desktop takes the copy nearest the stored offset, and writes moved offsets back after
  a local edit.

The renderer and main build their block and inline specs from one factory (§12.1), so the block
grammar of §12.6 and §12.7 is the same in both. **The out-of-band layer of §12.8 runs only on
desktop.** `markdown_seed` does not encode it: CriticMarkup and link reference definitions send
the whole text to literal paragraphs (§12.1.0).

#### 12.1.1.1 Link mentions are promoted at seed

**Normative.** `prepareFragmentSeed` promotes every `((mention:…))` token
(`packages/editor-schema/src/inline/link-mention-normalize.ts:20-31`, `:40-42`, through
`packages/editor-schema/src/inline/inline-token-promote.ts:177-223`), and so does the Rust
converter's `prepare_fragment_seed` (`crates/memry-core/src/markdown/convert/seed.rs:56`,
`crates/memry-core/src/markdown/schema/link_mention_normalize.rs:108`):

- A token is a match of `MENTION_TOKEN_REGEX`
  (`packages/editor-schema/src/inline/link-mention.ts:28`) in a text run of any block except a
  `codeBlock`, table cells and nested blocks included, whose payload `parseLinkMentionToken`
  (`:131`, ported as `crates/memry-core/src/markdown/schema/link_mention_normalize.rs:76`)
  accepts. A payload with no whitespace and no backslash is accepted when it percent-decodes to
  a non-empty string. The legacy ones are accepted too: `_ * ! ~ '` raw, as builds before #1844
  wrote them, and a stray whitespace or remark backslash, which the parse strips. A repaired
  payload must then be in the union alphabet and decode to a URL that the host rule below gives
  a host. A token inside a link label stays text.
- A token in a text run with any active style stays text
  (`packages/editor-schema/src/inline/inline-token-promote.ts:36-49`, ported as
  `crates/memry-core/src/markdown/schema/inline_token_promote.rs:28-37`): code, bold, italic,
  strikethrough, underline, or a text or background colour other than `default`. A
  `linkMention` node carries no styles, so promoting such a token would drop the backticks or
  delimiters around it on the next write-back (#4652). An unstyled token in the same paragraph
  is still promoted. The editor's open-time promotion
  (`apps/desktop-tauri/src/renderer/src/components/note/content-area/hooks/use-editor-sync.ts:235`)
  runs the same function, so no replica turns a styled token into a node.
  A build before #4652 that opens a doc this build seeded still promotes a styled token, and
  two such builds that open it before they sync each add a chip and duplicate the text after
  it (#3871). No version floor guards this: styled tokens come only from hand edits or other
  tools, since the app writes a chip outside the delimiters of a styled run, as in
  `A **x** ((mention:…)) **y** b.`.
- The token becomes a `linkMention` node with `url` set to the parsed URL and `domain` set to
  the host the host rule gives, with its first `www.` removed wherever it sits, or to the URL
  itself when the rule gives no host
  (`packages/editor-schema/src/inline/link-mention-normalize.ts:18-21`,
  `crates/memry-core/src/markdown/schema/link_mention_normalize.rs:68-70`).
  `title`, `favicon` and `siteName` stay empty; the editor fills them in on open.
- Text before and after the token stays in the run, with the run's styles.

**Host rule.** One rule, with no IDNA, decides both the URL check of a repaired payload and the
`domain` (`packages/editor-schema/src/inline/link-mention.ts:71-97`, ported as
`crates/memry-core/src/markdown/schema/link_mention_normalize.rs:25-66`). Each step works on code
points:

1. The URL starts with a scheme, `[A-Za-z][A-Za-z0-9+.-]*`, then `://`. The authority is what
   follows, up to the first `/`, `?` or `#`, or to the end. A URL without `://` right after its
   scheme has no host: `mailto:a@b.test`, `https:x.test`.
2. Everything up to and including the last `@` of the authority is dropped.
3. When the rest starts with `[`, the host runs up to and including the first `]`. The port
   separator is the first `:` after that point, or after the start otherwise. The host is what
   comes before it, and the port is what comes after.
4. The port is zero or more ASCII digits with a value of at most 65535.
5. A host that starts with `[` is `[`, one or more of `[0-9A-Fa-f:.]`, then `]`. Any other host
   is one or more code points, none of them U+0000 to U+0020, U+007F, `%`, `<`, `>`, `[`, `\`,
   `]`, `^` or `|`. Every code point from U+0080 up is allowed as it is: no mapping,
   normalisation, punycode or bidi check.
6. The host is the result with `A-Z` lowercased. Only ASCII changes case.

A URL that fails a step has no host. Node's `new URL` decided this before #4685, through the
IDNA of the ada build that each Node release bundles. That ada's bidi check differs from
RFC 5893, which the Rust `idna` crate applies. So Electron and the Rust seed promoted different
repaired tokens, and gave different domains, for hosts with Arabic or Hebrew letters,
Arabic-Indic digits or U+0640. The `mention-host-rtl`, `mention-host-ascii` and
`mention-host-refused` cases of the `markdown-convert` vectors pin the rule, and
`crates/memry-core/tests/markdown_link_mention_differential.rs` compares the two seeds on random
tokens, the RTL corpus included.

Compared with `new URL`, this rule:

- gives every IDN host as written where `new URL` gave punycode (`https://Bücher.DE` gives
  `bücher.de`, not `xn--bcher-kva.de`), and accepts the hosts its IDNA rejected
  (`https://١٢٣.com`, `https://a.שb.com`);
- gives no host for a URL without `://` (`mailto:`, `https:x.test`), or with a backslash, a
  percent-encoded host or a space before the scheme, where `new URL` parsed one;
- does not normalise IPv4 or IPv6 literals, and does not lowercase non-ASCII letters.

A well-formed token is promoted under either rule, so only its `domain` can differ. The token
bytes come from `url` alone (§12.7), so no file changes. A build before #4685 that opens a doc
this build seeded sees the decision and the domain this build made. It still promotes on open
a repaired token that this build left as text and `new URL` accepts, which is the two-build
race described for styled tokens above. The reverse direction holds too: a doc a build before
#4685 seeded keeps as text each repaired token whose host `new URL` rejected (`https://1.2.3.256`,
`https://[1:2]`, `http://999.1.1.1`, `https://xn--zz-.com`, `https://a.שb.com`), every upgraded
device promotes it on open, and two upgraded devices that open it before they sync can merge two
chips (#3871). Such tokens come only from hand edits or other tools, and no version floor guards
either direction.

The node serializes in the closed alphabet (§12.7), so a legacy token cannot come back from the
node alone: `a_b` and `a%5Fb` decode to the same URL. The source record (§12.10) keeps the file's
bytes while the paragraph holding the token is unedited, edits in other blocks included. When
that paragraph is edited, or the doc has no record, the token is written re-encoded. The
`legacy link mention token` cases of the `markdown-roundtrip` vectors pin both outcomes, and the
`link mention token in inline code` and `link mention token in italics, bold and strikethrough`
cases pin that a styled token round-trips as text. The `mention-underline-colour` case of the
`markdown-convert` vectors pins that an underlined or coloured token is seeded as text.
A build before #4478 re-encodes a legacy token once, on its next write-back of a doc this build
seeded; the URL does not change.

Desktop's seed MUST promote exactly these tokens, and the core's seed promotes them too, except
the ones §12.1.0 keeps as text. A token a seed leaves as text is promoted on open, by desktop's
editor (`apps/desktop-tauri/src/renderer/src/components/note/content-area/hooks/use-editor-sync.ts:233`)
or by the core on iOS (§12.1.1.3), and two devices doing that before they sync merge two chips
per mention (#3871, #4478). The race remains for a body an older build seeded, on desktop or in
the core, and for the tokens the core's seed keeps as text. It runs between any two devices that
open such a body before they sync, desktop or iOS.

#### 12.1.1.2 Date mentions are promoted at seed

**Normative.** `prepareFragmentSeed` promotes every `((date:…))` token, after the link mentions
of §12.1.1.1 (`crates/memry-core/src/markdown/convert/seed.rs:84`,
`packages/editor-schema/src/inline/date-mention-normalize.ts:17-28`), through the same traversal
(`packages/editor-schema/src/inline/inline-token-promote.ts:177-223`):

- A token is a match of `DATE_MENTION_TOKEN_REGEX` (`packages/shared/src/date-mention.ts:44`) in
  a text run of any block except a `codeBlock`, table cells and nested blocks included, whose
  payload `parseDateMentionToken` (`:123`) accepts, or failing that `salvageDateMentionToken`
  (`:168`). Both read either payload alphabet, `,` and `;` or base64url's `-` and `_`, and drop a
  stray `\`. Salvage accepts a JSON object with a non-empty string `anchorId` and a `dateISO`
  that `Date.parse` reads, such as a token from before the `remind` enum; it sets `remind` to
  `none` and `hasTime` to whether the payload's was `true`. A payload neither accepts stays
  text.
- A token in a text run with any active style stays text, by the rule and for the reason of
  §12.1.1.1 (`packages/editor-schema/src/inline/inline-token-promote.ts:36-49`). The editor's
  open-time promotion
  (`apps/desktop-tauri/src/renderer/src/components/note/content-area/hooks/use-editor-sync.ts:208`)
  runs the same function. A build before this rule promotes a styled token when it opens a doc
  this build seeded, and two such builds that open it before they sync each add a pill (#3871).
- The token becomes a `dateMention` node whose `anchorId`, `dateISO`, `hasTime`, `dateFormat`,
  `remind` and `timeFormat` are the parsed or salvaged payload's
  (`packages/editor-schema/src/inline/date-mention.ts:36-48`).
- Text before and after the token stays in the run, with the run's styles.

The node serializes in the closed alphabet (`packages/shared/src/date-mention.ts:119`), so a
token a current build wrote comes back byte-identical, and a base64url, escaped or salvaged token
cannot come back from the node alone. The source record (§12.10) keeps the file's bytes while the
paragraph holding the token is unedited; when that paragraph is edited, or the doc has no record,
the token is written in the closed alphabet. The `date token in bold` and
`date token in inline code` cases of the `markdown-roundtrip` vectors pin that a styled token
round-trips as text, and the `date mention:` cases of the `markdown-seed` vectors pin the
document the seed builds.

Desktop's seed MUST promote exactly these tokens, and the core's seed promotes them too, except
the ones §12.1.0 keeps as text. A token a seed leaves as text is promoted on open, by desktop's
editor (`apps/desktop-tauri/src/renderer/src/components/note/content-area/hooks/use-editor-sync.ts:206`)
or by the core on iOS (§12.1.1.3), and two devices doing that before they sync merge two pills
per date (#3871). The race remains for the bodies §12.1.1.1 names.

#### 12.1.1.3 Tokens a body already holds as text

**Normative.** A body seeded before §12.1.1.1 and §12.1.1.2, by desktop or by the core, holds
its tokens as text. The core promotes them with `promote_in`
(`crates/memry-core/src/crdt/inline_tokens/promote.rs:41`), by the rule its seed follows: each
token in a text run with no attribute but a `default` text or background colour, of any block but
a `codeBlock` or a `diagram`, table cells included, becomes its node, and a token the core cannot
decide stays text (`:25-37`, `:60-71`, `:191`; `crates/memry-core/src/crdt/inline_tokens/mod.rs:161`).
Only the run holding a token changes: its text from the first token on is cut, and the nodes and
the text between them follow it as siblings, each piece of text with the attributes it had
(`crates/memry-core/src/crdt/inline_tokens/promote.rs:139`, `:163`).
`promote_mention_tokens` writes the promotion as one local update, stored and queued in one
transaction, and a body with nothing to promote authors no update and writes nothing
(`crates/memry-core/src/domain/body_write.rs:146-159`, `:194-201`). `NotesWriter::promote_mention_tokens`
calls it for a live note, and `Journal::promote_day_mention_tokens` for a day's live entry,
which it never creates or revives (`crates/memry-core/src/api/notes_write.rs:292`,
`crates/memry-core/src/api/journal.rs:208`).

The iOS note page and journal day page promote after each pull of the body that completes,
never on the walk that opens the page: each sets the read model's `promoteMentionTokens` to
its editor's and requests a sync when the body changed
(`apps/ios/Memry/Features/Notes/NoteReadViewParts.swift:246-252`,
`apps/ios/Memry/Features/Journal/JournalDayPageModel.swift:63-67`), and calls it once the pull
returns with `stopped` false (`apps/ios/Memry/Features/Notes/NoteRead.swift:168`, `:221`;
`apps/ios/Memry/Features/Journal/JournalDayPageModel.swift:132`). A failed or partial pull, as
offline, promotes nothing. The order matters: a copy promoted before the pull that brings a
peer's promotion of the same text merges into two nodes, and the text after the first token
twice. The call goes through `BlockEditing.promoteMentionTokens`
(`apps/ios/Memry/Editor/BlockEditing.swift:59`, `:134-136`); a journal day's bridge answers it
with `promoteDayMentionTokens` (`apps/ios/Memry/Features/Journal/JournalNoteBridge.swift:172-175`).

This is desktop's open-time promotion (§12.1.1.1), with its race: two devices that promote the
same text before they sync each add a node (#3871). A body today's seeds build leaves neither
promoter anything to change, except the tokens the core's seed keeps as text (§12.1.0).

### 12.1.2 What this means for a non-desktop client

**Normative.** A non-desktop client is any client without desktop's converter: the core and
every shell over it. Such a client:

- MUST NOT parse or serialise BlockNote markdown, except through `markdown_seed` for the two
  writes of §12.1.0, or through the Rust converter of §12.1.4 in a build that enables the feature
  `markdown` (`crates/memry-core/Cargo.toml:27`), and for the display exception below;
- MAY strip inline markdown markers from a review mark's `visibleText` and `originalText`
  (§12.5.1) for display only: to list the words a mark covers and to find them on screen. It
  MUST NOT use the result to place a mark (its `start` and `end`) or write it anywhere
  (`apps/ios/Memry/Features/Notes/ReviewMarkStyle.swift:55` (`shownText`), `:33` (`resolved`));
- carries a create's `content` and a template's body verbatim (§12.2 carve-out A);
- duplicates a note by copying its document, never by serialising it. The core snapshots each
  top-level block into the copy and sends `content: ''`
  (`crates/memry-core/src/domain/notes/duplicate.rs:58-59`, `:66`);
- changes a body only through block operations that author the change in one transaction
  (§12.5.1, `crates/memry-core/src/crdt/body_edit/mod.rs:6-9`);
- reads text out of a body through `extract_text` (§12.1.3);
- MUST preserve the Y.Doc roots of §12.5 exactly across an apply-then-encode cycle. That, not a
  markdown grammar, is its whole obligation here.

**Disposition of Q12.2: answered** (this section).

### 12.1.3 What `extract_text` does, rule by rule

**Normative.** §12.11 makes this function the basis of the cross-shell digest,
and §12.1 described it in one sentence — "keeps headings and list markers,
drops everything else" — which is true and reproduces nothing. Every rule below
was previously recoverable only from `text-extract.json` and the reference
port. The vectors still pin the bytes; this section is what lets a port be
written before it reads them.

It walks the `prosemirror` `XmlFragment` (§12.3). **It is not markdown**, does
not parse markdown, and does not emit it: the markers below are a preview
convention that happens to look like markdown.

| Node class    | Nodes                                                                                                 | Contribution                              |
| ------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Containers    | `blockContainer`, `blockGroup`, `table`, `tableRow`                                                   | no line of their own; children are walked |
| Line blocks   | `heading`, `paragraph`, `quote`, `callout`, `codeBlock`, `toggleListItem`, `tableCell`, `tableHeader` | one line each                             |
| List items    | `bulletListItem`, `checkListItem`, `taskBlock` → `- `; `numberedListItem` → `1. `                     | one line each, marker prefixed            |
| Skipped       | `divider`                                                                                             | dropped entirely                          |
| Anything else | —                                                                                                     | **walked, not dropped**                   |

Because a block is identified by node name and never by depth, y-prosemirror's
`blockContainer`/`blockGroup` nesting does not change the output, and nesting
depth contributes no indentation.

Rules that are easy to get wrong, each of which a vector case pins:

- **A heading's level is clamped to 1..=6.** A level above six emits six `#`,
  not seven. An absent or unparseable level is treated as level 1.
- **Every `numberedListItem` emits `1. `.** Numbering is deliberately not
  reconstructed: a preview does not need the count, and reconstructing it would
  make a line's output depend on its siblings.
- **A table cell is a line.** Rows and the table itself are containers, so an
  n-cell table is n lines, not one row per line.
- **A callout's type and a toggle's open state are dropped**; both contribute
  only their text, as an ordinary line.
- **An empty line block is dropped, but an empty list item is not.** The line is
  trimmed at its end and dropped if nothing remains, and a list item's marker is
  already non-empty — so an empty paragraph vanishes and an empty bullet
  survives as a bare `- `.
- **Trailing-whitespace trimming follows JavaScript's `trimEnd`**, which also
  trims `U+FEFF`. Rust's `trim_end` does not, so a port must add it explicitly
  or a note beginning with a byte-order mark digests differently on two shells.

#### 12.1.3.1 Known defect: the tag strip eats literal angle brackets

**Not normative — a defect, recorded so it is not rediscovered as a surprise.**

The reference extractor renders an `XmlText` together with its formatting marks
as XML tags, then removes them with `/<[^>]*>/g`. That expression cannot tell a
formatting tag from text the user typed, so a note containing `a <b> c`
extracts as `a  c`. The loss reaches the FTS index, the note preview and the
SC-010 digest, and it is silent in all three.

A conforming port **reproduces this**, because parity is what the digest
measures and a port that fixed it would report a false mismatch against every
other shell. Fixing it is a coordinated change to every port and its vectors at
once, not a local correction.

### 12.1.4 The Rust converter and its proof

**Normative.** The converter in `crates/memry-core/src/markdown/` MUST answer what the
TypeScript converter of §12.1.1 answers for the same input, byte for byte for markdown and
canonically for trees, and MUST fail closed, with `None`, where the TypeScript throws or answers
`null`, so the caller keeps the vault file (`crates/memry-core/src/markdown/convert/api.rs:46`,
`crates/memry-core/tests/markdown_fail_closed.rs:1`). It never edits the live document it
reads: serialization works on a detached copy
(`crates/memry-core/src/markdown/convert/canonical.rs:46`).

A write is atomic. `seed_body` and `replace_body` run the whole conversion on a copy of the
document first and touch the live one only when that succeeded, so a call either succeeds or
leaves the document, and so the vault file, exactly as it was
(`crates/memry-core/src/markdown/convert/api.rs`, `crates/memry-core/tests/markdown_atomic.rs:1`).
No input aborts the process. One budget of 100 steps covers quotes, list items and HTML elements, and a quote or an element costs one step while a list level costs two (the list and its item), so the real limits are about 97 nested quotes, about 98 nested elements and about 48 nested list levels; links and emphasis inside each other get 200 steps. A table span above 100000, a grid
above 4 million cells, and a body in the large-file class also fail closed. The same holds beyond markdown: YAML frontmatter nested more than 100 levels deep, or an alias that would put a value deeper than that under another node, is a parse error; a value deeper than 256 levels is not dumped (an error, never a truncation); and an existing Yjs body tree deeper than 100 elements is refused by `replace_body` (`Failed`, the document untouched) and has no snapshot, markdown, blocks or repair
(`crates/memry-core/src/markdown/limits.rs:1`, `crates/memry-core/tests/markdown_depth.rs:1`, `crates/memry-core/tests/markdown_depth_untrusted.rs:1`).

A read can succeed and still lose content. `doc_to_markdown` and `serialize_note_body` return
`unrepresentable` (node names the schema cannot build) and `dropped_elements` (elements
y-prosemirror removes, such as a childless table row) next to the markdown. When either is
non-empty the markdown omits that content, so a caller that writes the vault file MUST refuse the
write, or keep the file, instead of saving it
(`crates/memry-core/tests/markdown_fail_closed.rs:1`).

The read also loses content inside the elements it keeps: a text run under a mark the schema does
not know, and an attribute with a value on an element, a mark or an `XmlText` that the schema does
not declare. `read_fragment` counts these in `lost` (`crates/memry-core/src/markdown/yxml.rs:79`),
and the external feed replaces a body only when `removed` and `lost` are both zero
(`crates/memry-core/src/markdown/convert/canonical.rs:83`,
`crates/memry-core/src/domain/external_feed.rs:257`). A mark attribute that a shipped release wrote
and no build ever read back is not a loss: `RETIRED_MARK_ATTRS`
(`crates/memry-core/src/markdown/yxml.rs:52`) lists them. Today the list is `link.target`, `link.rel`,
`link.class` and `link.title`. BlockNote 0.47.1 (desktop releases v2026.4.28 to v2026-09-19)
declared these through `@tiptap/extension-link` 3.19. Every link those releases wrote carries
`target` and `rel`, and no file ever held them, because the release turned a link mark into
`{ type: "link", href, content }` before it wrote markdown. The list is derived from each release's
real `pmSchema`, which the Electron desktop's markdown oracle (`blocknote-history.mts`) dumps when it
runs in a worktree at the release tag, and is checked against it in both directions
(`crates/memry-core/tests/markdown_yxml_vectors.rs:198`). A mark that this schema does not have at
all, such as the 0.47.1 AI suggestion marks, is content and stays lost.

The proof is the `markdown-convert` class in `packages/contracts/test-vectors/markdown-convert/`,
generated by running the TypeScript in place (the Electron desktop's markdown oracle) and
reproduced by `crates/memry-core/tests/markdown_*_vectors.rs`:

| File                                                                              | Pins                                                                                                                                                                                                                   | Owner section         |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `frontmatter.json`, `markdown-class.json`                                         | the split, parse, serialize, YAML dump and load, the large-file class                                                                                                                                                  | §12.4                 |
| `pm-schema.json`, `yxml.json`                                                     | the ProseMirror schema, content matching, and y-prosemirror's read and write of the fragment                                                                                                                           | §12.5.0               |
| `blocknote-0.47.1.json`                                                           | what releases on BlockNote 0.47.1 wrote: their `pmSchema` and one document per note-blocks case, written by the release itself; read as the `bn-0.47.1-*` cases of `yxml.json`, `blocks.json` and `serialize-doc.json` | §12.5.0               |
| `md-to-html.json`, `html-to-blocks.json`, `parse.json`, `memry-parse.json`        | BlockNote's markdown parse, and the whole markdown-to-seed path with the repairs of §12.1.1                                                                                                                            | §12.1.1, §12.6, §12.7 |
| `grammar-corpus.json`, `seed-corpus.json`                                         | a positive and a negative note per grammar rule (`corpus/*.md`), and 250 notes of a synthetic vault                                                                                                                    | §12.6 to §12.8        |
| `serialize.json`, `serialize-doc.json`, `roundtrip.json`                          | the block serializer, and the document read back as markdown with the restore outcome and the unrepresentable nodes                                                                                                    | §12.1.1, §12.10       |
| `seed-doc.json`, `blocks.json`, `replace-body.json`                               | the document a seed writes with its side roots, the block view, and the whole-body replace                                                                                                                             | §12.5, §12.8          |
| `layer-text.json`, `layer-markers.json`, `layer-blocks.json`, `layer-critic.json` | the function-level marker, block and CriticMarkup layers                                                                                                                                                               | §12.6 to §12.8        |

Update bytes, client ids and block ids are never compared (§12.5.0): two documents are equal
when their canonical fragments and side roots are. Beyond the vectors, three oracle-free checks
run on every change (`crates/memry-core/tests/markdown_proptest.rs:1`), and two oracle-backed runs
(`crates/memry-core/tests/markdown_differential.rs:1`, `crates/memry-core/tests/markdown_corpus.rs:1`)
run in the nightly job (`.github/workflows/markdown-fuzz.yml`), with cargo-fuzz targets for `convert_roundtrip`, `replace_body` and `frontmatter_split`.

URL reflection follows whatwg-url 15.1 (jsdom 27.4), which differs from the `url` crate on `^` in
a path, `file:` hosts, drive letters, empty segments and UNC paths, opaque paths with a space before `?` or `#`,
dot segments next to a drive letter, and non-special authorities. A seeded random differential against
jsdom (`crates/memry-core/tests/markdown_url_differential.rs`, 230000 URLs, 0 mismatches) backs the
claim that the Rust answers what jsdom answers for `img.src`; a class it does not cover is not claimed. The Rust pins
`url = "=2.5.8"` and `crates/memry-core/src/markdown/bn/dom_parser/rules/url.rs` adjusts it; the
classes are `url-reflect/*` in `html-to-blocks.json`. Text that the tree builder foster-parents out of
a table lands after the table, at the end of its parent, as jsdom's adapter does
(`foster-table-*` cases).

A block's `parse` keeps a `textColor` or `backgroundColor` it read from the element only when
the value is `default` or a key of BlockNote's `COLORS_DEFAULT` (`gray`, `brown`, `red`,
`orange`, `yellow`, `green`, `blue`, `purple`, `pink`); any other value (`rgb(0, 0, 0)`, a hex,
`inherit`) is dropped and the prop keeps its default (`packages/editor-schema/src/schema.ts:177`,
`crates/memry-core/src/markdown/bn/dom_parser/rules/blocks.rs:31`, #4330). A `data-text-color` or
`data-background-color` attribute still reaches the prop through its attribute rule, unfiltered
(`crates/memry-core/src/markdown/bn/dom_parser/rules/attrs.rs:72`, `prop_attribute`).
The classes are `block-style-color-*` (`block-style-color-every-name` pins all ten names) and `block-data-color-unnamed` in `html-to-blocks.json`.

## 12.2 FR-041 holds structurally, with three carve-outs

**The structural argument.** A non-desktop client never writes a vault file;
desktop is the only writer; and desktop writes from the Y.Doc
(`crates/memry-core/src/domain/write_back.rs:93-127`, `:182-200`, `crates/memry-desktop-kernel/src/vault/writeback/output.rs:159`).
`restoreMarkdownSource` returns the source untouched when `ours === base`
(`packages/shared/src/markdown-source.ts:75`),
`serializeParsedMarkdownNote` re-emits the raw frontmatter block and the body
verbatim when unedited (`crates/memry-core/src/markdown/frontmatter/note.rs:285-292`), and
`writebackExisting` skips the write entirely when the bytes match
(`crates/memry-desktop-kernel/src/vault/writeback/pass.rs:294-318`).

**Three carve-outs a client MUST know:**

- **Carve-out A — a non-desktop client's markdown does reach disk on create.** The Electron
  desktop pushes `content` only on `create`. The core puts the caller's `content` into the
  create payload unchanged (`crates/memry-core/src/domain/notes/mod.rs:265-268`), and a note
  made from a template carries the template's `content` the same way, after `{{title}}`
  substitution (`crates/memry-core/src/domain/templates.rs:145`). Later edits merge into the
  stored payload (`crates/memry-core/src/storage/repositories/sync_items.rs:290-291`), and a push
  sends the stored payload (`:370-385`), so the core re-sends the create-time `content` on
  updates. **A sender MAY re-send create-time `content` on updates. A receiver MUST ignore
  `content` for a note it already holds, and MAY use it as a best-effort initial body for a note
  it does not hold. The CRDT doc is authoritative.** The Electron desktop writes a new remote
  note's file from `content`. **The core never writes a file from `content`**: it builds a new
  file from the record's frontmatter (`crates/memry-desktop-kernel/src/vault/writeback/unfiled.rs:179-192`)
  and the document's body, and writes nothing until the body is pulled
  (`crates/memry-core/src/domain/write_back.rs:174-176`, `crates/memry-desktop-kernel/src/vault/writeback/output.rs:82`). **So "a client that cannot serialise markdown cannot write a vault file" is
  false as stated for the Electron desktop: the invariant is scoped to _existing_ notes, and the
  create-time `content` path is the exception.** A duplicate is not part of it. The core sends
  `content: ''` and copies the document
  (`crates/memry-core/src/domain/notes/duplicate.rs:59-61`, `:66`).
- **Carve-out B — a tag or property edit regenerates frontmatter**
  (`crates/memry-desktop-kernel/src/vault/writeback/place.rs:332-335`,
  `:353-374`). See §12.4.
- **Carve-out C — a non-empty `criticMarkupMarks` disables source restoration**
  (`crates/memry-core/src/markdown/convert/restore.rs:146-147`), so a note carrying
  suggestions is **never** byte-identical after any write-back, on any client.

**Core obligation.** The `content` a client puts in a create record becomes vault bytes
verbatim on the Electron desktop. Prefer sending `content: ''` on create unless seeding from a template, and
prefer copying the document on duplicate, as the core does
(`crates/memry-core/src/domain/notes/duplicate.rs:59-61`).

**Create-time `content` is not canonical.** When a client pushes a Y.Doc alongside the create,
the Y.Doc is authoritative. Do not rely on create-time `content` matching it.

## 12.3 The body fragment and document ids

**Normative.** The body is an `XmlFragment` named **`prosemirror`**, declared once in
TypeScript as `CRDT_FRAGMENT_NAME` (`packages/contracts/src/ipc-crdt.ts:85`, pinned by
`packages/contracts/src/ipc-crdt.test.ts:39`) and once in the core as `BODY_FRAGMENT`
(`crates/memry-core/src/crdt/text_extract.rs:38`). Its layout is what y-prosemirror gives a
BlockNote document.

**Document ids are bare.** Desktop keys every Y.Doc by the bare note id, with no
namespace prefix (`crates/memry-core/src/domain/reads.rs:591-593`).
Journal documents are keyed by the journal record's id (chapter 07 §7.1).

**The two-namespace local update log**, `<docId>` for server sequence numbers and
`local.<docId>` for local ones (`crates/memry-core/src/crdt/update_log.rs:1-14`, `:41`), **is
the core's storage convention, not a protocol fact.** A conforming client MAY choose any local
storage layout.

## 12.4 Frontmatter — Q12.1

### 12.4.1 The split is byte-exact by construction

**Normative** (`packages/shared/src/frontmatter-split.ts:27-51`, ported in `crates/memry-core/src/markdown/frontmatter/split.rs:20-54`):

- `splitFrontmatterBlock` slices the block by hand using the same `---`
  delimiters gray-matter uses, so that **`block + body === raw` holds byte-exact**
  (`:41-46`).
- **A BOM is included in the block** (`:25-29`, `:44`).
- Delimiters are compared after stripping a trailing `\r` (`:34`, `:41`), so CRLF
  files parse.
- **An unclosed block is not frontmatter** and the whole file is body (`:21-24`,
  `:53`).

`parseMarkdownNote` records `eol` — `\r\n` if the file contains one anywhere,
else `\n` — and `hadTrailingNewline`, and **never trims the body**
(`crates/memry-core/src/markdown/frontmatter/note.rs:191-208`).

### 12.4.2 The preservation rule

**Normative** (`crates/memry-core/src/markdown/frontmatter/note.rs:277-319`):

- unless the frontmatter was edited, **the original raw block is re-emitted
  verbatim** (`:285-289`), which is what preserves comments, key order, quoting, CR
  bytes and the BOM;
- if the body is unchanged **it too is emitted verbatim** (`:290-292`);
- an edited body has its EOLs converted to the file's dominant EOL and the file's
  final-newline presence re-applied (`:293-296`). **Per-line EOL preservation is
  out of scope by design** (`:238-250`);
- when the written file has a frontmatter block, **the blank lines the file had
  between the block and the body are kept byte for byte**, and the edited body's
  own leading blank lines are dropped (`:297-302`). A file with none gets none, so
  the separator never changes on a save;
- **a block that ends the file, with no line end after its closing fence, gets
  the file's line end before a body that is not empty** (`:305-319`): `---\nmood:
  ok\n---` with the body `added` is written `---\nmood: ok\n---\nadded`. A fence
  line that ends in a lone `\r` gets only the `\n`. An empty body adds nothing,
  so such a file with no body stays as it is. The `block-at-eof-*` serialize
  cases of `markdown-convert/frontmatter.json` pin it. A writer that edits a
  block in place joins it to the body through the same function, as a journal
  save does (`crates/memry-desktop-kernel/src/vault/writeback/output.rs:148-159`).

Builds before this rule wrote the body against the fence (`---\nmood: ok\n---added`,
#3800). Such a file has no closing fence, so by §12.4.1 it is all body and its
frontmatter reads as text. No build repairs it. The bytes from before that write
survive only as a version: desktop's write-back keeps one (best effort on
Electron), and a CLI note update keeps none.

New files are written **LF only with a single trailing newline**, and user
content never flows through `matter.stringify`
(`crates/memry-core/src/markdown/frontmatter/note.rs:354-370`).

### 12.4.3 The decision: the only guarantee is the verbatim path

**Decision, 2026-09-13 — option B. This is the normative rule.**

**A frontmatter block that the CRDT tag array, remote tags and remote properties
all left alone is re-emitted byte for byte
(`crates/memry-core/src/markdown/frontmatter/note.rs:285-289`). When any of those alters it, the
block is regenerated and clients MUST NOT depend on key order, quoting style,
comment survival, or scalar spelling. A non-desktop client MUST NOT emit YAML at
all.**

The regenerated order is a composition of JavaScript semantics and js-yaml
defaults, **not a policy**: `stringifyFrontmatterBlock` drops `undefined`, emits
`''` for zero keys, and hands the object to `matter.stringify`
(`crates/memry-core/src/markdown/frontmatter/note.rs:324-352`); gray-matter 4.0.3 does
`Object.assign({}, file.data, data)` and calls `yaml.safeDump`; js-yaml 3.15.1
defaults are `sortKeys: false`, `lineWidth: 80`, `noCompatMode: false`.

Per path:

| Path              | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CRDT write-back   | `{ ...existing }`, and `merged.tags = yjsTags` only when there is no file yet (`crates/memry-desktop-kernel/src/vault/writeback/output.rs:127-143`, `crates/memry-desktop-kernel/src/vault/writeback/unfiled.rs:179`) — existing keys hold position and an existing file keeps its own `tags:`. Journal `{ ...existing, date }` (`crates/memry-desktop-kernel/src/vault/writeback/output.rs:134-136`) still takes a non-empty array   |
| remote tags       | assignment or `delete` in place (`crates/memry-desktop-kernel/src/vault/writeback/place.rs:332-335`, `:378-385`)                                                                                                                                                                                                                                                                                                                      |
| remote properties | the core patches the block in place: a changed or new property is set, so an existing key keeps its position and a new one is appended, and a property the record no longer has is removed (`crates/memry-desktop-kernel/src/vault/writeback/place.rs:325`, `:353-374`). The Electron desktop deletes every property key and re-adds them in the record's order, so editing one property moves every property to the end of its block |
| new file          | `tags`, then the properties in the record's order, then `aliases` (`crates/memry-desktop-kernel/src/notes/frontmatter.rs:68-83`, `crates/memry-desktop-kernel/src/vault/writeback/unfiled.rs:179-183`, `:202-207`), written by `writeMarkdownNote` (`crates/memry-core/src/markdown/frontmatter/note.rs:355-370`). The Electron desktop's remote create writes tags, aliases, properties                                              |

**Key order is a property of the local file only.** It is in no synced payload
and no hash: a note record carries `tags`, `properties` and `aliases` as values
(`packages/contracts/src/sync-payloads.ts:344-351`), never file bytes. So the
two desktops may order the same keys differently, and no client depends on key
order, or writes or pushes because of it.

**Value re-spelling is part of the same loss.** `parseNote` uses js-yaml
`safeLoad`, so `date: 2026-07-05` becomes a `Date`
(acknowledged at `crates/memry-core/src/markdown/frontmatter/value.rs:29-30`) and the
dumper re-emits it as `toISOString()`, i.e.
`2026-07-05T00:00:00.000Z`. **Any frontmatter edit rewrites every bare date.**
Comments, quoting style and blank lines survive only on the verbatim path
(`crates/memry-core/src/markdown/frontmatter/note.rs:321-323`).

**The Rust core reproduces this path for desktop.** With the cargo feature
`markdown`, `memry-core` emits and reads frontmatter as the TypeScript above
does, byte for byte for the split and serialize cases the vectors pin, but not
in key order (above) (`crates/memry-core/src/markdown/frontmatter/`: the split,
`parse_markdown_note`, `serialize_parsed_markdown_note`, and a js-yaml 3.15.1
loader and dumper). The proof is `packages/contracts/test-vectors/markdown-convert/frontmatter.json`,
generated by running the cited code in place, which the Rust tests reproduce for
every case. The MUST NOT above still binds every other client: the iOS build
compiles the core without the feature.

**Rationale for B.** A real ordering policy would change bytes for every existing
user on their next tag edit, which the mandatory-backward-compatibility rule
forbids without a migration story; a non-desktop client never emits YAML, so an
ordering spec would bind exactly one implementation and conform nothing; and
Obsidian, the emitter's stated model, is also insertion-order.

**Open, out of chapter scope: whether desktop should stop coercing bare dates at
all.** It is a silent value rewrite on every frontmatter edit. That is a desktop
issue, not a protocol question.

**Disposition of Q12.1: answered (decision: option B, verbatim path only).**

## 12.5 The Y.Doc roots — Q12.5

### 12.5.0 The XML layout inside `prosemirror`

**This chapter described the markdown spelling of blocks (§12.6, §12.7) and
never the XML layout inside the `prosemirror` fragment.** A client that only
reads a body does not need it. A client that **writes** into one does, and
getting it wrong destroys content silently, so it is normative here.

```
prosemirror (XmlFragment)
└── blockGroup (XmlElement)          ← exactly one, always
    └── blockContainer (XmlElement)  ← one per block, id attribute
        └── <block type> (XmlElement)
            └── XmlText
```

**Normative: the fragment's single top-level child is a `blockGroup`.**
BlockNote's own writer builds the fragment with `topNode:
schema.nodes.blockGroup.create()`, and the `doc` node's content expression is
`blockGroup`.

**A `blockContainer` placed as a direct child of `prosemirror`, beside an
existing `blockGroup`, is silently DELETED — not rejected.** y-prosemirror's
repair heuristic answers a node its schema cannot construct by removing the
element (`createNodeFromYElement`), and a `doc` holding two top-level children
is not constructible. The damage is invisible at every layer a naive client can
see: the update applies, the document encodes, `extract_text` may even return
the text — and the next desktop to open the note renders it without the block.
This is the single most dangerous thing a writing client can get wrong, which is
why it is stated rather than left to be inferred from a fixture.

**A writer MUST therefore locate its parent rather than assume one**: append
inside the existing `blockGroup`; create the `blockGroup` first if the fragment
is empty; and **refuse** a top-level layout it does not recognise rather than
guess. Refusing is correct because the alternatives are a deletion the user
never sees and a document a peer cannot construct.

**`block-edit.json` is the class that enforces this**, by recording a base
document, one operation and the document the operation must leave behind, both
authored through BlockNote. A writer is held to producing what BlockNote would
have produced, which is the only statement of the rule that a test can check;
a writer held to its own idea of the shape cannot catch a node its peer will
delete. Its expectations are compared through the canonical rendering below
rather than through update bytes.

**A body with more than one top-level child is a fork, and write-back writes
it to a vault file only when no file stands for the note.** Two writers that
each make the first content of an empty body merge into a fragment with two
roots. The reader shows the first root (`crates/memry-core/src/markdown/convert/canonical.rs:106-108`),
and the editor deletes the rest. Desktop's write-back:

- **MUST NOT write over an existing file** while the body holds more than one
  live root (`crates/memry-core/src/domain/write_back.rs:105-108`), nor write a body with no text
  over a file with text when the body's root is not the one it held when the
  file's row was stamped (`:120-124`). The file stays as it is.
- **MAY write a note's first file from the first root** when no file stands
  for the note (`crates/memry-core/src/domain/write_back.rs:129-160`,
  `crates/memry-desktop-kernel/src/vault/writeback/output.rs:63-77`), and only when the read loses
  nothing in any root (`crates/memry-core/src/markdown/convert/canonical.rs:88-93`). It writes that file
  by exclusive create, so a file that appeared since the walk is never written
  over: the write is refused and the note keeps no row
  (`crates/memry-desktop-kernel/src/vault/writeback/unfiled.rs:87-97`,
  `crates/memry-desktop-kernel/src/vault/note_file.rs:340-356`). The document keeps
  every root, so every later write-back to that file refuses as above.

**Desktop's editor deletes exact-copy roots when it loads a body** (the port
of Electron's #5375 repair). When every live top-level child is a `blockGroup`
and each after the first is the same tree as the first, `id` attributes aside,
the others are deleted in one update
(`crates/memry-core/src/api/editor/exact_copies.rs:30-56`, `:59-75`). The load
stores that update and queues it like any local update, before the block-id
repair, under the same write lock (`crates/memry-core/src/api/editor.rs:513-523`,
`:543-547`). The reader and the editor already show only the first root, so no
user sees a change, and two devices that delete the same items converge.

The deletion needs the whole body. A body this device is owed is left as it is
(`crates/memry-core/src/api/editor.rs:517`): its log does not wholly hold
the server body (`crates/memry-core/src/sync/body_debt.rs:16-19`), a body pull
stores that body page by page
(`crates/memry-core/src/sync/body_pull.rs:28-32`), the seeds are its oldest
rows, and two roots that are equal in the rows held so far may differ once the
rest lands. Deleting one would lose the edits made in it, on every device. A
body with an update it cannot apply yet, a fragment nested too deep
(`crates/memry-core/src/api/editor/exact_copies.rs:37-42`), or a database opened
read-only is left as it is too.

A root that differs from the first is never deleted here. The comparison reads
tags, attributes, text with its marks and every child, and it fails closed on
what it cannot read: an element or a body holding a child that is not an XML
node (`crates/memry-core/src/api/editor/exact_copies.rs:68`, `:94-105`), and a
shared type held as an attribute, `id` included (`:112-123`), never compare
equal. Electron also requires both roots to have null origins; `yrs` does not
expose an item's origins, so this port does not check them.

**Desktop's editor merges a fork ahead of a window's edit.** y-prosemirror
deletes every root after the first on the window's first write after it mounts
the note, and their text with them, on every device that applies that write.
Before an edit of a body whose live top-level children are two or more block
groups applies, the editor copies the blocks of each later root to the end of
the first, after a blank paragraph, and deletes the later roots, in one update
(`crates/memry-core/src/api/editor/fork.rs:97-115`, `:164-216`). A later root
that is an exact copy of the first is only deleted (`:180-183`). That update is
stored and queued ahead of the edit, in one transaction
(`crates/memry-core/src/api/editor/edit.rs:31-76`), and the listeners hear it
before the edit (`crates/memry-core/src/api/editor.rs:371-382`). The window's
delete of a later root then deletes what the merge already deleted.

Two devices that merge one fork MUST write the same items. The merge writes
under a client id hashed from what decides its items: a tag, the encoded probe
insert at the end of the first root (its clock and origins), the roots' item
ids, and each copied tree in canonical form
(`crates/memry-core/src/api/editor/fork.rs:218-241`,
`crates/memry-core/src/api/editor/fork/tree.rs:291-322`). The block ids a copy
mints derive from the same inputs (`tree.rs:190-258`). Each element's
attributes are written in name order, and each mark as a format call of one key
(`crates/memry-core/src/api/editor/fork/author.rs:45-67`): a call with several
keys writes them in a map's order, which differs between devices. Equal inputs
give equal items under one id, which Yjs integrates once; different inputs give
another client, and the text is copied twice, never lost. A build that changes
what a merge writes for the same inputs MUST change the tag
(`crates/memry-core/src/api/editor/fork.rs:51-56`), which a test pins by the
merge's bytes.

An edit that deletes the first root is dropped: the merge is stored, and the
window that sent the edit takes no edit until it opens the note again
(`crates/memry-core/src/api/editor.rs:359-361`, `:393-395`). The merge is not
made, and the edit applies as it would without it, when the body nests deeper
than the converter's limit (`crates/memry-core/src/api/editor/fork.rs:169-172`),
when a later root holds what a copy cannot carry (a child that is not an XML
node, a nested fragment, a shared type held as an attribute, a text node with
attributes, an embed, a value nesting more than 32 levels, more than 512 marks
in one text; `crates/memry-core/src/api/editor/fork/tree.rs:52-168`), or when
the merge's client already writes in the document (`fork.rs:190-198`). Each is
logged.

While the body is forked and owed its server body, or holds an update it
cannot apply yet, the window's edit is refused as `BodyNotPulled`
(`crates/memry-core/src/api/editor/fork.rs:82-93`,
`crates/memry-core/src/api/editor.rs:348-356`): the log may hold a later root's
first rows only, or an edit of a later root parked behind a row this device
lacks, and a merge would copy that root without the rows still to come, which
would land in a deleted root. The first edit after those rows land merges the
whole root. A row that never lands (one the server skipped for good) refuses
the window's first edit after each mount, as an owed body does until its pull
lands.

An edit made in a later root that a device did not hold when it merged is lost
when it arrives: Yjs deletes an item it integrates under a deleted parent. The
merge narrows this to edits concurrent with it; closing it would need an editor
that shows every root.

A range in an operation (`setMark`, `insertInline`) counts UTF-8 bytes of the
block's text, the offset kind of the core's documents
(`crates/memry-core/src/crdt/registry.rs:90`). The offset kind is local to an
implementation: an update encodes item clocks in UTF-16 code units whatever
the kind, so a bytes document and a Yjs document exchange updates unchanged.
A bound that falls inside a character is refused and the operation changes
nothing (`crates/memry-core/src/crdt/body_edit/inline.rs:72`, `:313`). An
`insertInline` keeps the text, marks and embeds after its range
(`:104-121`). A block that is copied and rebuilt (`duplicate`, `moveBlock`,
`indent`, `outdent`, `turnInto` to a type that holds marks, `restoreBlock`, an
append to another note, a column list unwrapped) MUST keep every embed its
text runs' diff reports, at its position and with its marks (`:143-154`,
`crates/memry-core/src/crdt/body_edit/structure.rs:518-546`). That diff
reports value and shared-type embeds and skips a subdocument embed (yrs 0.27.4
`src/types/text.rs:662-676`), which a copy therefore does not carry; neither
y-prosemirror nor the core writes one. An embed that holds a shared type
cannot be copied, so the operation is refused and changes nothing
(`inline.rs:149`, `crates/memry-core/src/crdt/body_edit/columns.rs:212`), and
a block holding one cannot be snapshotted, so neither `restoreBlock` nor an
append to another note ever receives it
(`crates/memry-core/src/crdt/body_edit/snapshot.rs:375`).
A `turnInto` to a type that holds plain text drops embeds along with marks
(`crates/memry-core/src/crdt/body_edit/text.rs:391`, `:420`).

**Two writer defects that class found on its first run, recorded so they are
not rediscovered as surprises.** The reference core's append path put a
`blockContainer` beside the existing `blockGroup` as a second top-level child
— exactly the deletion this section warns about. And its prop write stored
every value as a **string**, so `checked` became `"true"` where BlockNote
writes the boolean `true`; since a non-empty string is truthy, an unticked box
written as `"false"` reads as ticked by anything testing the prop for truth. A
conforming writer MUST write a prop in its **declared type**, not as text.

**A block's declared props are written explicitly, not omitted.** The paragraph
BlockNote's own writer produces carries `backgroundColor`, `textAlignment` and
`textColor` at their declared defaults; the sentence below about omitting
defaults describes the hand-built fixtures, not the reference writer. A client
that omits them produces a document that renders identically and is **not**
canonically identical, so it cannot be held to byte parity with desktop.

**Each `blockContainer` carries an `id` attribute, a v4 UUID.** BlockNote's
writer stamps one on every block; its reader tolerates a missing id by
generating one, and desktop separately repairs containers lacking one on note
open — that repair exists because empty-string ids produced an editor error. A
writer SHOULD write a v4-shaped id; a reader MUST NOT fail on a block without
one.

**A block's `props` MAY be omitted when they equal their declared defaults, and
a reader MUST accept either spelling.** `textColor`, `backgroundColor` and
`textAlignment` are declared with defaults, so a node carrying no attributes
reads identically to one carrying them, and omitting them is what keeps the
hand-built fixtures small.

**This is a reader's tolerance, not a writer's licence — see the paragraph
above.** BlockNote's own writer emits the defaults explicitly, so a writer that
omits them produces a document that renders identically and is not canonically
identical to desktop's. The two statements are easy to read as one rule and are
not: a reader accepts both spellings, a writer produces exactly one of them.

**The committed fixtures are deliberately smaller than this, and two of them
disagree with it.** `text-extract.json`'s `a plain paragraph document` is
`prosemirror > blockContainer > paragraph`, and `crdt-update.json`'s real-update
case is `prosemirror > paragraph` with no container at all. Both are hand-built
and correct for what they pin — `extract_text`'s walk, and that the transport
does not inspect the bytes — and neither is the layout above. **This section,
not a fixture, is the authority on what a writer produces.**

**`note-blocks.json` is the fixture that does carry this layout**, because its
corpus is authored through BlockNote's own `blocksToYXmlFragment` rather than
by hand: every case is a real `blockGroup > blockContainer > <block>` tree, and
the top-level `blockGroup` above is visible in each one. It pins the **read**
direction — document bytes in, a block list out — across the TypeScript, Rust
and Swift ports, and its coverage is asserted against `registry-manifest.json`
so a type in the §12.9 table with no case is a failing test.

**Two facts about this layout that a reader must not get wrong, each now
pinned by that class.** First, **the top-level `blockGroup` is structure, not
nesting**: a walk that counts it as a level reports every top-level block one
deeper than it is, and a shell that indents by depth draws the whole note
indented. Second, a client comparing two documents **must not compare update
bytes** to decide they are the same. An update encodes `clientID` and
per-client clocks, and struct ordering, origin ids and run-length packing are
free choices; two different updates that converge are both correct. Documents
are compared through a canonical rendering of the fragment — node names,
nesting, attributes sorted, text — which is what `note-blocks.json`'s
`expectedCanonical` field carries and what the write-direction class compares.
An attribute whose value is null or undefined is omitted from that rendering,
because y-prosemirror writes an `undefined` attribute (`numberedListItem`
carries `start: undefined`) while skipping a `null` one, and a port that
rendered one and dropped the other would report a false mismatch.

**Normative, and stronger than the question assumes: a conforming client MUST
preserve every root present in the update stream, including roots this
specification does not name.** FR-033 says unrecognised fields are preserved and
never stripped; a Y.Doc root is such a field.

**A note document has seven roots, not eight.** `probe` is **not** one: it is set
on a throwaway `Y.Doc` under `PERSISTENCE_PROBE_KEY`
and cleared.

| Root                       | Type                                                                   | Writer                                                                                                                                                                                                                                                                                                 | Reader                                                                                                                                                                                      | Consequence of dropping it                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prosemirror`              | XmlFragment                                                            | desktop's editors via y-prosemirror; desktop's seed (`crates/memry-core/src/markdown/convert/api.rs:116`) and external-edit replace (`crates/memry-core/src/domain/external_feed.rs:392`); the core's block operations (`crates/memry-core/src/crdt/body_edit/mod.rs:356`) and markdown seed (§12.1.0) | everything                                                                                                                                                                                  | **the body is lost**                                                                                                                                              |
| `meta`                     | Map (`title`, `date`)                                                  | Electron builds' seed and title edits                                                                                                                                                                                                                                                                  | Electron builds' write-back                                                                                                                                                                 | a remotely created note materialises as `Untitled` with the wrong `createdAt`                                                                                     |
| `tags`                     | Array\<string\>                                                        | Electron builds' seed and tag edits                                                                                                                                                                                                                                                                    | Electron builds' write-back, for a note file it creates                                                                                                                                     | a new file has no `tags:` until the record push brings them; an existing file's `tags:` is owned by the file and the note record, never by this array             |
| `markdownSource`           | Map (`record: {source, htmlComments?, losslessBlocks?, literalHtml?}`) | `packages/shared/src/markdown-source.ts:194-210` via `crates/memry-core/src/markdown/convert/api.rs:116`, `crates/memry-core/src/markdown/convert/apply.rs:226`; the core: `crates/memry-core/src/markdown/convert/roots.rs:93` via `crates/memry-core/src/markdown/convert/apply.rs:93`               | `crates/memry-core/src/markdown/convert/restore.rs:143`, `:167`; the core: `crates/memry-core/src/markdown/convert/roots.rs:87` via `crates/memry-core/src/markdown/convert/restore.rs:143` | foreign-vault bytes are re-spelled to house style on the next write-back: a `git diff` across the user's file, violating FR-041's "change only the edited region" |
| `linkReferenceDefinitions` | Array                                                                  | `packages/shared/src/link-references.ts:220` via `crates/memry-core/src/markdown/convert/apply.rs:69`                                                                                                                                                                                                  | `packages/shared/src/link-references.ts:229`, `crates/memry-core/src/markdown/convert/canonical.rs:174-175`                                                                                 | reference-link definitions are deleted and `[docs][d]` is inlined                                                                                                 |
| `linkReferenceUsages`      | Array                                                                  | same (`packages/shared/src/link-references.ts:221`)                                                                                                                                                                                                                                                    | same (`:233`)                                                                                                                                                                               | same                                                                                                                                                              |
| `criticMarkupMarks`        | Array                                                                  | `packages/shared/src/critic-markup/yjs.ts:80` via `crates/memry-core/src/markdown/convert/apply.rs:67`; renderer comment actions `apps/desktop-tauri/src/renderer/src/components/note/content-area/ContentArea.tsx:871-880`; write-back `crates/memry-core/src/markdown/convert/note_body.rs:104-136`  | `crates/memry-core/src/markdown/convert/note_body.rs:104`; carve-out C (§12.2)                                                                                                              | **every suggestion and comment is deleted from the file on the next write-back, and source restoration flips back on, so the body is additionally re-spelled**    |

Root name constants:
`CRITIC_MARKUP_MARKS_ARRAY = 'criticMarkupMarks'`
(`packages/shared/src/critic-markup/yjs.ts:10`),
`LINK_REFERENCE_DEFINITIONS_ARRAY` and `LINK_REFERENCE_USAGES_ARRAY`
(`packages/shared/src/link-references.ts:201-202`),
`MARKDOWN_SOURCE_MAP = 'markdownSource'`
(`packages/shared/src/markdown-source.ts:157`).

`criticMarkupMarks` is the root that proves the rule: dropping it violates FR-033
and destroys user data.

#### 12.5.0.1 A whole-fragment replace is not a merge-safe operation

**Normative, and it is a warning rather than a permission.** Deleting a
fragment's entire contents and reinserting them —
`fragment.delete(0, fragment.length)` followed by a fresh seed, in one
transaction — **loses any concurrent edit another device made to the old
contents.** The deleted items become tombstones, and a peer's update that
targets them merges as an insert into deleted content: it applies without error,
converges, and does not appear.

Nothing else in this chapter says so, because everything else here is an
incremental edit, for which Yjs's merge is exactly what it claims to be. The
replace is the one shape where "the document converged" and "no edit was lost"
come apart, and the two are easy to conflate — **both devices agree, and one
device's work is gone.**

A client MUST NOT use a whole-fragment replace as its merge path for remote
input. Where a client uses one to re-seed a document from an external source of
truth — a file on disk, say — it MUST treat that as an authoritative overwrite
of the body, not as an edit, and a concurrent edit from another device is
expected to be lost. **Recorded here so a port does not discover it by losing a
user's paragraph.**

Observed on desktop: an out-of-app edit to a vault markdown file is fed through
`feed_external_edit`, which performs exactly this replace
(`crates/memry-core/src/domain/external_feed.rs:21-23`, `:191-210`). The
Electron desktop's `replaceNoteBodyInCrdt` does the same, and its comment calls the
operation "lossy re Yjs history", which is true and understates it: the loss is
of concurrent _content_, not only of history. An edit typed into the editor
takes the incremental path and is not affected.

### 12.5.1 The mechanism, not just the rule

**Normative.** Yjs materialises a root that arrives in an update but was never
requested by name as a bare `AbstractType` placeholder, upgrading it only when
`getMap`/`getArray` is later called. **The only safe way to preserve unknown
roots is never to rebuild state through typed accessors: snapshot with a
full-state encode (`Y.encodeStateAsUpdate`, or `encode_state_as_update_v1` in a
Rust binding) and never assemble a document by copying named roots.**

The core and desktop already do this
(`crates/memry-core/src/crdt/registry.rs:225-226`, `crates/memry-core/src/crdt/snapshots.rs:10`;
`crates/memry-core/src/crdt/registry.rs:131-143`,
`crates/memry-core/src/crdt/compact.rs:76`).

**A non-desktop client** reads `prosemirror` for `extract_text` and its block operations,
and **MUST NOT delete or normalise other roots as a side effect**. It **MUST NOT** write
`criticMarkupMarks`, `linkReference*` or `markdownSource` — byte-offset marks and
source records are desktop-derived and a client that touches them corrupts them.
It **MAY** write `meta` and `tags` with the Electron desktop's semantics:
set-if-absent on create, whole-array replace on a tag edit. The Rust core names
both roots (`crates/memry-core/src/crdt/registry.rs:52-53`) and writes neither.

The critic-markup reader **drops any element failing shape validation** — `id`,
`kind`, `visibleText`, finite `start <= end`
(`packages/shared/src/critic-markup/yjs.ts:252-259`) — so a client that rewrites
elements MUST keep that shape exactly.

**Normative: each element of `criticMarkupMarks` is one mark, and its id names
it.** An element is one plain object, so Yjs merges the array and never the keys
inside an element. Two devices that change the same mark offline therefore leave
two elements with one id, which Yjs orders the same on every replica.

- **Read: one mark per id, the first valid element wins**
  (`packages/shared/src/critic-markup/yjs.ts:57-65`,
  `crates/memry-core/src/markdown/convert/roots.rs:192-199`,
  `crates/memry-core/src/crdt/comments.rs:91-116`).
- **Write: element by element** (`packages/shared/src/critic-markup/yjs.ts:80-131`,
  `crates/memry-core/src/markdown/convert/roots.rs:232-310`). A writer deletes
  every element after the first valid one of an id, and the ids it no longer
  holds. It keeps, unchanged and in place, every element that fails
  validation: a newer build may have written it, as a new `kind` or a shape
  this build does not read. It does not move existing elements, and it inserts
  a new id after the furthest existing valid element among the marks that
  precede the new id in the writer's list.
- **A writer replaces an element only for an edit.** It compares the stored
  mark, normalized as the reader normalizes it, with the mark it writes, without
  `start` and `end` (`packages/shared/src/critic-markup/yjs.ts:208-214`,
  `crates/memry-core/src/markdown/convert/roots.rs:329-340`). Key order is not
  a difference either. Offsets alone are never written: the window moves them
  with its typing (#4425), and a copy written only to move a mark would hide
  another device's edit of that mark under first-copy-wins. A replaced element
  keeps every top-level key the writer does not know
  (`packages/shared/src/critic-markup/yjs.ts:33-46`,
  `crates/memry-core/src/markdown/convert/roots.rs:175-188`, `:343-356`).
  Two devices that change different marks therefore merge without duplicates,
  and a later write deletes the duplicates of an earlier concurrent edit.
- **Writing moved offsets is optional, and offsets are a hint.** A reader
  re-places each mark by the file diff, then by the doc's range, then by a text
  match (§12.1.1), so a doc offset that a write-back did not move does no harm.
  The core never writes moved offsets back into the doc
  (`crates/memry-core/src/markdown/convert/roots.rs:327-340`). The Electron
  desktop does, after a local edit: its write-back and its comment actions
  call `updateCriticMarkupMarksInYDoc`
  (`packages/shared/src/critic-markup/yjs.ts:139-193`), which replaces a mark
  whose offsets alone changed, in place and keeping the keys it does not know,
  deletes later copies of an id, appends new ids, and leaves elements it cannot
  read. It is the one writer that writes offsets alone, and it touches no
  element whose mark does not change.
- **The items of `mentions`, `attachments` and `formatRanges` take no new
  keys.** Readers normalize them to a closed key set, and writers compare and
  write the normalized items, so a key added inside an item is lost on the first
  edit of its mark.
- **A writer never deletes and re-inserts an element it does not change.** A
  re-inserted stale copy would precede another device's concurrent copy of that
  id, so first-copy-wins would hide that device's edit, and a re-inserted mark
  would undo its delete. Deletes and replaces of adjacent elements are one
  operation each, and the new ids after one element are one insert.
- **Known performance limit.** Each Yjs and yrs array operation walks the array
  from its start, so a write that changes `k` separate runs of an array of `n`
  elements costs O(k·n). Only many scattered changes in one write reach this
  worst case, and the marks come from the user's own devices. Data safety takes
  priority over this cost.
- **A new comment field is also written into `metadata`.** Electron builds
  before `v2026-11-26` rewrite the whole array and write only the keys they
  know, so any other top-level key is lost after they write. Every shipped build copies `metadata`
  unchanged, and the CriticMarkup serializer keeps a `metadata` part it does not
  know (`packages/shared/src/critic-markup/parser.ts:474-491`). A comment field
  added after `formatRanges` MUST therefore also be written as a `key=value` part
  of `metadata`, with parts separated by `;` and the value URI-encoded, as
  `mentions=` and `format=` are. The key MUST NOT be one of `id`, `type`,
  `createdAt`, `mentions`, `attachments` or `format`. The field MAY also be a
  top-level key, and a reader that finds the top-level key missing MUST read the
  field from `metadata`. This protects comments only: an addition, deletion or
  substitution writes no metadata to the file
  (`packages/shared/src/critic-markup/parser.ts:409-419`), so a new field on
  those kinds is lost on an Electron write and on a reseed from the file.
- **No new `kind` yet.** Every reader drops an element whose `kind` it does
  not know. Writers that follow §12.5.1 keep that element, but Electron builds
  before `v2026-11-26` rewrite the whole array and delete it, so a new `kind`
  waits until the client version floor (chapter 11) excludes those builds.

The `critic.yjsWrite` cases of
`packages/contracts/test-vectors/markdown-convert/layer-critic.json` pin this
behavior: elements the writer cannot read, unknown keys (nested ones
included), key order, offset-only changes,
duplicate ids, inserts and deletes, many scattered changes, and writers that
merge concurrently, including a large write concurrent with another device's
edit, large write or delete. `crates/memry-core/tests/markdown_layer_critic_vectors.rs`
reproduces them.

Electron builds before `v2026-11-26` do not follow these write rules. They
rewrite the whole array, which drops the elements and top-level keys they do
not know and duplicates marks that are edited concurrently. From `v2026-11-26`
the Electron desktop writes through the per-id writer above
(`packages/shared/src/critic-markup/yjs.ts:80-131`), as the Tauri desktop
does. Readers that follow §12.5.1 show one copy of each id, and the next write
by a build that follows §12.5.1 deletes the duplicates.

**Offsets.** `start` and `end` index the body's text as `parseCriticMarkup` returns
it (`packages/shared/src/critic-markup/parser.ts:163`), and `visibleText` is that
text's `[start, end)`. A comment made across formatting holds its markers
(`start **bold`): the desktop maps the editor selection to its source range
and stores that slice of the text
(`apps/desktop-tauri/src/renderer/src/components/note/review/use-critic-markup-review.ts:290-293`,
`:307`, `selectedSourceRange` `:525`). A comment made by an older build (the
Electron desktop before `v2026-11-26`, the Tauri desktop before #6587) can hold
the words the editor showed instead (`start bold`), which the file cannot
place; desktop still draws it
(`apps/desktop-tauri/src/renderer/src/components/note/content-area/critic-markup-decorations.ts:28-36`).

### 12.5.2 The `meta` key set

**Normative: two keys are defined, `title` and `date`, which the Electron
desktop's seed and title edits write. Every other key is reserved and MUST be
preserved.** Nothing forbids one, and §12.5's
rule applies to map keys as it does to roots.

**Undefined, do not rely on this: the two-writer case where a document's `tags`
root and the note record payload's `tags` disagree.** Write-back trusts the
document and the note
handler trusts the record, with **no
tiebreak**. A client MUST NOT construct a case that depends on which wins.

### 12.5.3 Defect — `compactYDoc` drops unknown roots (#2181)

`compactYDoc` iterates `doc.share` and copies only `Y.XmlFragment`, `Y.Map`,
`Y.Array` and `Y.Text`; anything else is logged and **skipped**. `initDocStructure`
types only `prosemirror`, `meta`, `tags` and `criticMarkupMarks`, so `markdownSource`
and the two `linkReference*` roots are typed only once a seed or a
`yDocToMarkdown` touches them.

Compaction fires via `setImmediate` when the encoded document passes 1 MiB with
no editor open and its output replaces both the pushed snapshot and local
persistence, while write-back is debounced 500 ms
(`crates/memry-desktop-kernel/src/vault/writeback/schedule.rs:19`).

**A document opened editor-less from persistence and compacted before its first
write-back drops those three roots for every device, and any future root is
dropped unconditionally.** There is no test for `compactYDoc`. Tracked as
**#2181**. **This chapter states the rule of §12.5; `compactYDoc` violates it.**

Since #2181, `compactYDoc` refuses (answers null) when any root is not a typed
`XmlFragment`, `Map`, `Array` or `Text`, so it no longer drops
a root. It still copies: the output is new items under the fresh document's
client id. Electron stores that output beside the updates it replaces and
merges them (y-leveldb's
`flushDocument` merges every stored update), so the reloaded document holds every
block twice (a body of 2 paragraphs reloads with 4), and a peer's edit made
against the old items lands where nothing shows it (§12.5.0.1). **A port MUST
NOT compact by copying roots;** §12.5.4 is the rule the Rust core follows.

**Disposition of Q12.5: answered (seven roots, not eight; every root MUST
survive, including unnamed ones).**

### 12.5.4 Local compaction

**Normative for a client that keeps the two-namespace log of chapter 07 §7.4
(the Rust core, `crates/memry-core/src/crdt/compact.rs`).** A local compaction
folds a document's local namespace (its local snapshot and local updates) into
one local snapshot, and changes nothing else:

1. **The snapshot is the full-state encode of the log's replay** (§12.5.1),
   applied in chapter 07's load order: server snapshot, server updates, local
   snapshot, local updates. It holds the same items the log held, every root
   included whatever its type, so no root is refused and no edit made against
   the old state is lost.
2. **The read, the encode and the fold are one transaction**, and the fold point
   is the highest local sequence read inside it
   (`crates/memry-core/src/crdt/update_log.rs` `fold_local_in`). A row committed
   before the transaction is in the snapshot; one committed after it is above
   the fold point and stays.
3. **It refuses, writing nothing,** when there is no local update, when the
   replay holds an update still waiting on one the log lacks (the encode would
   carry it; the refusal is conservative), or when the snapshot is not smaller
   than the local rows it replaces.
4. **The snapshot carries the newest stamp it replaces** (`compacted_at` = the
   largest `created_at` of the folded rows and of the earlier local snapshot),
   so a reader comparing stamps (write-back's behind check, the search
   watermark, the delete-keep rule of chapter 05 §5.8) sees the body as it was.
5. **The server namespace and the outbox are not touched.** A queued update
   keeps its own bytes and is sent as queued; a server row is pruned only by a
   pushed snapshot (chapter 07 §7.13).

Desktop on Tauri compacts, on a 60 s timer, each document the editor has loaded
whose local log holds 512 KiB or more: the local rows it found at load plus every
local, outside or app update since, never bytes merged from the server
(`crates/memry-core/src/api/editor/compaction.rs`). An open window does not stop
it. Electron's rule differs: 512 KiB of updates only triggers a size check, which
compacts when the encoded document passes 1 MiB with no window open and otherwise
flushes the store. The
`crdt-compact.json` vector class pins rules 1 and 3; its snapshots compare as
the document they encode, because yjs and `yrs` write a delete set's clients in
different orders.

## 12.6 Block grammar

**Normative** (`packages/editor-schema/src/blocks/markdown.ts`), the forms that
are not plain CommonMark:

| Block             | On-disk form                                                                                                                                                                                                                                                                                                           | Anchor                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| callout           | `> [!<type>]` (optionally `-` closed or `+` open right after the `]`, the `fold` prop; no suffix is `none`) alone on its line, `<type>` one of `CALLOUT_TYPE_VALUES` or a user-defined type (§12.6.2) in lowercase, then the own line and child blocks, one `> ` per line and a bare `>` per blank line between blocks | `:42`, `:64`, `:84`                     |
| structured quote  | one `> ` per line, a bare `>` for each blank line between the quote's own blocks                                                                                                                                                                                                                                       | `:113-116`                              |
| youtube embed     | `![alt](videoUrl)` with a YouTube URL; Memry writes alt `embed`, any other alt is kept                                                                                                                                                                                                                                 | `:341`, `:350`                          |
| bookmark          | `![bookmark](url)`                                                                                                                                                                                                                                                                                                     | `:315`, `:357`                          |
| whiteboard        | `![whiteboard](memry://canvas/<id>)`, the canvas by id; a block with no canvas writes no line                                                                                                                                                                                                                          | `:370`, `:372`, `:381`                  |
| file              | `<!-- file:{…} -->`, an HTML comment with JSON props                                                                                                                                                                                                                                                                   | `:425`, `:434`, `:484`                  |
| math              | `$$` alone on its line, the LaTeX source, then `$$`; the body's blank lines are dropped                                                                                                                                                                                                                                | `:512`, `:524`                          |
| toggle            | `<details data-memry-toggle>` / `<summary>…</summary>` / blank / body / blank / `</details>`; the expanded variant adds ` open`                                                                                                                                                                                        | `:612`, `:619-620`, `:660`              |
| plain checkbox    | `- [ ] text {check}`: a `checkListItem` whose `plain` prop is `true`; the marker ends the line, after one space                                                                                                                                                                                                        | `packages/shared/src/plain-checkbox.ts` |
| canceled checkbox | `- [ ] text {canceled}`: a `checkListItem` whose `canceled` prop is `true`; may combine with `{check}` in either order (`{check} {canceled}`) at the end of the line                                                                                                                                                   | `packages/shared/src/plain-checkbox.ts` |

**Claiming rules matter as much as the forms:**

- a youtube embed is claimed from any WHOLE line `![alt](url)` whose URL is a
  YouTube video, except alt `bookmark` and `whiteboard` (`packages/editor-schema/src/blocks/markdown.ts:322-325`, `:346`). The alt
  is kept in the block's `alt` prop (default `embed`) and written back
  unchanged, so another app's `![](url)` keeps its bytes. Builds before this
  rule claimed only alt `embed` and read any other alt as an `image`;
- the callout fold suffix is exactly `-` or `+`; builds before it drop the unknown `fold` prop
  and write the marker back without it;
- the callout marker regex is strict — a type that is neither in
  `CALLOUT_TYPE_VALUES` nor defined by the user (`> [!danger]`), an uppercase
  marker (`> [!NOTE]`) and `> [!info] A title` are deliberately **not** claimed
  (`packages/editor-schema/src/blocks/markdown.ts:43-50`, `callout-types.ts:65`). Older builds
  claimed only `info`, `warning`, `error` and `success`, and read the
  other nine types as quotes. The CRDT `type` prop is a free string, so those
  builds keep a newer type through sync and render it as `info`;
- the bare damaged marker (`[!info]` without its `> `) is healed only for the
  original four types (`:40-47`);
- a run abutting more quote lines is refused whole (`:125`);
- **a run is claimed only by proof**: the body must re-serialise byte for byte,
  or its canonical form must settle (read back as the same whole run and
  serialise to itself again). Every non-bare callout body settles this way, and
  every quote run that parses to more than one paragraph or to a block other
  than a paragraph (`packages/editor-schema/src/blocks/markdown.ts:156-174`,
  `:253-273`, `:297-308`; `packages/editor-schema/src/blocks/quote.ts:83-151`,
  `:183-204`, `:283-296`). A bare damaged marker settles nothing. A leading
  paragraph is the callout's own line and every later block its child; a quote
  whose first block is not a paragraph has no own line and every block a child
  (`quote.ts:246-259`);
- structured quotes need no blank `>` line, `> >` level or list to be read: a run
  of one paragraph is the only one that stays a flat quote. A legacy read
  (§12.10) refuses a `>text` line, and a lossless one reads it as a quote line
  (`quote.ts:77-135`, `:246-259`);
- **a quote's last paragraph takes its lazy lines.** In a lossless read, the
  lines after a quote's last `>` line that are not blank and open no block
  continue its last paragraph, as CommonMark and BlockNote's flat quote read
  them. `> q\nsee ![x](u)` is a quote holding `q\nsee` and the image, where the
  flat quote dropped the image, and `> q\n>\n> r\nlazy` ends its second
  paragraph with `lazy`. A line after a heading, a table or a fence in the quote
  is no lazy line, and a callout's body ends at its last `>` line
  (`packages/editor-schema/src/blocks/quote.ts:83`, `:129`);
- a math run is claimed only when it OWNS its paragraph at both ends and
  `serializeMathBlock` reproduces it byte for byte
  (`packages/editor-schema/src/blocks/markdown.ts:554-575`), so a one-line
  `$$x$$`, an indented fence outside a list item, a fence with trailing spaces
  and an unterminated one all stay the author's markdown. A lossless read ends
  the paragraph where BlockNote's parser does, before a line with a setext
  underline below it too, so `$$\ny\n$$\nH\n---` is a math block and the
  heading `H` (`packages/editor-schema/src/blocks/markdown.ts:580`,
  `packages/editor-schema/src/blocks/block-starts.ts:71`);
- **a callout, quote or math run indented in a list item is that block under the
  item.** In a lossless read, a top-level item's run after a blank line, indented
  to the item's content column (the marker and the 1 to 4 spaces after it) and
  opening with `>` or a `$$` line, is lifted with every later line of the item
  into the nesting-marker form the writer gives an item's blocks (§12.8). So
  `- a\n\n  > [!tip]\n  > b` is an item holding a callout, where BlockNote reads
  a quote of the text `[!tip]`, and `1. a\n\n   $$\n   x\n   $$` an item
  holding a math block. A deeper item's run, a run with no blank line above and
  a line in a code fence stay as BlockNote reads them
  (`packages/editor-schema/src/blocks/item-children.ts:27`,
  `packages/editor-schema/src/note-markdown.ts:284`);
- **a nesting marker's level holds until the next marker.** The text after a
  block claimed under `<!-- memry:block-nesting-level=1 -->` stays at that level,
  so an item holding a math block and then a paragraph reads back that way.
  Builds before this read the paragraph at the top level
  (`packages/shared/src/block-nesting.ts:81-96`);
- **the file marker's JSON key order is fixed** as `url, name, size, mimeType`,
  then `width` and `height` only when greater than zero, `align` only when set
  and not `left`, and `display` only when it is `link`, so legacy markers stay
  byte-identical (`packages/editor-schema/src/blocks/markdown.ts:460-480`). `display` (`embed` | `link`, default `embed`)
  chooses whether a PDF shows as the inline viewer or as its file name. A
  marker without it, or with any other value, is `embed`, and a build that
  predates the prop ignores it and shows the viewer;
- the comment-terminator escape replaces only the `>` in `-->` and `--!>` with
  `>`, so a filename containing `--` keeps its bytes (`packages/editor-schema/src/blocks/markdown.ts:450`);
- a whiteboard is claimed only as a WHOLE, unindented line whose target is
  `memry://canvas/` followed by an id in `[A-Za-z0-9_-]+` (`packages/editor-schema/src/blocks/markdown.ts:371`), and never
  inside a code fence: `![whiteboard](https://…)` is somebody's image and stays
  an `image` block. The marker names the canvas by id, not title, so renaming a
  canvas rewrites no note. A whiteboard whose `canvasId` is empty is written as
  NOTHING, because `![whiteboard](memry://canvas/)` fails the claim and would
  re-open as an image; the block is dropped rather than changing type.

### 12.6.2 User-defined callout types

**Normative.** A user can define callout types (name, colour, icon) in the
synced settings map `editor.calloutTypes`, one entry per name (chapter 6 §6.9:
`editor.calloutTypes.<name>`; a deleted type is `null`). A name
matches `[a-z][a-z0-9_-]{0,31}` and MUST NOT equal a built-in type
(`packages/editor-schema/src/blocks/callout-types.ts:46-47`, `:79`). A valid
definition has `color` (`#rrggbb`) and `icon` (a non-empty id) and an optional
`label`; a reader drops any entry that fails these rather than failing the
settings payload.

- **On disk nothing changes.** A custom callout is `> [!<name>]` with the same
  fold suffix and body rules as a built-in one. No definition is written into
  the note.
- **A name is claimed only while a definition exists.** The parser reads the
  current definitions (`callout-types.ts:56-67`). A marker whose name has no
  definition (another app, a build before this feature, a type deleted on
  another device) is not claimed: it stays a quote block and writes back its
  bytes unchanged, exactly as `> [!danger]` does.
- **Existing documents keep their shape.** The `type` prop of a callout block
  is a free string in the CRDT (§12.9), so no node or attribute is added. A
  client that has no definition for a `type` it meets in a document renders
  `info` and writes the marker back unchanged.
- **The Rust core needs no definitions.** Its seed claims a callout of a
  built-in type only; a marker naming any other lowercase type keeps its run
  as literal text (`crates/memry-core/src/crdt/markdown_seed/claims.rs:94-100`).

### 12.6.1 The view block is a code fence

**Normative.** A view block (a live list of notes embedded in a note, #2488) is
**not a block type**. It is a `codeBlock` whose `language` is `memry-view`, and
on disk it is the fence that code block already writes:

````
```memry-view
{
  "source": { "kind": "tag", "tag": "inbox-thought" },
  "layout": "list"
}
```
````

The fence body is the block's definition as JSON
(`packages/shared/src/view-block.ts`). Writers emit two-space JSON with
`source` first. The keys are:

| Key       | Value                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------- |
| `source`  | required: `{ "kind": "vault" }`, `{ "kind": "folder", "path": "" }` or `{ "kind": "tag", "tag": "" }` |
| `view`    | a saved view on the source, by name                                                                   |
| `layout`  | `list`, `table` or `grid`                                                                             |
| `filters` | a folder-view `FilterExpression`, ANDed onto the saved view's filters                                 |
| `order`   | `[{ "property", "direction": "asc" \| "desc" }]`                                                      |
| `limit`   | a positive integer                                                                                    |

The consequences are the reason for the shape:

- **No schema change.** The registry in §12.9 is unchanged, so no client can
  meet a node name it would delete (§12.1). Main and every older build
  hold the block as a code block and write the same bytes back; Obsidian and
  GitHub show it as code. The desktop renderer draws it (`createMemrySchema`'s
  `codeBlockViews`, presentation only), and so does the iOS app, which keeps the
  fence out of its text editor so it is never rewritten there
  (`apps/ios/Memry/Features/Notes/NoteBlockView.swift:345-351`).
- **Round-trip is the code block's.** The body is literal text
  (`LITERAL_TEXT_BLOCK_TYPES`), and the conformance corpus pins it
  (`packages/editor-schema/src/conformance.ts`, `viewBlockCases`).
- **Readers are tolerant.** A reader MUST keep keys it does not know and MUST
  write them back when it rewrites the definition; a known key holding a value
  it does not understand is ignored for display, not dropped. A body that is not
  JSON, or has no usable `source`, is shown as an error with the source visible,
  never removed.
- **Template variables resolve as text.** A journal template substitutes
  `{{date:YYYY-MM-DD}}` and the other tokens across the whole body, fence
  included, so a filter written against them is fixed when the entry is created.

### 12.6.3 The portal block is a code fence

**Normative.** A portal (a live window onto part of another note, or the blocks a
search finds) is **not a block type** either. It is a `codeBlock` whose `language`
is `memry-portal`, with its definition (format v1) as JSON
(`packages/shared/src/portal-block.ts:227-236`):

````
```memry-portal
{
  "v": 1,
  "note": "<noteId>",
  "blocks": ["k3x9a2", "p8m2qa"],
  "open": { "k3x9a2": { "show": ["n4c8x1"] } }
}
```
````

| Key      | Value                                                                                                                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v`      | `1`. A reader MUST accept an absent `v` as 1; a writer always emits it                                                                                                                             |
| `note`   | the source note's id, not its path, so the portal survives a rename or move                                                                                                                        |
| `blocks` | the **root** anchors (below), without the caret, in portal order, all in the source note. Entries that are not anchors, and repeats, are dropped on read. Absent or empty: the whole note          |
| `hide`   | whole-note portals only (no `blocks`): the anchors of blocks the portal leaves out, with everything under them. Entries that are not anchors, and repeats, are dropped on read. Omitted when empty |
| `open`   | which blocks show their children: a map from a block's anchor to `{ "hide": [anchors] }` or `{ "show": [anchors] }`. An entry that is neither is dropped on read                                   |
| `search` | instead of `note`: `{ "text"?, "tag"?, "limit"? }`, at least one of `text` and `tag`; `limit` defaults to 50, at most 200. Carries no `blocks` or `open`                                           |

Writers emit two-space JSON with the keys in the order `v`, `note`, `blocks`,
`open`, then any key they do not manage; `open` is omitted when empty and `blocks`
when the portal shows the whole note. A whole-note portal writes `v`, `note`, `hide`
instead, `hide` omitted when empty (`packages/shared/src/portal-block.ts:201-236`). The search form is
`{ "v": 1, "search": { ... } }` (`packages/shared/src/portal-block.ts:201-220`).

**Open modes.** A block that is absent from `open` is **collapsed**: its children
are not shown. `{"hide": [..]}` shows every child except the listed ones, so an
empty list shows all of them. `{"show": [..]}` shows only the listed children. A
block inserted through a picker is a root and collapsed, so it appears in `blocks`
and not in `open` (`packages/shared/src/portal-block.ts:142-152`).

**Anchors.** A block is addressable when its text ends with a space, a caret and
an anchor, ` ^k3x9a2`. The anchor matches `[a-z0-9][a-z0-9-]{3,31}`, and the
caret MUST follow whitespace or start the text, so `x^abcd` is not an anchor
(`packages/shared/src/portal-block.ts:88-90`, `:116-119`). An anchor is ordinary text: it round-trips as any
paragraph does (§12.6, `portalCases` in `packages/editor-schema/src/conformance.ts`),
and `^id` text that already exists in a vault keeps the meaning it had. A writer
stamps an anchor only on a block that must be referenced: one that becomes a root,
one listed in a `hide` or `show` list, or one created through a portal in show-mode.

**No schema change.** As for the view block (§12.6.1), the §12.9 registry is
unchanged, there is no write-version floor, and no client can meet a node name
it would delete. An older build shows the fence as code and writes the same
bytes back.

**Readers are tolerant.** A reader MUST keep keys it does not know and write
them back when it rewrites the definition (`packages/shared/src/portal-block.ts:227-236`). A body that is not JSON
or has no usable target is shown as invalid with its bytes left alone
(`packages/shared/src/portal-block.ts:184-199`).

**Visibility.** Given a note or blocks target and the source note's block list in
document order (the `extract_blocks` shape, §12.11), a block's _parent_ is the
nearest earlier block with a smaller depth (`packages/shared/src/portal-resolve.ts:82-90`). A block is **visible**
if and only if it is a root, or its parent is visible, its parent's anchor is a
key of `open`, and either that entry is `hide` and the block's anchor is not
listed, or it is `show` and the block's anchor is listed. A block with no anchor
can therefore be visible only as a root or under a `hide` entry
(`packages/shared/src/portal-resolve.ts:91-106`). A note target (no `blocks`) shows every block except those its `hide` list
removes: a block whose anchor is in `hide` (the first block in document order to own
that anchor) and all its descendants, the blocks after it up to the next block at its
depth or shallower. A `hide` entry that names no block changes nothing. A note target
has no `open` and no folding (`packages/shared/src/portal-resolve.ts`, `resolveNote`).

**Resolution.** A client computes the result as follows (`packages/shared/src/portal-resolve.ts:53-123`):

1. A root's block is the **first** block in document order whose text, the
   concatenation of its inline runs, ends with ` ^anchor`. A later block carrying
   the same anchor owns nothing (`packages/shared/src/portal-resolve.ts:62-73`).
2. A root anchor that matches no block is ignored. If none matches the status is
   `missing-block` and no block is shown (`packages/shared/src/portal-resolve.ts:75-80`).
3. The shown blocks are the visible blocks, in the source's document order,
   whatever the order of `blocks`.
4. A search target resolves `invalid`: its blocks are computed by the caller
   (`packages/shared/src/portal-resolve.ts:57`).

**Hidden counts.** Alongside the shown blocks a resolver returns two lists
(`packages/shared/src/portal-resolve.ts:107-120`):

- `hidden.siblings`: the blocks that share a parent with some root and are not
  visible, in document order. For a note target with `hide`: the outermost hidden
  blocks in document order (a block hidden only through a hidden ancestor is not
  listed);
- `hidden.children`: for each visible block with an anchor, keyed by that anchor,
  its children that are not visible. Empty for a note target.

A client draws "N hidden" rows from these. A visible block without an anchor has
no key; a client stamps one before it can expand that block.

`missing-note`, `locked`, `not-synced`, `cycle` (the source is already on the
chain of notes being drawn) and `too-deep` (more than three portals nested,
`PORTAL_MAX_DEPTH`, `packages/shared/src/portal-block.ts:49`) are decided by the caller before it has a block
list. The Rust core (`crates/memry-core`, the `portal` module) implements the
resolution over `Notes.blocks`, and the iOS app draws the resulting slice
read-only with an action that opens the source note. Both are held to
`packages/contracts/test-vectors/portal-resolve.json`, whose cases pin collapsed
roots, several roots, show-mode, hide-mode, nested `open`, anchors split across
inline runs, duplicate anchors, unknown keys, a missing block, and a note target's
`hide` list (nested, unknown and duplicate anchors).

## 12.7 Inline grammar

**Normative:**

| Inline type      | On-disk form                                                                                                 | Anchor                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `wikiLink`       | `[[target]]`, or `[[target\|alias]]` when the alias differs                                                  | `packages/editor-schema/src/inline/wiki-link.ts:97-99`            |
| `hashTag`        | `#tag` as a bare span's text                                                                                 | `packages/editor-schema/src/inline/hash-tag.ts:39-43`             |
| `dateMention`    | `((date:<payload>))`, payload alphabet `[A-Za-z0-9,;_-]`                                                     | `packages/shared/src/date-mention.ts:32`, `:103`                  |
| `linkMention`    | `((mention:<encoded url>))`                                                                                  | `packages/editor-schema/src/inline/link-mention.ts:25`, `:50`     |
| `inlineImage`    | `![alt](src)`, width carried in the alt as `alt\|300` with a purely numeric tail                             | `packages/editor-schema/src/inline/inline-image.ts:85-92`         |
| `inlineCheckbox` | `<input type=checkbox>`-shaped DOM                                                                           | `packages/editor-schema/src/inline/inline-checkbox.ts:79`, `:112` |
| `htmlComment`    | the comment's own bytes, `<!--` to `-->` or `%%` to `%%`, in its `source` prop; a label-less link as written | `packages/editor-schema/src/inline/html-comment.ts`               |

`linkMention` encodes **seven characters beyond `encodeURIComponent`** —
`! ' ( ) * ~ _` — so the token alphabet closes to `[A-Za-z0-9.%-]`
(`packages/editor-schema/src/inline/link-mention.ts:42-51`), with a wider legacy
acceptance union at `:69`.

`wikiLink` style marks nest **outer to inner** as
`bold, italic, underline, strike, code`
(`packages/editor-schema/src/inline/wiki-link.ts:114-120`); `underline` is
chip-only and reaches disk through inline-colour span masking instead (§12.8).

`htmlComment` (AF-015) holds an HTML comment, `<!--` and `-->` included, byte
for byte. Since BBF-26 it also holds an Obsidian `%% … %%` comment, both `%%`
included, and it holds a link with no label, `[](u)` or `[ ](u "t")`, as written: a link is a mark
on text, and a document has no text to hold the address of one without a label
(`packages/editor-schema/src/inline/empty-links.ts:90`). A label-less link whose address
crosses a line is not this node: it is text, as written. The boundaries of both forms come from
`replaceMarkdownComments` (`packages/shared/src/markdown-code.ts`). A client built before BBF-26 reads a
`%%` comment as paragraph text and still writes a node it receives back as its
`source`. A comment on a line of its own is a paragraph holding only this node;
one inside a line of text, or glued to the line above or below, is a node in
that paragraph, so it is written back where it was. The serializer sees it as a
token of hex (`MEMRYCMT<word><hex>X`, `packages/shared/src/html-comments.ts`)
that `normalizeSerializedMarkdown` turns back into `source`, so nothing the
serializer escapes or re-breaks reaches the comment. `<word>` is drawn once per
process, so note text that only looks like a token stays text (BBF-30); the
token never leaves the process and never reaches a vault file or a peer. The
node holds no marks, so a comment inside emphasis (`**a <!-- b --> c**`) is
written as a text run holding its token and the marks it sat in: those a
neighbouring text run holds on a whitespace edge next to the comment (a hard
break's `\n` is not one), never `code` (BBF-52,
`packages/editor-schema/src/inline/html-comment.ts:99-111`, `:184`). Comments in fenced code and
code spans stay code, and Memry's own marker comments (§12.8, file markers,
nesting markers, writing tools markers) keep their own readers. A client built
before the type finds it unrepresentable and keeps the file (§12.1).

The core's markdown seed builds the `%%` form as a node, and keeps a `<!--` comment as literal text
(§12.1.0).

A `<!--` that opens an HTML block and never closes would hide the rest of the
note, so it is a node whose `source` is `<!--` alone, and the text after it
stays document content, written back as its own bytes (BBF-101,
`packages/shared/src/html-comments.ts:168-186`,
`packages/shared/src/markdown-code.ts:96-99`). Builds before BBF-101 parse such
a note to an empty body and keep the file through the source record. A `<!--`
that never closes inside a paragraph is text.

House style writes each run of neighbouring inline items that hold `bold`,
`italic` or `strike` as one pair of delimiters, with the whitespace on its
edges outside them (BBF-62). `**alpha *x y* omega**` comes back as written, not
as one emphasis per text run. The mark spanning the most items opens first, ties
in the order `bold, italic, strike`. A link counts as holding a mark when all
of its text does. Text runs inside a link that hold the same remaining marks
are joined, so `**[a *b*](u) c**` stays one link (BBF-71). `code` holds no
other mark, so ``**`a` x `c`**`` reads back as bold `x` only and is written
`` `a` **x** `c` ``
(`packages/editor-schema/src/inline/emphasis-runs.ts:123`, `:139`, `:271`).

Three stars in a row read as bold italic in BlockNote's parser, so a run
whose edge meets an inner run's stars came back as text holding stray stars.
House style spells such a run with underscores instead: an italic run that
opens or closes with a bold run (`_**Note:** this matters_`), and a bold run
that closes with an italic run (`__this *matters*__`). A run that is one inner
run end to end stays `***x***`. A bold run that opens with an italic run stays
`***x* y**`, which reads back as written. Stars are kept when the run holds a
bare `_`, when the opener would sit between two word characters, or when an
underscore stands next to it
(`packages/editor-schema/src/inline/emphasis-runs.ts:318`, `:363`, `:386`).

A break that closes a marked run at a paragraph's end is written `<br>` after
the run's delimiters: `**a**<br>`. Inside the delimiters the writer trimmed it,
and after them it was a blank line that split the paragraph. A paragraph of
one break is `<br>` alone, which reads back as one break; a lone break opening a
paragraph with more after it is still dropped, since `<br>` there reads back as
two. A space before a break that ends a run is moved out of the run with the
break at seed, as the writer moves it
(`packages/editor-schema/src/inline/markdown-escapes.ts:265`,
`packages/editor-schema/src/inline/emphasis-runs.ts:67`, `:485`).

A quote whose first line spells a callout marker the reader would claim
(`[!tip]`, `[!tip]-`), and a paragraph whose first line is the torn
`[!info]`, `[!warning]`, `[!error]` or `[!success]` with more lines below,
are written with the bracket escaped, `\[!tip]`, so they read back as the
quote and the paragraph. A type Memry does not have, such as `[!danger]`,
keeps its bytes for Obsidian
(`packages/editor-schema/src/inline/markdown-escapes.ts:396`,
`packages/editor-schema/src/blocks/markdown.ts:104`). A quote that holds
blocks writes its first block as a paragraph, so its first line gets the same
escape there (`packages/editor-schema/src/blocks/markdown.ts:114`).

The escapes look at the block as the writer spells it. A run's closing
delimiters and a link's `](href)` move before the break that ends their run,
so the line after them starts with the text: `**b**\n\# x` and `[l](u)\n\- z`
keep their escapes. A callout's own lines are lines too, so
`> [!note]\n> a\n> \# x` keeps its `\#`. A `!` is escaped when the next character past any
delimiters is `[`, since a run that continues into a link is written around it:
`**c \![x](y)**` (`packages/editor-schema/src/inline/markdown-escapes.ts:54`,
`:203`, `:218`).

An escaped star at a run's edge meets no delimiter, so `*a\**` keeps its stars.
A run whose stars would touch the stars of the run just before it (`*a***b**`)
is spelled with underscores too: `*a*__b__`, `**a**_b_`. In a block whose runs
are spelled with underscores, every `_` of its text is escaped, and a bare `_`
earlier in the paragraph, in a code span or an address, keeps the stars
(`packages/editor-schema/src/inline/emphasis-runs.ts:318`, `:343`, `:395`,
`:439`, `packages/editor-schema/src/inline/markdown-escapes.ts:405`).

A code span is fenced with the fewest backticks that no run inside it
matches. BlockNote's writer used one more than the longest run, and three at a
line start open a code block: `` `c``c` `` came back as one. A table cell is no
line start, and the writer escapes the pipes in a cell's code, which it cannot
see inside a fence it did not write, so a cell's code keeps the writer's fence.
A code run's breaks are taken out of it before the block is escaped. The writer
spells them outside the backticks, where they are breaks like any other: three
after `` `a` `` used to be written as blank lines that split the paragraph, and
now take `<br>`. A line of a split code run that has a space at both ends gets
a second (`packages/editor-schema/src/inline/emphasis-runs.ts:254`, `:289`,
`packages/editor-schema/src/inline/markdown-escapes.ts:384`, `:419`, `:429`).

`code` holds no link either, so a code span inside link text is the link's own
text, backticks included (BBF-105). ``[`a`](u)`` parses to link text
`` `a` ``, and the editor shows the backticks inside the link. Before BBF-105 the
span parsed to code with no link, and the next write-back deleted the address.
The parse rebuilds the span from its code: the shortest backtick fence no run
in it matches, with one space on each side when the code opens or closes with
a backtick or with a space on both ends
(`packages/editor-schema/src/inline/link-code-spans.ts:16`, `:25`,
`packages/editor-schema/src/parse-markdown.ts:454`;
`crates/memry-core/src/crdt/markdown_seed/runs.rs:148`, `:175`). House style
writes each code-span-shaped run of link text without escapes, so
``[`a*b`](u)`` comes back as written
(`packages/editor-schema/src/inline/emphasis-runs.ts:203`).

A link destination whose bytes hold whitespace is the link's `href` as
written, title and angle brackets included (BBF-109). `[a](u "t")` parses to
`href` `u "t"` and `[a](<u (y)>)` to `<u (y)>`, because the link mark has no
field for a title. The destination counts only when it has no leading or
trailing whitespace, no newline and no backtick, and the link mark accepts both
it and its address half; anything else keeps BlockNote's address half
(`packages/editor-schema/src/inline/link-destinations.ts:86`, `:129`,
`packages/editor-schema/src/parse-markdown.ts:421`;
`crates/memry-core/src/crdt/markdown_seed/links.rs:61`). House style writes an
`href` with whitespace back unescaped, so the bytes survive every save
(`packages/editor-schema/src/inline/emphasis-runs.ts:225`). A reader that opens
the link uses the address half (`linkDestination`,
`packages/editor-schema/src/inline/link-destinations.ts:59`). Builds before
BBF-109 kept only the address half.

### 12.7.1 `inlineImage` and `inlineCheckbox` outside a table — Q12.6

Both claim an element only when it is inside a `td` or `th`
(`packages/editor-schema/src/inline/inline-image.ts:110-112`,
`packages/editor-schema/src/inline/inline-checkbox.ts:137-139`).

**Normative — outside a table there is no inline form, and this is deliberate.**
An `![alt](src)` at block level is the `image` **block**, not an `inlineImage`,
and a checkbox at block level is the `checkListItem` **block**, not an
`inlineCheckbox`. The inline variants exist **because** a table cell cannot hold
a block. A client MUST NOT emit either inline type outside a table cell, and MUST
NOT claim an image or checkbox inside a table cell as a block.

**Disposition of Q12.6: answered** (this section).

### 12.7.2 Which note a wiki-link names

A `wikiLink` target's note half (the text before the first `#`) names a note
by path, by title or by one of the note's aliases, the frontmatter `aliases:`
list. Both implementations decide it with one rule
(`packages/shared/src/note-names.ts:109`,
`crates/memry-core/src/domain/wiki_target.rs:264-282`), pinned by the
`wiki-target-resolution` vectors. The first tier with a hit wins:

1. a half holding `/` is a vault-root path (one leading `/` dropped) and
   matches a note's path, with or without `.md`, case folded
   (`wiki_target.rs:322`);
2. a title spelled exactly as written;
3. a title with the same name key;
4. an alias with the same name key.

A title always beats an alias. Within one tier a note beats a journal day
(`note-names.ts:86`, `wiki_target.rs:192`), then the lowest note id wins.

The name key (`note-names.ts:23`, `crates/memry-core/src/domain/notes/names.rs:19`)
is: NFC, every run of Unicode `White_Space` collapsed to one space, the ends
trimmed, then the tag fold of §13.7.8 (locale-free, `İ` to `i`, final sigma to
`σ`, `ß` kept). Whitespace only is no name. Before this rule, titles matched
case-insensitively in ASCII only and same-title ties had no defined winner;
both changed.

An alias list as stored and synced (`note-names.ts:34`, `names.rs:38`) keeps
each spelling trimmed, drops empties, entries over 200 UTF-16 units and any
alias equal to the title by key, dedupes by key with the first spelling kept,
and holds at most 32.

### 12.7.3 Unlinked mentions

An unlinked mention is body text that spells a note's title or one of its
aliases without linking to it. Both implementations match with one rule
(`packages/shared/src/unlinked-mentions.ts:36`,
`crates/memry-core/src/domain/unlinked_mentions.rs:62`), pinned by the
`unlinked-mentions` vectors:

1. each name is trimmed, and a name under 3 characters is skipped;
2. each character folds on its own with the tag fold of §13.7.8, so matching
   is case-insensitive;
3. a match is whole-word: the characters on both sides are not letters,
   digits or `_`;
4. at one position the longest name wins, and the scan resumes after it.

Desktop scans markdown, frontmatter split off, and first blanks code,
comments, wiki links, markdown links and URLs to spaces of the same UTF-16
length (`packages/shared/src/unlinked-mentions.ts:91`,
`crates/memry-core/src/markdown/shared/mention_mask.rs:149`); offsets are
UTF-16 units into that markdown. A linked run is a wiki link or embed
(`!?[[…]]` holding no `[`, `]` or line break), a markdown link or image
whose label holds none of those and whose target holds no parenthesis or white
space, or a URL: an ASCII letter (or `ſ` or the Kelvin sign `K`, which fold
to `s` and `k` under case folding), then such letters, digits, `+`, `.` or
`-`, then `://`, not preceded by a letter, digit, `+`, `.` or `-`, running
to white space, `<`, `>` or a parenthesis (`packages/shared/src/unlinked-mentions.ts:86`).
Linking the `ordinal`-th mention writes `[[Title]]` when it spells the title
and `[[Title|text]]` otherwise, and links nothing when there is no such
mention (`packages/shared/src/unlinked-mentions.ts:112`,
`crates/memry-core/src/markdown/shared/mention_mask.rs:61`). The `markdown`
cases of the vectors pin both. The core scans `extract_text` output on iOS.
A source that already links to the note is a backlink and is not listed.
Nothing is stored: the list is computed on read from the FTS index and the
bodies.

### 12.7.4 Link-card display settings

A `wikiLink` that is the only content of its paragraph carries three display
settings, `size` (`none`, `small` or `medium`), `cover` and `preview`
(`packages/shared/src/wiki-link-props.ts:57-68`). Their defaults, `none`, `false`
and `false`, are today's inline chip (`wiki-link-props.ts:70-74`). They are
additive props of the node with those defaults
(`packages/editor-schema/src/inline/wiki-link.ts:89-91`), so a build that does
not know them builds the node without them.

**Normative:**

- The settings are stored in one sidecar line directly before the paragraph,
  `<!-- link-card:{"size":"medium","cover":true,"preview":true} -->`
  (`packages/shared/src/link-card-marker.ts:17`).
- A writer emits the JSON keys in the order `size`, `cover`, `preview`, omits a
  key at its default, and writes `size` only as `small` or `medium`
  (`link-card-marker.ts:76-87`).
- A writer emits no line when all three settings are default, so a note with no
  card is byte-identical to one written before this section
  (`link-card-marker.ts:76-87`).
- A writer emits the line only for a paragraph whose inline content is exactly
  one `wikiLink` node. A link inside running text, and a link in any other block
  type, never gets a line (`link-card-marker.ts:37-41`).
- In the on-disk order the line comes after the `table-layout` line
  (`packages/shared/src/block-markers.ts:281-288`).
- A reader accepts a line only when its JSON is an object, `size` if present is
  `none`, `small` or `medium`, `cover` and `preview` if present are booleans, and
  at least one of the three is present. Any other line, including invalid JSON
  and `{}`, is not a marker and is left as ordinary text
  (`link-card-marker.ts:93-111`). A reader ignores keys it does not know
  (`link-card-marker.ts:93-111`).
- A reader applies a marker only to the paragraph that follows, and only when it
  holds exactly one wiki link: either a `wikiLink` node, or text runs of one
  style that read `[[target]]` or `[[target|alias]]`, which it turns into the
  node. A missing key reads as its default. Otherwise the block is left as it is
  (`link-card-marker.ts:121-125`).
- The link's alias and marks (`bold`, `italic`, and the others of §12.7) are
  unchanged by a marker (`link-card-marker.ts:50-73`).

A client that does not implement the section reads the line as an unknown HTML
comment (§12.8) and shows the plain link; dropping the line on its next write
forgets the settings and nothing else.

## 12.8 The five out-of-band encodings

**Normative.** These live outside plain markdown. Two of them are **in-fragment
encodings**, carried inside `prosemirror`, and three are **sibling roots** — the
two categories are different and MUST NOT be conflated.

**Sibling roots** (all under the §12.5 preservation rule):

| Encoding         | Root                                                                      | Anchor                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| suggestion marks | `criticMarkupMarks`                                                       | `packages/shared/src/critic-markup/yjs.ts:10`; CriticMarkup parser at `packages/shared/src/critic-markup/parser.ts:163` |
| link references  | `linkReferenceDefinitions`, `linkReferenceUsages`; stripped from the body | `packages/shared/src/link-references.ts:201-202`                                                                        |
| preserved source | `markdownSource`                                                          | `packages/shared/src/markdown-source.ts:157`                                                                            |

**In-fragment encodings**, carried inside `prosemirror`, **with no preservation
duty beyond the fragment itself**:

| Encoding       | Form                                                                                                                                                                | Anchor                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| inline colours | `MEMRYICO<word><n>:` / `:MEMRYICC<word>;` tokens masking a `<span style=…>`                                                                                         | `packages/shared/src/inline-colors.ts:80-82`                                                                             |
| block markers  | `<!-- align:… -->`, `<!-- table-align:{…} -->`, `<!-- table-layout:{…} -->`, `<!-- colors:{…} -->`, `<!-- table-colors:{…} -->`, `<!-- link-card:{…} -->` (§12.7.4) | `packages/shared/src/block-markers.ts:30`, `:60`, `:142`; `packages/shared/src/block-colors.ts:13`, `:46`, `:81`, `:134` |

Date mentions (`packages/shared/src/date-mention.ts:44`, `:119`) are likewise
in-fragment, not a root.

### 12.8.1 Rule index of the conformance corpus

**Normative.** Every rule of §12.6 to §12.8 that a converter must reproduce has one row below: an identifier, the section that owns it, a note that carries the construct (positive) and a near miss that must stay the author's markdown (negative). The notes are `packages/contracts/test-vectors/markdown-convert/corpus/<id>.pos.md` and `<id>.neg.md`, and `grammar-corpus.json` holds the oracle's answer for each. A rule added to §12.6 to §12.8 gets a row here, and the verifier (`packages/contracts/src/__tests__/markdown-convert.test.ts`) fails when a row has no positive or no negative note, or a note has no row. The table is the source of the identifiers; the Electron desktop's markdown oracle (`grammar-rules.ts`) writes the notes and refuses to run when its identifiers differ from these.

| Rule                                | Section | Positive note (first 70 bytes)                                           | Negative note (first 70 bytes)                                           |
| ----------------------------------- | ------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `heading-1`                         | §12.6   | `# Title 1⏎⏎body⏎`                                                       | `#Title 1⏎`                                                              |
| `heading-2`                         | §12.6   | `## Title 2⏎⏎body⏎`                                                      | `##Title 2⏎`                                                             |
| `heading-3`                         | §12.6   | `### Title 3⏎⏎body⏎`                                                     | `###Title 3⏎`                                                            |
| `heading-4`                         | §12.6   | `#### Title 4⏎⏎body⏎`                                                    | `####Title 4⏎`                                                           |
| `heading-5`                         | §12.6   | `##### Title 5⏎⏎body⏎`                                                   | `#####Title 5⏎`                                                          |
| `heading-6`                         | §12.6   | `###### Title 6⏎⏎body⏎`                                                  | `######Title 6⏎`                                                         |
| `heading-seven-hashes`              | §12.6   | `###### six⏎`                                                            | `####### seven⏎`                                                         |
| `heading-toggle`                    | §12.6   | `<details>⏎<summary># Heading toggle</summary>⏎⏎body⏎⏎</details>⏎`       | `<details>⏎<summary>#Heading toggle</summary>⏎</details>⏎`               |
| `paragraph`                         | §12.6   | `plain text⏎`                                                            | `\# not a heading⏎`                                                      |
| `paragraph-hard-break`              | §12.6   | `a  ⏎b⏎`                                                                 | `a ⏎b⏎`                                                                  |
| `bullet-dash`                       | §12.6   | `- one⏎- two⏎`                                                           | `-one⏎-two⏎`                                                             |
| `bullet-star`                       | §12.6   | `* one⏎* two⏎`                                                           | `*one⏎*two⏎`                                                             |
| `bullet-plus`                       | §12.6   | `+ one⏎+ two⏎`                                                           | `+one⏎+two⏎`                                                             |
| `bullet-nested`                     | §12.6   | `- a⏎  - b⏎    - c⏎`                                                     | `- a⏎ - b⏎`                                                              |
| `bullet-loose`                      | §12.6   | `- a⏎⏎- b⏎`                                                              | `- a⏎⏎⏎⏎- b⏎`                                                            |
| `bullet-empty-item`                 | §12.6   | `- ⏎- b⏎`                                                                | `-⏎`                                                                     |
| `ordered`                           | §12.6   | `1. a⏎2. b⏎`                                                             | `1.a⏎2.b⏎`                                                               |
| `ordered-start`                     | §12.6   | `5. a⏎6. b⏎`                                                             | `5) a⏎`                                                                  |
| `ordered-nested`                    | §12.6   | `1. a⏎   1. b⏎`                                                          | `1. a⏎  1. b⏎`                                                           |
| `ordered-paren`                     | §12.6   | `1) a⏎2) b⏎`                                                             | `1 ) a⏎`                                                                 |
| `task-open`                         | §12.6   | `- [ ] todo⏎`                                                            | `- [] todo⏎`                                                             |
| `task-done`                         | §12.6   | `- [x] done⏎`                                                            | `- [X ] done⏎`                                                           |
| `task-upper`                        | §12.6   | `- [X] done⏎`                                                            | `- [y] nope⏎`                                                            |
| `task-nested`                       | §12.6   | `- [ ] a⏎  - [x] b⏎`                                                     | `- [ ]a⏎`                                                                |
| `quote`                             | §12.6   | `> quoted⏎`                                                              | `>quoted⏎`                                                               |
| `quote-multi`                       | §12.6   | `> a⏎> b⏎`                                                               | `> a⏎b⏎`                                                                 |
| `quote-nested`                      | §12.6   | `> a⏎>⏎> > b⏎`                                                           | `>> b⏎`                                                                  |
| `quote-with-list`                   | §12.6   | `> - a⏎> - b⏎`                                                           | `> -a⏎`                                                                  |
| `quote-with-code`                   | §12.6   | `> '''⏎> x⏎> '''⏎`                                                       | `> '''⏎> x⏎`                                                             |
| `callout-info`                      | §12.6   | `> [!info]⏎> body of info⏎`                                              | `> [!INFO]⏎> body⏎`                                                      |
| `callout-warning`                   | §12.6   | `> [!warning]⏎> body of warning⏎`                                        | `> [!WARNING]⏎> body⏎`                                                   |
| `callout-error`                     | §12.6   | `> [!error]⏎> body of error⏎`                                            | `> [!ERROR]⏎> body⏎`                                                     |
| `callout-success`                   | §12.6   | `> [!success]⏎> body of success⏎`                                        | `> [!SUCCESS]⏎> body⏎`                                                   |
| `callout-note`                      | §12.6   | `> [!note]⏎> body of note⏎`                                              | `> [!NOTE]⏎> body⏎`                                                      |
| `callout-abstract`                  | §12.6   | `> [!abstract]⏎> body of abstract⏎`                                      | `> [!ABSTRACT]⏎> body⏎`                                                  |
| `callout-todo`                      | §12.6   | `> [!todo]⏎> body of todo⏎`                                              | `> [!TODO]⏎> body⏎`                                                      |
| `callout-tip`                       | §12.6   | `> [!tip]⏎> body of tip⏎`                                                | `> [!TIP]⏎> body⏎`                                                       |
| `callout-important`                 | §12.6   | `> [!important]⏎> body of important⏎`                                    | `> [!IMPORTANT]⏎> body⏎`                                                 |
| `callout-question`                  | §12.6   | `> [!question]⏎> body of question⏎`                                      | `> [!QUESTION]⏎> body⏎`                                                  |
| `callout-example`                   | §12.6   | `> [!example]⏎> body of example⏎`                                        | `> [!EXAMPLE]⏎> body⏎`                                                   |
| `callout-quote`                     | §12.6   | `> [!quote]⏎> body of quote⏎`                                            | `> [!QUOTE]⏎> body⏎`                                                     |
| `callout-bug`                       | §12.6   | `> [!bug]⏎> body of bug⏎`                                                | `> [!BUG]⏎> body⏎`                                                       |
| `callout-folded`                    | §12.6   | `> [!info]-⏎> hidden⏎`                                                   | `> [!info] -⏎> hidden⏎`                                                  |
| `callout-open-fold`                 | §12.6   | `> [!info]+⏎> open⏎`                                                     | `> [!info]++⏎> x⏎`                                                       |
| `callout-with-title`                | §12.6   | `> [!tip] Title⏎> body⏎`                                                 | `> [!tip]Title⏎> body⏎`                                                  |
| `callout-with-list`                 | §12.6   | `> [!note]⏎> - a⏎> - b⏎`                                                 | `> [!note]⏎> - [ ] a⏎`                                                   |
| `callout-unknown-type`              | §12.6   | `> [!danger]⏎> body⏎`                                                    | `> [!Danger-Zone]⏎> body⏎`                                               |
| `callout-empty`                     | §12.6   | `> [!info]⏎`                                                             | `> [!]⏎`                                                                 |
| `callout-nested-quote`              | §12.6   | `> [!info]⏎> > inner⏎`                                                   | `> [!info]⏎>> inner⏎`                                                    |
| `code-fence`                        | §12.6   | `'''⏎code⏎'''⏎`                                                          | `'''⏎code⏎`                                                              |
| `code-fence-lang`                   | §12.6   | `'''ts⏎const a = 1⏎'''⏎`                                                 | `''' ts extra words⏎x⏎'''⏎`                                              |
| `code-fence-tilde`                  | §12.6   | `~~~⏎x⏎~~~⏎`                                                             | `~~⏎x⏎~~⏎`                                                               |
| `code-fence-long`                   | §12.6   | `''''⏎'''⏎''''⏎`                                                         | `'''⏎''''⏎`                                                              |
| `code-fence-empty`                  | §12.6   | `'''⏎'''⏎`                                                               | `''''''⏎`                                                                |
| `code-indented`                     | §12.6   | `    indented code⏎`                                                     | `   not code⏎`                                                           |
| `code-keeps-markers`                | §12.6   | `'''⏎<!-- align:center -->⏎'''⏎`                                         | `<!-- align:center -->⏎`                                                 |
| `math-block`                        | §12.6   | `$$⏎x^2⏎$$⏎`                                                             | `$$x^2$$⏎`                                                               |
| `math-block-multiline`              | §12.6   | `$$⏎a⏎b⏎$$⏎`                                                             | `  $$⏎a⏎$$⏎`                                                             |
| `math-unterminated`                 | §12.6   | `$$⏎x⏎⏎text⏎`                                                            | `$$ ⏎x⏎$$ ⏎`                                                             |
| `divider`                           | §12.6   | `a⏎⏎---⏎⏎b⏎`                                                             | `a⏎--⏎b⏎`                                                                |
| `divider-star`                      | §12.6   | `***⏎`                                                                   | `**⏎`                                                                    |
| `divider-underscore`                | §12.6   | `___⏎`                                                                   | `__⏎`                                                                    |
| `table`                             | §12.6   | `\| a \| b \|⏎\| - \| - \|⏎\| 1 \| 2 \|⏎`                                | `\| a \| b \|⏎\| 1 \| 2 \|⏎`                                             |
| `table-align`                       | §12.6   | `\| a \| b \|⏎\| :- \| -: \|⏎\| 1 \| 2 \|⏎`                              | `\| a \| b \|⏎\| :-: :- \|⏎\| 1 \| 2 \|⏎`                                |
| `table-ragged`                      | §12.6   | `\| a \| b \|⏎\| - \| - \|⏎\| 1 \|⏎`                                     | `\| a \| b \|⏎\| - \|⏎\| 1 \| 2 \|⏎`                                     |
| `table-pipe-escape`                 | §12.6   | `\| a \\                                                                 | b \| c \|⏎\| - \| - \|⏎\| 1 \| 2 \|⏎`                                    | `\| a \| b \|⏎\| - \| - \|⏎\| 1 \⏎` |
| `table-empty-cell`                  | §12.6   | `\| a \| b \|⏎\| - \| - \|⏎\|  \| 2 \|⏎`                                 | `\| a \| b \|⏎\| - \| - \|⏎\|\|⏎`                                        |
| `table-inline`                      | §12.6   | `\| **a** \| 'b' \|⏎\| - \| - \|⏎\| [l](u) \| ~~s~~ \|⏎`                 | `\| **a \| b** \|⏎\| - \| - \|⏎`                                         |
| `table-html`                        | §12.6   | `<table><tr><td colspan="2">x</td></tr><tr><td>a</td><td>b</td></tr></t` | `<table><tr><td colspan="x">x</td></tr></table>⏎`                        |
| `table-rowspan`                     | §12.6   | `<table><tr><td rowspan="2">x</td><td>a</td></tr><tr><td>b</td></tr></t` | `<table><tr><td rowspan="0">x</td></tr></table>⏎`                        |
| `table-align-marker`                | §12.6   | `<!-- table-align:["left","center"] -->⏎\| a \| b \|⏎\| - \| - \|⏎\| 1 ` | `<!-- table-align:[left] -->⏎\| a \| b \|⏎\| - \| - \|⏎`                 |
| `table-colors-marker`               | §12.6   | `<!-- table-colors:{"0:0":{"textColor":"red"}} -->⏎\| a \|⏎\| - \|⏎\| 1` | `<!-- table-colors:{ -->⏎\| a \|⏎\| - \|⏎`                               |
| `image`                             | §12.6   | `![alt](https://example.com/a.png)⏎`                                     | `![alt] (https://example.com/a.png)⏎`                                    |
| `image-title`                       | §12.6   | `![alt](a.png "title")⏎`                                                 | `![alt](a.png title)⏎`                                                   |
| `image-width`                       | §12.6   | `![alt\|300](a.png)⏎`                                                    | `![alt\|3x0](a.png)⏎`                                                    |
| `image-relative`                    | §12.6   | `![](./img/a b.png)⏎`                                                    | `![](<>)⏎`                                                               |
| `image-reserved-char`               | §12.6   | `![a](http://h/a^b\|c)⏎`                                                 | `![a](http://h/a b)⏎`                                                    |
| `image-file-url`                    | §12.6   | `![a](file:///C\|/x.png)⏎`                                               | `![a](file:/x.png⏎`                                                      |
| `file-marker`                       | §12.6   | `<!-- file:{"url":"a.pdf","name":"a.pdf","size":10,"mimeType":"applicat` | `<!-- file:{"url":"a.pdf" -->⏎`                                          |
| `file-marker-order`                 | §12.6   | `<!-- file:{"url":"a.pdf","name":"a","size":1,"mimeType":"x/y","width":` | `<!-- file:{"name":"a","url":"a.pdf"} -->⏎`                              |
| `file-marker-link`                  | §12.6   | `<!-- file:{"url":"a.pdf","name":"a","size":1,"mimeType":"application/p` | `<!-- file:{"url":"a.pdf","name":"a","size":1,"mimeType":"x/y","display` |
| `file-marker-align`                 | §12.6   | `<!-- file:{"url":"a.png","name":"a","size":1,"mimeType":"image/png","a` | `<!-- file:{"url":"a.png","name":"a","size":1,"mimeType":"image/png","a` |
| `file-marker-escape`                | §12.6   | `<!-- file:{"url":"a.pdf","name":"a--b.pdf","size":1,"mimeType":"x/y"} ` | `<!-- file:{"url":"a.pdf","name":"a-->b","size":1,"mimeType":"x/y"} -->` |
| `whiteboard`                        | §12.6   | `![whiteboard](memry://canvas/V1StGXR8_Z5jdHi6B-myT)⏎`                   | `![whiteboard](https://example.com/c.png)⏎`                              |
| `whiteboard-inline`                 | §12.6   | `text⏎⏎![whiteboard](memry://canvas/abc)⏎`                               | `text ![whiteboard](memry://canvas/abc) more⏎`                           |
| `whiteboard-empty-id`               | §12.6   | `![whiteboard](memry://canvas/)⏎`                                        | `![whiteboard](memry://canvas/a b)⏎`                                     |
| `whiteboard-in-fence`               | §12.6   | `'''⏎![whiteboard](memry://canvas/abc)⏎'''⏎`                             | `    ![whiteboard](memry://canvas/abc)⏎`                                 |
| `toggle`                            | §12.6   | `<details>⏎<summary>Title</summary>⏎⏎body⏎⏎</details>⏎`                  | `<details>⏎<summary>Title</summary>⏎body⏎`                               |
| `toggle-open`                       | §12.6   | `<details open>⏎<summary>T</summary>⏎⏎b⏎⏎</details>⏎`                    | `<details closed>⏎<summary>T</summary>⏎⏎b⏎⏎</details>⏎`                  |
| `toggle-nested`                     | §12.6   | `<details>⏎<summary>O</summary>⏎⏎<details>⏎<summary>I</summary>⏎⏎x⏎⏎</d` | `<details><details>⏎`                                                    |
| `toggle-inline-summary`             | §12.6   | `<details>⏎<summary>**bold** 'c'</summary>⏎⏎b⏎⏎</details>⏎`              | `<details>⏎<summary></summary>⏎⏎b⏎⏎</details>⏎`                          |
| `toggle-list`                       | §12.6   | `<details>⏎<summary>T</summary>⏎⏎- a⏎- b⏎⏎</details>⏎`                   | `<details>⏎<summary>T</summary>⏎- a⏎</details>⏎`                         |
| `columns`                           | §12.6   | `<!-- memry:columns -->⏎<div data-column-list>⏎<div data-column>⏎⏎a⏎⏎</` | `<div data-column>⏎⏎a⏎⏎</div>⏎`                                          |
| `align-marker-center`               | §12.6   | `<!-- align:center -->⏎text⏎`                                            | `<!-- align:middle -->⏎text⏎`                                            |
| `align-marker-right`                | §12.6   | `<!-- align:right -->⏎text⏎`                                             | `<!-- align:right-->⏎text⏎`                                              |
| `align-marker-justify`              | §12.6   | `<!-- align:justify -->⏎text⏎`                                           | `<!--align:justify-->⏎text⏎`                                             |
| `align-marker-heading`              | §12.6   | `<!-- align:center -->⏎# H⏎`                                             | `<!-- align:center -->⏎⏎⏎# H⏎`                                           |
| `align-marker-orphan`               | §12.6   | `<!-- align:center -->⏎`                                                 | `<!-- align:center --> trailing⏎`                                        |
| `colors-marker`                     | §12.6   | `<!-- colors:{"textColor":"red"} -->⏎text⏎`                              | `<!-- colors:{"textColor":} -->⏎text⏎`                                   |
| `colors-marker-background`          | §12.6   | `<!-- colors:{"backgroundColor":"blue"} -->⏎# H⏎`                        | `<!-- colors: -->⏎# H⏎`                                                  |
| `link-card-marker`                  | §12.6   | `<!-- link-card:{"display":"card"} -->⏎[a](https://example.com)⏎`        | `<!-- link-card:{"display":"card" -->⏎[a](https://example.com)⏎`         |
| `block-nesting-marker`              | §12.6   | `<!-- memry:block-nesting-level=1 -->⏎text⏎`                             | `<!-- memry:block-nesting-level=x -->⏎text⏎`                             |
| `view-block`                        | §12.6   | `'''memry-view⏎{"query":"x"}⏎'''⏎`                                       | `'''memry-views⏎{"query":"x"}⏎'''⏎`                                      |
| `portal-block`                      | §12.6   | `'''memry-portal⏎{"noteId":"n1"}⏎'''⏎`                                   | `'''memry-portal extra⏎{}⏎'''⏎`                                          |
| `html-block`                        | §12.6   | `<div>raw</div>⏎`                                                        | `<div>raw⏎`                                                              |
| `html-block-figure`                 | §12.6   | `<figure><img src="a.png" alt="a"><figcaption>c</figcaption></figure>⏎`  | `<figure>⏎`                                                              |
| `html-comment-block`                | §12.6   | `<!-- note -->⏎⏎text⏎`                                                   | `<!-- note⏎⏎text⏎`                                                       |
| `html-comment-multiline`            | §12.6   | `<!--⏎line⏎⏎break⏎-->⏎⏎text⏎`                                            | `<!--⏎line⏎⏎break⏎`                                                      |
| `percent-comment`                   | §12.6   | `a %%hidden%% b⏎`                                                        | `a %%unclosed b⏎`                                                        |
| `blank-lines`                       | §12.6   | `a⏎⏎⏎⏎b⏎`                                                                | `a⏎⏎b⏎`                                                                  |
| `crlf`                              | §12.6   | `a␍⏎␍⏎b␍⏎`                                                               | `a␍b␍`                                                                   |
| `empty-body`                        | §12.6   | ``                                                                       | `⏎⏎`                                                                     |
| `frontmatter`                       | §12.6   | `---⏎title: T⏎---⏎body⏎`                                                 | `---⏎title: T⏎body⏎`                                                     |
| `frontmatter-empty`                 | §12.6   | `---⏎---⏎body⏎`                                                          | `--- ⏎---⏎body⏎`                                                         |
| `frontmatter-crlf`                  | §12.6   | `---␍⏎title: T␍⏎---␍⏎body␍⏎`                                             | `---␍⏎title: T␍⏎--␍⏎body␍⏎`                                              |
| `frontmatter-bom`                   | §12.6   | `﻿---⏎title: T⏎---⏎body⏎`                                                 | `﻿⏎---⏎title: T⏎---⏎`                                                     |
| `frontmatter-unicode-title`         | §12.6   | `---⏎title: Çay ☕⏎---⏎body⏎`                                            | `---⏎title: [unclosed⏎---⏎body⏎`                                         |
| `bold`                              | §12.7   | `**b**⏎`                                                                 | `** b**⏎`                                                                |
| `bold-underscore`                   | §12.7   | `__b__⏎`                                                                 | `__ b__⏎`                                                                |
| `italic`                            | §12.7   | `*i*⏎`                                                                   | `* i*⏎`                                                                  |
| `italic-underscore`                 | §12.7   | `_i_⏎`                                                                   | `snake_case_word⏎`                                                       |
| `bold-italic`                       | §12.7   | `***bi***⏎`                                                              | `***bi*⏎`                                                                |
| `strike`                            | §12.7   | `~~s~~⏎`                                                                 | `~~ s~~⏎`                                                                |
| `inline-code`                       | §12.7   | `'code'⏎`                                                                | `'code⏎`                                                                 |
| `inline-code-double`                | §12.7   | `'' a'b ''⏎`                                                             | `'' a'b '⏎`                                                              |
| `inline-code-spaces`                | §12.7   | `'  a  '⏎`                                                               | `' '⏎`                                                                   |
| `underline`                         | §12.7   | `<u>u</u>⏎`                                                              | `<u>u⏎`                                                                  |
| `highlight`                         | §12.7   | `==h==⏎`                                                                 | `== h==⏎`                                                                |
| `superscript`                       | §12.7   | `x<sup>2</sup>⏎`                                                         | `x<sup>2⏎`                                                               |
| `subscript`                         | §12.7   | `H<sub>2</sub>O⏎`                                                        | `H<sub>2⏎`                                                               |
| `text-color`                        | §12.7   | `<span style="color: red">t</span>⏎`                                     | `<span style="color:">t</span>⏎`                                         |
| `background-color`                  | §12.7   | `<span style="background-color: yellow">t</span>⏎`                       | `<span style="background-color">t</span>⏎`                               |
| `link`                              | §12.7   | `[t](https://example.com)⏎`                                              | `[t] (https://example.com)⏎`                                             |
| `link-title`                        | §12.7   | `[t](https://example.com "T")⏎`                                          | `[t](https://example.com T)⏎`                                            |
| `link-angle`                        | §12.7   | `[t](<a b>)⏎`                                                            | `[t](<a b)⏎`                                                             |
| `link-parens`                       | §12.7   | `[t](https://e.com/a_(b))⏎`                                              | `[t](https://e.com/a_(b)⏎`                                               |
| `link-reference`                    | §12.7   | `[t][r]⏎⏎[r]: https://example.com⏎`                                      | `[t][r]⏎`                                                                |
| `link-reference-title`              | §12.7   | `[t][r]⏎⏎[r]: https://example.com "T"⏎`                                  | `[r]: ⏎`                                                                 |
| `link-autolink`                     | §12.7   | `<https://example.com>⏎`                                                 | `<https://example.com⏎`                                                  |
| `link-bare`                         | §12.7   | `see https://example.com/a now⏎`                                         | `see https:// now⏎`                                                      |
| `link-in-code`                      | §12.7   | `'[t](u)'⏎`                                                              | `['t'](u)⏎`                                                              |
| `link-hard-break`                   | §12.7   | `[one  ⏎two](https://example.com)⏎`                                      | `[one\⏎two](u)⏎`                                                         |
| `wiki-link`                         | §12.7   | `[[Target]]⏎`                                                            | `[[Target]⏎`                                                             |
| `wiki-link-alias`                   | §12.7   | `[[Target\|alias]]⏎`                                                     | `[[Target\|]]⏎`                                                          |
| `wiki-link-empty`                   | §12.7   | `[[]]⏎`                                                                  | `[[ ]]⏎`                                                                 |
| `wiki-link-in-code`                 | §12.7   | `'[[Target]]'⏎`                                                          | `[ [Target]]⏎`                                                           |
| `hash-tag`                          | §12.7   | `#tag⏎⏎text #tag-two⏎`                                                   | `#⏎⏎# ⏎`                                                                 |
| `hash-tag-digits`                   | §12.7   | `a #2024 b⏎`                                                             | `a#tag⏎`                                                                 |
| `date-mention`                      | §12.7   | `((date:2026-01-02))⏎`                                                   | `((date:2026 01))⏎`                                                      |
| `date-mention-range`                | §12.7   | `((date:2026-01-02;2026-01-05))⏎`                                        | `((date:))⏎`                                                             |
| `link-mention`                      | §12.7   | `((mention:https%3A%2F%2Fexample.com))⏎`                                 | `((mention:))⏎`                                                          |
| `inline-image`                      | §12.7   | `text ![a](a.png) more⏎`                                                 | `text !\[a](a.png) more⏎`                                                |
| `inline-image-width`                | §12.7   | `text ![a\|20](a.png) more⏎`                                             | `text ![a\|](a.png) more⏎`                                               |
| `inline-checkbox`                   | §12.7   | `\| a \|⏎\| - \|⏎\| [ ] x \|⏎`                                           | `\| a \|⏎\| - \|⏎\| [] x \|⏎`                                            |
| `html-comment-inline`               | §12.7   | `a <!-- hidden --> b⏎`                                                   | `a <!- hidden --> b⏎`                                                    |
| `html-comment-in-code`              | §12.7   | `use '<!-- x -->' here⏎`                                                 | `use <!-- x here⏎`                                                       |
| `html-comment-in-link`              | §12.7   | `[a <!-- c --> b](u)⏎`                                                   | `[a <!-- c b](u)⏎`                                                       |
| `html-comment-in-table`             | §12.7   | `\| a \| b \|⏎\| - \| - \|⏎\| x <!-- c --> \| y \|⏎`                     | `\| a \| b \|⏎\| - \| - \|⏎\| x <!-- c \| y \|⏎`                         |
| `html-comment-bold`                 | §12.7   | `**a <!-- b --> c**⏎`                                                    | `**a <!-- b c**⏎`                                                        |
| `escape-star`                       | §12.7   | `a \* b⏎`                                                                | `a * b⏎`                                                                 |
| `escape-bracket`                    | §12.7   | `\[a\](b)⏎`                                                              | `\[a](b)⏎`                                                               |
| `escape-backtick`                   | §12.7   | `a \' b⏎`                                                                | `a ' b⏎`                                                                 |
| `escape-hash`                       | §12.7   | `\# no⏎`                                                                 | `\#no⏎`                                                                  |
| `escape-pipe-in-table`              | §12.7   | `\| a \\                                                                 | b \|⏎\| - \|⏎\| 1 \|⏎`                                                   | `\| a \\\| b \|⏎\| - \|⏎\| 1 \|⏎`   |
| `entity-amp`                        | §12.7   | `a &amp; b⏎`                                                             | `a &ampx b⏎`                                                             |
| `entity-numeric`                    | §12.7   | `&#65;&#x42;⏎`                                                           | `&#x;⏎`                                                                  |
| `emoji`                             | §12.7   | `a 😀 b⏎`                                                                | `a � b⏎`                                                                 |
| `cjk`                               | §12.7   | `日本語の文章 **強調**⏎`                                                 | `日本語**強調 ⏎`                                                         |
| `combining-marks`                   | §12.7   | `é ä⏎`                                                                   | `́⏎`                                                                      |
| `rtl`                               | §12.7   | `مرحبا **بالعالم**⏎`                                                     | `مرحبا ** بالعالم**⏎`                                                    |
| `non-ascii-writing-run`             | §12.7   | `çay <!--ghost-->x<!--/ghost--> ☕⏎`                                     | `çay <!--ghost-->x ☕⏎`                                                  |
| `critic-addition`                   | §12.8   | `a {++add++} b⏎`                                                         | `a {++add b⏎`                                                            |
| `critic-deletion`                   | §12.8   | `a {--del--} b⏎`                                                         | `a {--del-} b⏎`                                                          |
| `critic-substitution`               | §12.8   | `a {~~old~>new~~} b⏎`                                                    | `a {~~old~new~~} b⏎`                                                     |
| `critic-comment`                    | §12.8   | `a {>>note<<} b⏎`                                                        | `a {>>note} b⏎`                                                          |
| `critic-highlight`                  | §12.8   | `a {==hi==} b⏎`                                                          | `a {==hi=} b⏎`                                                           |
| `critic-in-code`                    | §12.8   | `'{++a++}'⏎`                                                             | `{ ++a++ }⏎`                                                             |
| `critic-in-fence`                   | §12.8   | `'''⏎{++a++}⏎'''⏎`                                                       | `    {++a++}⏎`                                                           |
| `critic-nested-marks`               | §12.8   | `{++**b**++}⏎`                                                           | `{++**b++}**⏎`                                                           |
| `writing-ghost`                     | §12.8   | `a <!--ghost-->g<!--/ghost--> b⏎`                                        | `a <!--ghost--> b⏎`                                                      |
| `writing-alt`                       | §12.8   | `a <!--alt:k1-->x<!--/alt:k1--> b⏎`                                      | `a <!--alt:-->x<!--/alt:--> b⏎`                                          |
| `writing-ghost-unclosed`            | §12.8   | `<!--ghost-->g<!--/ghost-->⏎`                                            | `<!--/ghost-->g<!--ghost-->⏎`                                            |
| `writing-in-code`                   | §12.8   | `'<!--ghost-->'⏎`                                                        | `<!-- ghost -->⏎`                                                        |
| `writing-in-fence`                  | §12.8   | `'''⏎<!--ghost-->⏎'''⏎`                                                  | `<!--ghost-->⏎`                                                          |
| `source-spelling-bullet`            | §12.8   | `* a⏎* b⏎`                                                               | `*a⏎`                                                                    |
| `source-spelling-emphasis`          | §12.8   | `__a__ and *b*⏎`                                                         | `__ a__⏎`                                                                |
| `source-spelling-heading-setext`    | §12.8   | `Title⏎=====⏎`                                                           | `Title⏎=⏎`                                                               |
| `source-spelling-setext-2`          | §12.8   | `Title⏎-----⏎`                                                           | `Title⏎--⏎`                                                              |
| `source-spelling-hr`                | §12.8   | `***⏎`                                                                   | `* *⏎`                                                                   |
| `source-spelling-ordered`           | §12.8   | `1) a⏎2) b⏎`                                                             | `1)a⏎`                                                                   |
| `source-spelling-blank-gaps`        | §12.8   | `a⏎⏎⏎⏎b⏎`                                                                | `a⏎⏎⏎b⏎`                                                                 |
| `source-spelling-fence-tilde`       | §12.8   | `~~~js⏎x⏎~~~⏎`                                                           | `~~js⏎x⏎~~⏎`                                                             |
| `source-spelling-trailing-ws`       | §12.8   | `a  ⏎b	⏎`                                                               | `a ⏎b⏎`                                                                  |
| `source-spelling-no-final-newline`  | §12.8   | `a⏎⏎b`                                                                   | `a⏎⏎b⏎⏎`                                                                 |
| `source-spelling-crlf`              | §12.8   | `a␍⏎␍⏎b␍⏎`                                                               | `a␍⏎b⏎␍⏎`                                                                |
| `frontmatter-keys-order`            | §12.8   | `---⏎z: 1⏎a: 2⏎---⏎body⏎`                                                | `---⏎z: 1⏎a: 2⏎body⏎`                                                    |
| `frontmatter-writing`               | §12.8   | `---⏎writing:⏎  alt: []⏎---⏎body⏎`                                       | `---⏎writing: [⏎---⏎body⏎`                                               |
| `code-fence-lang-js`                | §12.6   | `'''js⏎x⏎'''⏎`                                                           | `'''js 'x⏎x⏎'''⏎`                                                        |
| `code-fence-lang-python`            | §12.6   | `'''python⏎x⏎'''⏎`                                                       | `'''python 'x⏎x⏎'''⏎`                                                    |
| `code-fence-lang-cpp`               | §12.6   | `'''cpp⏎x⏎'''⏎`                                                          | `'''cpp 'x⏎x⏎'''⏎`                                                       |
| `code-fence-lang-csharp`            | §12.6   | `'''csharp⏎x⏎'''⏎`                                                       | `'''csharp 'x⏎x⏎'''⏎`                                                    |
| `code-fence-lang-shell-session`     | §12.6   | `'''shell-session⏎x⏎'''⏎`                                                | `'''shell-session 'x⏎x⏎'''⏎`                                             |
| `code-fence-lang-memry-view`        | §12.6   | `'''memry-view⏎x⏎'''⏎`                                                   | `'''memry-view 'x⏎x⏎'''⏎`                                                |
| `bullet-depth-2`                    | §12.6   | `- l0⏎  - l1⏎`                                                           | `- l0⏎ - l1⏎`                                                            |
| `quote-depth-2`                     | §12.6   | `> > x⏎`                                                                 | `>>x⏎`                                                                   |
| `bullet-depth-3`                    | §12.6   | `- l0⏎  - l1⏎    - l2⏎`                                                  | `- l0⏎ - l1⏎  - l2⏎`                                                     |
| `quote-depth-3`                     | §12.6   | `> > > x⏎`                                                               | `>>>x⏎`                                                                  |
| `bullet-depth-5`                    | §12.6   | `- l0⏎  - l1⏎    - l2⏎      - l3⏎        - l4⏎`                          | `- l0⏎ - l1⏎  - l2⏎   - l3⏎    - l4⏎`                                    |
| `quote-depth-5`                     | §12.6   | `> > > > > x⏎`                                                           | `>>>>>x⏎`                                                                |
| `table-cell-b`                      | §12.6   | `\| a \|⏎\| - \|⏎\| **b** \|⏎`                                           | `\| a \|⏎\| - \|⏎\| **b**⏎`                                              |
| `table-cell-c`                      | §12.6   | `\| a \|⏎\| - \|⏎\| 'c' \|⏎`                                             | `\| a \|⏎\| - \|⏎\| 'c'⏎`                                                |
| `table-cell-lu`                     | §12.6   | `\| a \|⏎\| - \|⏎\| [l](u) \|⏎`                                          | `\| a \|⏎\| - \|⏎\| [l](u)⏎`                                             |
| `table-cell-s`                      | §12.6   | `\| a \|⏎\| - \|⏎\| ~~s~~ \|⏎`                                           | `\| a \|⏎\| - \|⏎\| ~~s~~⏎`                                              |
| `table-cell-h`                      | §12.6   | `\| a \|⏎\| - \|⏎\| ==h== \|⏎`                                           | `\| a \|⏎\| - \|⏎\| ==h==⏎`                                              |
| `table-cell-uuu`                    | §12.6   | `\| a \|⏎\| - \|⏎\| <u>u</u> \|⏎`                                        | `\| a \|⏎\| - \|⏎\| <u>u</u>⏎`                                           |
| `table-cell-w`                      | §12.6   | `\| a \|⏎\| - \|⏎\| [[w]] \|⏎`                                           | `\| a \|⏎\| - \|⏎\| [[w]]⏎`                                              |
| `table-cell-tag`                    | §12.6   | `\| a \|⏎\| - \|⏎\| #tag \|⏎`                                            | `\| a \|⏎\| - \|⏎\| #tag⏎`                                               |
| `inline-mark-bold-around-link`      | §12.7   | `**[t](u)**⏎`                                                            | `**[t](u)⏎`                                                              |
| `inline-mark-bold-around-wiki`      | §12.7   | `**[[w]]**⏎`                                                             | `**[[w]⏎`                                                                |
| `inline-mark-italic-around-link`    | §12.7   | `*[t](u)*⏎`                                                              | `*[t](u)⏎`                                                               |
| `inline-mark-italic-around-wiki`    | §12.7   | `*[[w]]*⏎`                                                               | `*[[w]⏎`                                                                 |
| `inline-mark-strike-around-link`    | §12.7   | `~~[t](u)~~⏎`                                                            | `~~[t](u)⏎`                                                              |
| `inline-mark-strike-around-wiki`    | §12.7   | `~~[[w]]~~⏎`                                                             | `~~[[w]⏎`                                                                |
| `inline-mark-highlight-around-link` | §12.7   | `==[t](u)==⏎`                                                            | `==[t](u)⏎`                                                              |
| `inline-mark-highlight-around-wiki` | §12.7   | `==[[w]]==⏎`                                                             | `==[[w]⏎`                                                                |
| `inline-mark-code-around-link`      | §12.7   | `'[t](u)'⏎`                                                              | `'[t](u)⏎`                                                               |
| `inline-mark-code-around-wiki`      | §12.7   | `'[[w]]'⏎`                                                               | `'[[w]⏎`                                                                 |

## 12.9 The type registry FR-040 enumerates

**Normative.** `createMemrySchema` produces exactly **39** types
(`packages/editor-schema/src/schema.ts:180-229`), checked in as
`packages/editor-schema/src/registry-manifest.json` and asserted in both
directions by `packages/editor-schema/src/__tests__/registry-parity.test.ts`.

| Group          | Count | Types                                                                                                                                                                                                                                                                                          |
| -------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| blocks         |    23 | `audio`, `bookmark`, `bulletListItem`, `callout`, `checkListItem`, `codeBlock`, `column`, `columnList`, `diagram`, `divider`, `file`, `heading`, `image`, `mathBlock`, `numberedListItem`, `paragraph`, `quote`, `table`, `taskBlock`, `toggleListItem`, `video`, `whiteboard`, `youtubeEmbed` |
| inline content |     9 | `dateMention`, `hashTag`, `htmlComment`, `inlineCheckbox`, `inlineImage`, `link`, `linkMention`, `text`, `wikiLink`                                                                                                                                                                            |
| styles         |     7 | `backgroundColor`, `bold`, `code`, `italic`, `strike`, `textColor`, `underline`                                                                                                                                                                                                                |

`file` and `toggleListItem` are Memry specifications overriding BlockNote
defaults of the same name
(`packages/editor-schema/src/schema.ts:187-213`, where `impl.blocks` is spread over
`defaultBlockSpecs`).

`checkListItem` is BlockNote's own with two props added, `plain` and `canceled`
(both boolean, default `false`, `packages/editor-schema/src/blocks/plain-checkbox.ts`).
A plain checkbox is one the user keeps as a checkbox; a canceled checkbox is one
the user canceled without deleting it. A client that turns checkboxes into tasks
MUST skip both (desktop `scan-task-intents.ts`, the core's
`conversion_candidates`). A writer emits `plain=false` and `canceled=false` like
every other declared default. A reader built before either prop existed ignores
the unknown attribute rather than deleting the node. On disk the flags are the
`{check}` and `{canceled}` markers (§12.6), written at the end of the line (with
`{check}` before `{canceled}` when both are set, and accepted in either order on
read); a markdown seed that does not strip them MUST fall back for that line
rather than keep either marker as text.

`diagram` is a Mermaid diagram, and it is the one type whose renderer spec comes
from a third-party package (`@blocknote/diagram-block`) rather than from
`@memry/editor-schema`. Its config is restated in
`packages/editor-schema/src/blocks/configs.ts` for the main process, which
cannot carry the package's React and ~3 MB of mermaid; the two are held equal
by the renderer↔main parity gate
(`apps/desktop-tauri/src/renderer/src/components/note/content-area/editor-schema.test.ts`),
which compares every block's config field by field.

**On disk a diagram is a ` ```mermaid ` fence and nothing else** — no marker, no
sidecar comment. A client that does not implement the type reads the fence back
as a plain `codeBlock` whose language is `mermaid` and writes the same bytes out
again, so the block degrades to a code block rather than to nothing. The reverse
also holds: a ` ```mermaid ` fence written by Obsidian, GitHub or an older Memry
build opens as a diagram, because the parse rule runs before `codeBlock`'s
(`packages/editor-schema/src/blocks/server-specs.ts`, `diagramParsing`).

A diagram's source is LITERAL text (`content: 'plain'`, `meta.code`), so the
markdown-parse repairs that strip the pretty-printer's indentation out of prose
skip it, exactly as they skip a code block
(`packages/editor-schema/src/parse-markdown.ts`, `LITERAL_TEXT_BLOCK_TYPES`).

`whiteboard` holds a REFERENCE, not a drawing: its only prop is `canvasId`, and
the ink lives in the canvas's own `canvases/<Title>.excalidraw` file, synced as a
canvas item. One canvas may be embedded by any number of notes. A client that
does not draw canvases MUST still build the node (y-prosemirror deletes a node
its schema cannot build, and the delete replicates) and MUST write back the
§12.6 marker unchanged.

`columnList` and `column` lay blocks out side by side. A `columnList` holds two
or more `column`s and nothing else; a `column` holds blocks and carries `width`
(number, default `1`, a flex-grow weight). The node names, groups, content
expressions and `width` are `@blocknote/xl-multi-column`'s, restated headless in
`packages/editor-schema/src/blocks/column-specs.ts` so the main process builds
them without React; the desktop renderer swaps in the
package's `column` spec for resize and drag-to-column. `columnList` adds
`regionId` and `settings` (strings, default `''`).

**On disk a column list is a Multi-Column Markdown region**, the syntax of
Obsidian's Multi-Column Markdown plugin
(`packages/editor-schema/src/blocks/columns.ts`):

````
--- start-multi-column: <regionId>
```column-settings
Number of Columns: 2
Column Size: [25%, 75%]
```

<column 1 blocks>

--- end-column ---

<column 2 blocks>

--- end-multi-column
````

A reader MUST accept every spelling the plugin accepts (`multi-column-start`,
`column-end` / `column-break` / `break-column`, `multi-column-end`, the `===`
forms, the `settings` and `multi-column-settings` fence names) and Pandoc
fenced divs (`::: columns` … `::: columnbreak` / `:::` … `:::`). Writers emit
the form above only. `settings` holds the fence verbatim and is written back
byte-for-byte while its column count and sizes still match the columns; a
resize or a column added or removed rewrites those two lines and keeps every
other. A region with no id is given one derived from the block id on first
write. A region that is unterminated or has a single column stays markdown.
A client built before these types DELETES them on load (§12.1), so their
introduction is paired with a write-version floor (chapter 11).

**The registration invariant**: every spec is registered under its own
`config.type`, enforced at construction for blocks and inline content alike
(`packages/editor-schema/src/schema.ts:226-227`, implementation at
`packages/editor-schema/src/spec-keys.ts:61-72`). A spec keyed `wikilink` under
`wikiLink` is a failed schema build, not a note that quietly loses a wiki link.

**Adding a type to the schema is therefore also an edit to this table, to
`registry-manifest.json` and to spec.md FR-040** (chapter 00 §0.8, obligation 3).

## 12.10 Preserved source and the three-way merge — Q12.3, Q12.4

**These are desktop write-back behaviour. A non-desktop client relies on them but
MUST NOT reproduce them**: `restoreMarkdownSource` and `mergeMarkdownSource` run
only inside desktop main's `yDocToMarkdown`. The core never calls them.

**Normative, as desktop behaviour:**

- `restoreMarkdownSource(canonicalNow, source, canonicalize)` returns `source`
  **untouched** when the canonical form is unchanged
  (`packages/shared/src/markdown-source.ts:73-75`).
- Trailing newlines are trimmed on both sides before comparison, because an open
  editor keeps an empty trailing paragraph (`:73`).
- **A merge is never trusted unproven**: the merged text is re-parsed and used
  only if it canonicalises back to the same canonical form, or to the same text
  the canonical form itself canonicalises to. The second case covers a
  paragraph that ends in a space or a tab, which no parse keeps. Otherwise the
  house style wins (`packages/shared/src/markdown-source.ts:77-87`).
- The merge itself (`:102-151`): line diffs of the source and the canonical form
  against a common base, both computed with `markdownAlignmentKey`
  (`:269-281`, which strips heading, bullet and quote markers, strips `_` and
  `*`, and collapses whitespace); hunks sorted by base position; adjacent hunks
  with no stable base line between them coalesced into one region; then per
  region: ours-only wins ours, theirs-only wins theirs, and **a genuine
  both-sides conflict resolves to _ours_, the house style** (`:141-146`).
- The channel is the `markdownSource` Y.Map root, one key holding
  `{source, htmlComments: true, losslessBlocks: true, literalHtml: true}`
  (`packages/shared/src/markdown-source.ts:194-210`).
  Builds before #2741 wrote `{source}` alone, and their parse dropped every HTML
  comment from the document, so desktop reads a record without `htmlComments`
  with comments dropped too. Builds before lossless blocks wrote no
  `losslessBlocks`. Their parse split a table row on the `|` inside a code
  span, cut each row to its header row's width, flattened a quote or callout
  holding other blocks into text, dropped a list item's images, and read an
  empty list item or heading as text. It claimed a callout, quote or math block
  only after a blank line and never inside a list item. So desktop reads a record
  without it the same way, and a cut row or a flat quote keeps the file's bytes.
  Builds before raw HTML stayed text wrote no `literalHtml`. Their document dropped `<kbd>`,
  `<sup>` and every other tag the editor has no node for; they closed a code span only with a run
  of its own length, let a backslash leave a backtick opening one, read `\<br>` as a break and
  every `</span>` as the end of a coloured span, read a link or image whose address crosses a line
  or leaves a parenthesis open as a link to the address cut at its first blank, and read an
  empty-label link whose address crosses a line as nothing, and made a node of a comment that
  crosses lines inside a code span, which ended the span. Desktop reads a record without it the
  same way, so the file keeps the tags and links those documents never held
  (`crates/memry-core/src/markdown/convert/restore.rs:157-165`,
  `packages/editor-schema/src/parse-markdown.ts:376-383`, `:440`, `:460`,
  `packages/editor-schema/src/note-markdown.ts:284`).
  An older build reading a record a newer build wrote takes `source` and the flags it names and
  ignores any other field, `literalHtml` among them
  (`packages/shared/src/markdown-source.ts:220-229`; the comment on the record says it at
  `:169-172`: "Older builds read only the fields they know"). It reads `source` its own way, so the
  canonical form it makes of `source` differs from the one of the document the newer build
  wrote, the merge of the two never proves, and the build writes the whole note in its own house
  style (`packages/shared/src/markdown-source.ts:75-86`). What it loses is the file's own
  spelling, and a tag's text with it: the document holds every tag and every link as text, and
  house style writes the text `<b>x` or `</span>` bare, as that build always wrote it, so the
  next read of the file takes it for a tag.
  The write is skipped when the value is already identical, so no spurious Y
  update (`packages/shared/src/markdown-source.ts:201-208`). Recording is budgeted at
  `MARKDOWN_SOURCE_SNAPSHOT_BUDGET_BYTES = floor(NOTE_SYNC_MAX_BYTES / 2)`
  (`crates/memry-core/src/markdown/convert/apply.rs:26`).

**Q12.3 — the conflict rule.** A user's hand-written formatting loses to the
house style. **This is correct and frozen as desktop behaviour. A second
implementation is NOT required to reproduce the diff or the alignment key**,
because it never runs the merge.

**Q12.4 — `MAX_EDIT_DISTANCE = 2000`** aborts the whole merge with `null`
(`packages/shared/src/markdown-source.ts:254`, applied at `:112`, `:316`), which
falls back to house style. **It is one writer's implementation budget, not a
protocol constant.** A client MUST NOT model it, and desktop MAY change it
without a protocol change.

**Disposition of Q12.3: answered (desktop write-back behaviour; the core never
merges). Disposition of Q12.4: answered (an implementation budget of one writer,
not a protocol constant).**

## 12.11 The cross-shell digest SC-010 compares

**Normative**, defined here rather than left to each harness:

| Item                     | Digest                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------ |
| a note                   | SHA-256 over the UTF-8 bytes of `title + "\n" + extract_text(doc)`                   |
| a task or journal record | SHA-256 over the canonical JSON (chapter 06 §6.4.2) of that record's syncable fields |

`extract_text`'s rules are §12.1.3 and its bytes are pinned by the
`text-extract.json` vector class, so two ports are held to the same output
before any digest is compared and **a mismatch means the content differs rather
than the extractors differing**. Note §12.1.3.1: the extractors agree on
dropping literal angle brackets, so a digest match does not prove the note's
text survived intact — only that both shells lost the same bytes.
