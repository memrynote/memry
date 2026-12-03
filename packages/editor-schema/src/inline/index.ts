import type { InlineContentSpec } from '@blocknote/core'
import { assertSpecKeysMatchNodeTypes } from '../spec-keys'
import type { linkMentionConfig } from './link-mention'
import type { wikiLinkConfig } from './wiki-link'
import type { hashTagConfig } from './hash-tag'
import type { dateMentionConfig } from './date-mention'
import type { inlineImageConfig } from './inline-image'
import type { inlineCheckboxConfig } from './inline-checkbox'
import type { htmlCommentConfig } from './html-comment'
import { serializeThroughExternalHTML } from './table-cell-serialization'

export * from './table-cell-serialization'
export * from './token-masking'
export * from './wiki-link'
export {
  WIKI_LINK_PATTERN,
  normalizeWikiLinks,
  splitTextWithWikiLinks,
  type NormalizeWikiLinksOptions
} from './wiki-link-normalize'
export * from './link-mention'
export * from './link-mention-normalize'
export * from './hash-tag'
export * from './date-mention'
export * from './date-mention-normalize'
export * from './inline-image'
export * from './inline-checkbox'
export * from './html-comment'
export { linkDestination, withLinkDestination } from './link-destinations'

/**
 * The specs each process supplies for itself. The config and the serialization
 * half still come from here (via `createHashTagSpec` / `createDateMentionSpec`,
 * or `WikiLink` / `WikiLinkSerializationOnly`), so only presentation and
 * HTML-paste behaviour differ.
 *
 * Every one of the seven is listed. None can be "shared whole": BlockNote
 * serializes inline content inside a TABLE through `render`, so the editor's
 * rich implementation reaching the main process rewrites that cell's markdown.
 */
export interface MemryInlineSpecs {
  hashTag: InlineContentSpec<typeof hashTagConfig>
  dateMention: InlineContentSpec<typeof dateMentionConfig>
  /**
   * `WikiLink` in the editor, `WikiLinkSerializationOnly` in main: the editor
   * spec's `parse` promotes any element whose whole text is `[[X]]`, which is
   * useful on paste and destructive in a markdown importer. Same node either
   * way — see wiki-link.ts.
   */
  wikiLink: InlineContentSpec<typeof wikiLinkConfig>
  /**
   * `LinkMention` in the editor, `LinkMentionSerializationOnly` in main. The
   * editor chip renders an `<a>`; in a table cell that `<a>` is what gets
   * serialized, turning the `((mention:…))` token into a plain markdown link
   * and dropping domain/title/favicon/siteName from disk.
   */
  linkMention: InlineContentSpec<typeof linkMentionConfig>
  /**
   * The picture inside a table cell (#1640). Portable config and serialization;
   * only the editor flavour resolves a note-relative `src` for display, which is
   * why the render half is still supplied per process.
   */
  inlineImage: InlineContentSpec<typeof inlineImageConfig>
  /**
   * The tickable box inside a table cell. Portable config and serialization;
   * only the editor flavour attaches the click handler that flips it, which is
   * why the render half is still supplied per process.
   */
  inlineCheckbox: InlineContentSpec<typeof inlineCheckboxConfig>
  /**
   * An HTML comment kept in the document (AF-015). Portable config and
   * serialization; each surface supplies only the marker it shows.
   */
  htmlComment: InlineContentSpec<typeof htmlCommentConfig>
}

/**
 * Every custom inline node type Memry can put in a document, ready to spread
 * into `BlockNoteSchema.create`. Both processes build from this one list, so a
 * spec cannot exist on one side only.
 *
 * The keys below are the node names BlockNote will key its `inlineContentSchema`
 * by; each spec's `config.type` is the node name ProseMirror will build. They
 * are asserted equal here rather than assumed — see spec-keys.ts (#1455).
 *
 * Every spec is passed through `serializeThroughExternalHTML` on the way in.
 * Inside a TABLE CELL, BlockNote serializes an inline node through ProseMirror
 * rather than through its own exporter, so the rich render is what reaches the
 * vault file unless the node's `toDOM` is pointed at `toExternalHTML` — see
 * table-cell-serialization.ts (#1865). Doing it here rather than per spec is
 * what stops the next inline type from shipping with the same hole.
 */
export function createMemryInlineContentSpecs(specs: MemryInlineSpecs) {
  const registered = {
    wikiLink: serializeThroughExternalHTML(specs.wikiLink),
    linkMention: serializeThroughExternalHTML(specs.linkMention),
    hashTag: serializeThroughExternalHTML(specs.hashTag),
    dateMention: serializeThroughExternalHTML(specs.dateMention),
    inlineImage: serializeThroughExternalHTML(specs.inlineImage),
    inlineCheckbox: serializeThroughExternalHTML(specs.inlineCheckbox),
    htmlComment: serializeThroughExternalHTML(specs.htmlComment)
  }
  assertSpecKeysMatchNodeTypes('inlineContentSpecs (createMemryInlineContentSpecs)', registered)
  return registered
}

/** Node names of every custom inline spec — the parity gate reads this. */
export const MEMRY_INLINE_CONTENT_TYPES = [
  'wikiLink',
  'linkMention',
  'hashTag',
  'dateMention',
  'inlineImage',
  'inlineCheckbox',
  'htmlComment'
] as const
