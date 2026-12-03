/**
 * Turns `[[target]]` / `[[target|alias]]` text into `wikiLink` nodes. Shared
 * because both processes run it: main when it seeds or replaces a note's Y.Doc
 * from markdown (`prepareFragmentSeed`), so every device receives the node
 * without a desktop editor opening the note (#6673), and the renderer on every
 * change, for links typed in the editor and docs an older build seeded as text.
 * One implementation is what keeps opening a note a fixed point: the editor
 * finds nothing main has not already promoted.
 */
/* oxlint-disable typescript/no-explicit-any */

import type { Block } from '@blocknote/core'
import { createWikiLinkInlineContent, hasWikiLinkMarks } from './wiki-link'

export const WIKI_LINK_PATTERN = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g

function createStyledText(
  text: string,
  styles: Record<string, boolean | string>
): { type: string; text: string; styles: Record<string, boolean | string> } {
  return { type: 'text', text, styles }
}

export function splitTextWithWikiLinks(
  text: string,
  styles?: Record<string, boolean | string>
): { segments: Array<string | Record<string, unknown>>; didChange: boolean } {
  const segments: Array<string | Record<string, unknown>> = []
  const pattern = new RegExp(WIKI_LINK_PATTERN)
  let didChange = false
  let lastIndex = 0
  let match: RegExpExecArray | null

  // #1439, the narrowing. A marked run promotes ONLY when the link is the whole
  // of it. `**[[A]]**` becomes a node carrying `bold`, which serializes back to
  // `**[[A]]**`; `~~Cancelled: [[A]]~~` does not promote at all and stays
  // literal text inside the strike run.
  //
  // Splitting a marked run is what makes the bytes unrepresentable: the node
  // emits its own `<s>`/`<strong>` wrapper, and BlockNote merges adjacent
  // identical marks across text runs but not across an element boundary. The
  // result is `~~Cancelled: ~~~~[[A]]~~`, which GFM cannot parse (a closing `~~`
  // may not follow whitespace) and which grows by four characters on every pass.
  // The cost of declining is one missing link chip inside a marked sentence;
  // the file, which is the thing the user owns, is left exactly as written.
  const wholeRunOnly = hasWikiLinkMarks(styles)

  while ((match = pattern.exec(text)) !== null) {
    const [full, rawTarget, rawAlias] = match
    const target = rawTarget?.trim()
    const alias = rawAlias?.trim() ?? ''

    if (!target) {
      continue
    }

    // `full.length === text.length` alone implies the match starts at 0, so
    // that is the whole test: does this link cover the entire styled run?
    if (wholeRunOnly && full.length !== text.length) {
      return { segments: [createStyledText(text, styles ?? {})], didChange: false }
    }

    if (match.index > lastIndex) {
      const before = text.slice(lastIndex, match.index)
      if (before) {
        segments.push(styles ? createStyledText(before, styles) : before)
      }
    }

    // The run's marks go WITH the link. A custom inline node has no `styles`
    // field in BlockNote's data model, so before #1439 they stopped here: the
    // surrounding text segments kept them, the link silently did not, and
    // `**[[A]]**` became `[[A]]` on disk the first time the note was opened.
    segments.push(createWikiLinkInlineContent(target, alias, styles))
    didChange = true
    lastIndex = match.index + full.length
  }

  if (!didChange) {
    return { segments: [styles ? createStyledText(text, styles) : text], didChange: false }
  }

  const trailing = text.slice(lastIndex)
  if (trailing) {
    segments.push(styles ? createStyledText(trailing, styles) : trailing)
  }

  return { segments, didChange: true }
}

export function normalizeInlineContent(content: string | Array<any>): {
  content: string | Array<any>
  didChange: boolean
} {
  if (typeof content === 'string') {
    const { segments, didChange } = splitTextWithWikiLinks(content)
    if (!didChange) return { content, didChange: false }
    return { content: segments, didChange: true }
  }

  if (!Array.isArray(content)) {
    return { content, didChange: false }
  }

  let didChange = false
  const next: Array<any> = []

  for (const item of content) {
    if (typeof item === 'string') {
      const { segments, didChange: itemChanged } = splitTextWithWikiLinks(item)
      if (itemChanged) {
        didChange = true
        next.push(...segments)
      } else {
        next.push(item)
      }
      continue
    }

    if (item?.type === 'text') {
      const styles = item.styles ?? {}
      const { segments, didChange: itemChanged } = splitTextWithWikiLinks(item.text ?? '', styles)
      if (itemChanged) {
        didChange = true
        next.push(...segments)
      } else {
        next.push(item)
      }
      continue
    }

    if (item?.type === 'wikiLink') {
      next.push(item)
      continue
    }

    next.push(item)
  }

  return { content: didChange ? next : content, didChange }
}

export function normalizeTableContent(tableContent: any): { content: any; didChange: boolean } {
  if (!tableContent?.rows) {
    return { content: tableContent, didChange: false }
  }

  let didChange = false
  const rows = tableContent.rows.map((row: any) => {
    let rowChanged = false
    const cells = row.cells.map((cell: any) => {
      if (Array.isArray(cell)) {
        const normalized = normalizeInlineContent(cell)
        if (normalized.didChange) {
          rowChanged = true
        }
        return normalized.content
      }

      if (cell?.type === 'tableCell') {
        const normalized = normalizeInlineContent(cell.content ?? '')
        if (normalized.didChange) {
          rowChanged = true
          return { ...cell, content: normalized.content }
        }
      }

      return cell
    })

    if (rowChanged) {
      didChange = true
      return { ...row, cells }
    }
    return row
  })

  if (!didChange) {
    return { content: tableContent, didChange: false }
  }

  return { content: { ...tableContent, rows }, didChange: true }
}

export interface NormalizeWikiLinksOptions {
  /**
   * The block holding the caret, left alone.
   *
   * Promotion is what makes a wiki link a chip, and normally that is exactly
   * right. It is wrong for the one block the user is editing IN: un-promoting a
   * chip (`wiki-link-edit-plugin.ts`) leaves real `[[…]]` text under the caret,
   * which this would promote straight back on the next keystroke — through a
   * whole-document `replaceBlocks`, under a caret, mid-word. Skipping the whole
   * block is coarser than skipping the run, and enough: leaving the block
   * promotes it, and so does the plugin the moment the caret leaves the run.
   */
  skipBlockId?: string
}

export function normalizeWikiLinks(
  blocks: Block[],
  options?: NormalizeWikiLinksOptions
): { blocks: Block[]; didChange: boolean } {
  const blockStr = JSON.stringify(blocks)
  if (!blockStr.includes('[[')) {
    return { blocks, didChange: false }
  }

  let didChange = false

  const nextBlocks = blocks.map((block) => {
    let blockChanged = false
    let nextBlock: Block = block

    // Children are still walked: a sibling block nested under the caret's block
    // is a different block, and its links promote as usual. The same holds for
    // a code block: its own text is literal, but a list indented under it is
    // not code, and skipping it left every link there as raw `[[…]]`.
    // `skipped` is false with no option: a block `parseNoteMarkdown` claims has
    // no id until the seed assigns them, and `undefined !== undefined` skipped
    // it, leaving every link in a seeded callout as text (#6673).
    const skipped = options?.skipBlockId !== undefined && block.id === options.skipBlockId
    if (block.content && block.type !== 'codeBlock' && !skipped) {
      if (typeof block.content === 'string' || Array.isArray(block.content)) {
        const normalized = normalizeInlineContent(block.content)
        if (normalized.didChange) {
          blockChanged = true
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Block.content is typed per block type; the normalizer returns the same content kind it was given
          nextBlock = { ...nextBlock, content: normalized.content } as Block
        }
      } else if (block.content.type === 'tableContent') {
        const normalized = normalizeTableContent(block.content)
        if (normalized.didChange) {
          blockChanged = true
          nextBlock = { ...nextBlock, content: normalized.content }
        }
      }
    }

    if (block.children?.length) {
      const normalizedChildren = normalizeWikiLinks(block.children, options)
      if (normalizedChildren.didChange) {
        blockChanged = true
        nextBlock = { ...nextBlock, children: normalizedChildren.blocks }
      }
    }

    if (blockChanged) {
      didChange = true
    }

    return blockChanged ? nextBlock : block
  })

  return { blocks: didChange ? nextBlocks : blocks, didChange }
}
