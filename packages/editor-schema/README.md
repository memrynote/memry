# @memry/editor-schema

**A node spec that exists on one side only is a data-loss bug, not a rendering gap.**

The renderer and the main process build their BlockNote schema from this one
package. That symmetry is not cosmetic: main converts the shared Y.Doc through
y-prosemirror, whose answer to a node name its schema cannot build is to
**delete the element from the doc** — and that delete replicates to every
device. The same is true of an implementation that diverges: BlockNote
serializes inline content inside a table through `render`, so a server `render`
that is rich rewrites the vault file, and one that throws makes `yDocToMarkdown`
return `null` so the note stops writing back at all.

## Layout

| Path                                        | What lives there                                                 |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `src/schema.ts`                             | `createMemrySchema` — the one place a Memry schema is assembled  |
| `src/inline/`                               | inline node configs, their on-disk form, and the portable specs  |
| `src/blocks/configs`                        | block configs: type + propSchema + content, no presentation      |
| `src/blocks/markdown`                       | the bytes each custom block reaches the vault file as            |
| `src/note-markdown`                         | markdown to a note's blocks, the one pipeline both processes run |
| `src/blocks/server-specs` / `src/server.ts` | main's headless half — Node + jsdom, no React                    |

Presentation stays with each process (main has no React). Everything that
decides what reaches disk is shared.

## The canonical form of a wiki link

**In the CRDT it is a `wikiLink` NODE. On disk it is `[[target]]` TEXT.**

The two ends reach that agreement from opposite directions, which is why it has
to be stated rather than inferred:

- **Main's parser does not claim `[[X]]`.** `WikiLinkSerializationOnly`
  carries no `parse` rule: the editor's rule promotes any element whose whole
  text reads `[[X]]`, and in a markdown importer that swallows the `<li>`,
  `<blockquote>` or `<td>` around the link.
- **Main promotes after the parse.** `prepareFragmentSeed`
  (`blocknote-converter.ts`), the step both the first seed and every external
  edit go through, runs `normalizeWikiLinks` (`src/inline/wiki-link-normalize.ts`)
  over the parsed blocks. The node is in the doc every device receives, so a
  note written on disk reaches iOS as links without a desktop editor opening it,
  and two desktops never promote the same text into two nodes (#6673, the same
  reason as #3871 for mentions).
- **The renderer promotes with the same function.** `use-editor-sync.ts` runs it
  on open and on every change, for links typed in the editor and for docs an
  older build seeded as text. On a doc main seeded it finds nothing to do.
- **Write-back turns the node back into the same bytes** (`wikiLinkToText`).

So the round trip is a fixed point: a `wikiLink` node carries its target in
props, so `[[` never reappears in the document and the normalizer stops
matching. Opening a note does not modify it, which is both the user-visible
contract and what protects Obsidian fidelity. Code stays literal, and a marked
run promotes only when the link is the whole run (next section).

Do not give main a `parse` rule, and do not fork the normalizer: one function
on both sides is what keeps the editor's open a no-op. The convergence is gated
by test —
`electron-final:src/main/sync/note-open-byte-stability.test.ts` (five open →
write-back cycles per fixture, byte-identical, no write) and
`apps/desktop/src/renderer/src/components/note/content-area/wiki-link-collab-promotion.test.ts`
(a real editor on a real Y.Doc seeded with text promotes once and then stops).

### Where it does not hold: a wiki link that carries an inline mark

The fixed point above is true of an _unmarked_ link. A link carrying bold,
italic or strikethrough does not round-trip, because BlockNote's
`CustomInlineContentFromConfig` has no `styles` field — the promotion has
nowhere to put the mark, so it drops it. Measured on this branch, with the
promotion step removed as a control:

| on disk                      | after one open               | control (no promotion) |
| ---------------------------- | ---------------------------- | ---------------------- |
| `**[[Meeting]]**`            | `[[Meeting]]`                | unchanged              |
| `~~[[Meeting]]~~`            | `[[Meeting]]`                | unchanged              |
| `*[[A]]*`                    | `[[A]]`                      | unchanged              |
| `~~Cancelled: [[Meeting]]~~` | `~~Cancelled: ~~[[Meeting]]` | unchanged              |

The first three **delete the mark from the vault file**. The fourth is worse
than it looks: GFM requires a closing `~~` not be preceded by whitespace, so
`~~Cancelled: ~~` is strikethrough nowhere — the note ends up showing four
literal tildes. Bold survives the same shape only because the serializer emits
`&#x20;` entities around it; strike gets no such escape.

Each is a single rewrite, not unbounded growth, and each is stable afterwards.
Tracked as #1439. Until it is fixed, **"opening a note does not modify it" holds
for unmarked links only** — do not read the contract above more widely than
that.

### Display settings of a link that is alone on its line

`wikiLink` also carries `size` (`none` | `small` | `medium`), `cover` and
`preview` (#2845), additive props whose defaults are today's chip. They are not
in the `[[target]]` text. A paragraph whose only content is one `wikiLink`
writes a sidecar line before it, `<!-- link-card:{"size":"medium","cover":true,"preview":true} -->`,
through `@memry/shared/block-markers` like `<!-- align:center -->`: keys in the
order size, cover, preview, defaults omitted, no line at all when every setting
is default, so existing notes keep their bytes. On read the marker promotes a
sole `[[X]]` text run to the node and sets the
three props; a marker before any other paragraph, or one that fails validation,
is ignored. A link inside running text ignores the props. The grammar is in
`docs/protocol/12-note-body-format.md` §12.7.4, the code in
`packages/shared/src/link-card-marker.ts`.

## The gate

`src/schema-contract.test.ts` (`pnpm --filter @memry/editor-schema test`) checks
that every type in `MEMRY_BLOCK_TYPES` / `MEMRY_INLINE_CONTENT_TYPES` has a
server spec, that each spec's `propSchema` is the shared config's, and that
every server `render` emits exactly what its own `toExternalHTML` emits without
throwing. Case lists are derived from those exported arrays, so **a spec added
without a fixture fails the suite** rather than going untested.

Two companion gates live where the other halves do:

- `apps/desktop/src/renderer/src/components/note/content-area/editor-schema.test.ts`
  — renderer schema vs main schema: identical node-type key sets and identical
  per-type configs.
- `electron-final:src/main/sync/blocknote-converter.test.ts` — the real
  `yDocToMarkdown`: every custom type round-trips with the Y.Doc byte-unchanged,
  and the bytes match this package's own serializers.
