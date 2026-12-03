import type { Block } from '@blocknote/core'
import { splitWikiTarget } from '@memry/shared/wiki-target'
import type { HeadingInfo } from './types'

// =============================================================================
// HEADING EXTRACTION
// =============================================================================

const HEADING_LEVELS: readonly HeadingInfo['level'][] = [1, 2, 3, 4, 5, 6]

export function extractHeadings(blocks: Block[]): HeadingInfo[] {
  const headings: HeadingInfo[] = []
  let position = 0

  function processBlock(block: Block): void {
    if (block.type === 'heading') {
      const level = HEADING_LEVELS.find((l) => l === block.props?.level) ?? 1
      const text = Array.isArray(block.content)
        ? block.content
            .map((item) => {
              if (typeof item === 'string') return item
              if (item && typeof item === 'object' && 'text' in item) return item.text
              return ''
            })
            .join('')
        : ''

      if (text.trim()) {
        headings.push({
          id: block.id,
          text: text.trim(),
          level,
          position: position * 40
        })
      }
      position++
    }

    if (block.children && Array.isArray(block.children)) {
      block.children.forEach((child) => processBlock(child))
    }
  }

  blocks.forEach((block) => processBlock(block))
  return headings
}

// =============================================================================
// WIKI LINK UTILITIES
// =============================================================================

export function splitWikiLinkQuery(query: string): { search: string; alias: string } {
  const [rawTarget, rawAlias] = query.split('|', 2)
  return {
    search: rawTarget?.trim() ?? '',
    alias: rawAlias?.trim() ?? ''
  }
}

export interface WikiLinkQueryParts {
  /** The whole target as typed, `#` and all — what the note list searches on. */
  search: string
  /** The note half of `note#heading`; equal to `search` when no `#` was typed. */
  note: string
  /** The heading half: `null` when no `#` was typed, `''` immediately after one. */
  heading: string | null
  alias: string
}

/**
 * `Note#Heading|alias` → its three parts.
 *
 * `#` binds tighter than `|` because that is the order the grammar reads in,
 * and `search` is kept alongside the split so the caller can fall back to it.
 * That fallback is not optional: `#` is legal in a note title, so `Sprint #4`
 * splits into note `Sprint` + heading `4`, and only an EXACT match on the note
 * half may switch the menu into heading mode — everything else keeps searching
 * titles for the raw string, exactly as before.
 */
export function parseWikiLinkQuery(query: string): WikiLinkQueryParts {
  const { search, alias } = splitWikiLinkQuery(query)
  const { note, heading } = splitWikiTarget(search)
  return { search, note, heading, alias }
}

/**
 * Whether an alias is one the heading picker wrote rather than one a person did.
 *
 * The two are indistinguishable on disk — the alias is the ONLY channel a
 * display name survives a markdown round trip in, so a heading link's label and
 * a hand-written one are the same bytes. The test is therefore structural: an
 * alias that is exactly its own target's heading text is derived, and follows
 * the heading when the link is retargeted. Anything else is the user's words.
 */
export function isDerivedAlias(target: string, alias: string): boolean {
  if (!alias) return false
  const { heading } = splitWikiTarget(target)
  return heading !== null && heading === alias
}

export interface WikiLinkAliasItem {
  type: string
  /** Heading rows: the heading text, which is also the row's label. */
  title: string
  alias?: string
}

/**
 * The display name a picked suggestion should carry, highest priority first:
 *
 * 1. What was typed after `|` in the query — the user just wrote it.
 * 2. The alias already sitting in the raw `[[…]]` run, when it is not derived.
 *    That is where an edited chip's own label lives, and where "link this
 *    selection" parks the selected text; neither reaches the query, because the
 *    caret sits before the `|`.
 * 3. A heading row labels itself with its heading text, so `[[A#B]]` reads `B`
 *    rather than `A#B` (#1563 D2). Note rows deliberately do NOT: their target
 *    may legitimately BE a title carrying a `#` (`Sprint #4`), and nothing here
 *    can tell those apart — which is also why this is decided when the link is
 *    written and never derived at render time.
 */
export function pickAlias(
  item: WikiLinkAliasItem,
  run: { target: string; alias: string } | null
): string {
  const typed = item.alias?.trim()
  if (typed) return typed

  if (run) {
    const carried = run.alias.trim()
    if (carried && !isDerivedAlias(run.target, carried)) return carried
  }

  return item.type === 'heading' ? item.title : ''
}

// =============================================================================
// MARKDOWN UTILITIES
// =============================================================================

/**
 * Prepare a note body read from the vault for the renderer's parse, and as the
 * source the save diffs against.
 *
 * Line endings become `\n`. A file written on Windows ends its lines with
 * `\r\n`, and BlockNote's parser and the task-line scanners split on `\n` only,
 * so every line kept a trailing `\r` and lists, numbered lists and code fences
 * rendered as literal `- item` text. Main's seed does the same
 * (`withLfLineEndings`), and the write-back puts the file's own line endings
 * back (`serializeParsedMarkdownNote`).
 *
 * A backslash hard break outside fenced code becomes a plain line break.
 */
export function normalizeLoadedMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const normalized: string[] = []
  let inCodeBlock = false

  for (const lineBody of lines) {
    const trimmed = lineBody.trimStart()
    const isFence = trimmed.startsWith('```') || trimmed.startsWith('~~~')

    if (isFence) {
      inCodeBlock = !inCodeBlock
      normalized.push(lineBody)
      continue
    }

    if (!inCodeBlock) {
      const match = lineBody.match(/(\\+)$/)
      if (match && match[1].length % 2 === 1) {
        const nextLine = lineBody.slice(0, -1)
        if (nextLine.trim() === '') {
          continue
        }
        normalized.push(nextLine)
        continue
      }
    }

    normalized.push(lineBody)
  }

  return normalized.join('\n')
}
