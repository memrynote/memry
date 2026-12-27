/* oxlint-disable typescript/no-explicit-any */

import type { Block } from '@blocknote/core'
import { parseYoutubeEmbedLine, serializeYoutubeEmbed } from '@memry/editor-schema/blocks'
import { normalizeDateMentions, normalizeLinkMentions } from '@memry/editor-schema/inline'
import { findInlineTags } from '@memry/shared/inline-tags'
import { foldTag } from '@memry/shared/tag-fold'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { extractInlineTags, normalizeHashTags } from '../hash-tag'
import { normalizeInlineCheckboxes } from '../inline-checkbox-utils'
import type { HeadingInfo } from '../types'
import { extractHeadings, normalizeWikiLinks, WIKI_LINK_PATTERN } from '../wiki-link-utils'
import { normalizeYoutubeImages } from '../youtube-image-utils'

const HEADING_LEVELS: readonly HeadingInfo['level'][] = [1, 2, 3, 4, 5, 6]

interface SharedDocScan {
  needsWikiLinks: boolean
  needsLinkMentions: boolean
  needsInlineCheckboxes: boolean
  needsDateMentions: boolean
  needsYoutubeImages: boolean
  needsHashTags: boolean
  linkMentionUrls: Set<string>
  headings: HeadingInfo[]
  inlineTags: string[]
}

export interface SharedDocOpenParams {
  editor: any
  editingWikiLinkBlockId: () => string | undefined
  noteTags?: string[]
  tagColorMap?: Map<string, string>
  tagIconMap?: Map<string, string>
  wantHeadings: boolean
  wantInlineTags: boolean
}

export interface SharedDocOpenResult {
  headings: HeadingInfo[]
  inlineTags: string[]
  /** Present when the live ProseMirror doc was scanned directly; null for mock editors. */
  linkMentionUrls: Set<string> | null
}

function hasLinkMark(marks: readonly Mark[]): boolean {
  for (let i = 0; i < marks.length; i++) {
    if (marks[i].type.name === 'link') return true
  }
  return false
}

function sameNonLinkMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!a[i].eq(b[i])) return false
  }
  return true
}

export function isProseMirrorDoc(value: unknown): value is ProseMirrorNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'forEach' in value &&
    typeof value.forEach === 'function' &&
    'nodesBetween' in value &&
    typeof value.nodesBetween === 'function'
  )
}

export function getLiveDoc(editor: any): ProseMirrorNode | null {
  const doc: unknown = editor?._tiptapEditor?.state?.doc
  return isProseMirrorDoc(doc) ? doc : null
}

/**
 * Extracts outline headings directly from a live ProseMirror document without
 * converting the entire tree to BlockNote `Block[]`.
 */
export function extractHeadingsFromDoc(doc: ProseMirrorNode): HeadingInfo[] {
  return scanSharedDoc(doc, {
    checkHashTags: false,
    wantHeadings: true,
    wantInlineTags: false,
    scanTriggers: false
  }).headings
}

/**
 * Extracts inline `#tags` directly from a live ProseMirror document without
 * converting the entire tree to BlockNote `Block[]`.
 */
export function extractInlineTagsFromDoc(doc: ProseMirrorNode): string[] {
  return scanSharedDoc(doc, {
    checkHashTags: false,
    wantHeadings: false,
    wantInlineTags: true,
    scanTriggers: false
  }).inlineTags
}

/**
 * True when any non-code textblock overlapping `[from, to]` holds a raw
 * `[[target]]` run that `normalizeWikiLinks` could promote.
 */
export function rangeNeedsWikiLinkNormalization(
  doc: ProseMirrorNode,
  from: number,
  to: number
): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (node.type.name === 'codeBlock') return false
    if (node.isTextblock) {
      const text = node.textContent
      if (text.includes('[[') && text.includes(']]')) {
        WIKI_LINK_PATTERN.lastIndex = 0
        if (WIKI_LINK_PATTERN.test(text)) found = true
      }
      return false
    }
    return true
  })
  return found
}

/** Collects URLs of unhydrated `linkMention` chips overlapping `[from, to]`. */
export function collectUnhydratedLinkMentionUrlsInRange(
  doc: ProseMirrorNode,
  from: number,
  to: number
): Set<string> {
  const urls = new Set<string>()
  doc.nodesBetween(from, to, (node) => {
    if (node.type.name !== 'linkMention') return true
    const { url, favicon, siteName, title } = node.attrs as {
      url?: string
      favicon?: string
      siteName?: string
      title?: string
    }
    if (url && (!favicon || !siteName || !title)) urls.add(url)
    return false
  })
  return urls
}

/** True when any heading node overlaps `[from, to]`. */
export function rangeTouchesHeading(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (node.type.name === 'heading') {
      found = true
      return false
    }
    return !node.isTextblock
  })
  return found
}

/** True when any `hashTag` node or non-code text containing `#` overlaps `[from, to]`. */
export function rangeTouchesInlineTag(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (node.type.name === 'codeBlock') return false
    if (node.type.name === 'hashTag') {
      found = true
      return false
    }
    if (node.isText) {
      if (node.text?.includes('#')) found = true
      return false
    }
    return true
  })
  return found
}

/** True when any `wikiLink` node overlaps `[from, to]`. */
export function rangeTouchesWikiLink(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (node.type.name === 'wikiLink') {
      found = true
      return false
    }
    return true
  })
  return found
}

/** True when any `taskBlock` or `checkListItem` node overlaps `[from, to]`. */
export function rangeTouchesTaskOrChecklist(
  doc: ProseMirrorNode,
  from: number,
  to: number
): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (node.type.name === 'taskBlock' || node.type.name === 'checkListItem') {
      found = true
      return false
    }
    return !node.isTextblock
  })
  return found
}

/**
 * Single-pass scan over a live ProseMirror document on collaborative note open.
 *
 * Detects whether any legacy/unpromoted syntax is present, collects unhydrated
 * `linkMention` URLs, and extracts headings + inline `#tags` matching
 * `extractHeadings(editor.document)` and `extractInlineTags(editor.document)`
 * without converting the whole ProseMirror tree to BlockNote `Block[]`.
 */
export function scanSharedDoc(
  doc: ProseMirrorNode,
  options: {
    checkHashTags: boolean
    wantHeadings: boolean
    wantInlineTags: boolean
    scanTriggers?: boolean
  }
): SharedDocScan {
  const scanTriggers = options.scanTriggers ?? true
  const scan: SharedDocScan = {
    needsWikiLinks: false,
    needsLinkMentions: false,
    needsInlineCheckboxes: false,
    needsDateMentions: false,
    needsYoutubeImages: false,
    needsHashTags: false,
    linkMentionUrls: new Set<string>(),
    headings: [],
    inlineTags: []
  }

  let headingPosition = 0
  const tagsByKey = new Map<string, string>()

  const recordTagsFromText = (text: string): void => {
    if (!text.includes('#')) return
    for (const { tag } of findInlineTags(text)) {
      const key = foldTag(tag)
      if (!tagsByKey.has(key)) tagsByKey.set(key, tag)
    }
  }

  const scanTextForTriggers = (text: string, marks: readonly Mark[], inTable: boolean): void => {
    if (!scan.needsWikiLinks && text.includes('[[')) scan.needsWikiLinks = true
    if (!scan.needsLinkMentions && text.includes('((mention:')) scan.needsLinkMentions = true
    if (!scan.needsDateMentions && text.includes('((date:')) scan.needsDateMentions = true
    if (inTable && !scan.needsInlineCheckboxes && text.includes('[')) {
      scan.needsInlineCheckboxes = true
    }
    if (options.checkHashTags && !inTable && !scan.needsHashTags && marks.length === 0) {
      if (text.includes('#')) scan.needsHashTags = true
    }
  }

  const scanTableSubtree = (node: ProseMirrorNode): void => {
    node.forEach((child) => {
      if (child.isText) {
        if (child.text) scanTextForTriggers(child.text, child.marks, true)
        return
      }
      if (child.type.name === 'linkMention') {
        const { url, favicon, siteName, title } = child.attrs as {
          url?: string
          favicon?: string
          siteName?: string
          title?: string
        }
        if (url && (!favicon || !siteName || !title)) scan.linkMentionUrls.add(url)
        return
      }
      if (child.childCount > 0) scanTableSubtree(child)
    })
  }

  const scanInlineBlock = (
    blockId: string,
    contentNode: ProseMirrorNode,
    isHeading: boolean
  ): void => {
    let headingText = ''
    let inLinkRun = false
    let tagRunText = ''
    let tagRunMarks: readonly Mark[] | null = null

    const flushTagRun = (): void => {
      if (tagRunText) {
        recordTagsFromText(tagRunText)
        tagRunText = ''
      }
      tagRunMarks = null
    }

    contentNode.forEach((child) => {
      if (child.type.name === 'hardBreak') {
        if (isHeading && options.wantHeadings && !inLinkRun) headingText += '\n'
        if (options.wantInlineTags && !inLinkRun) {
          if (tagRunMarks === null) tagRunMarks = []
          tagRunText += '\n'
        }
        return
      }

      if (child.isText) {
        const text = child.text ?? ''
        if (scanTriggers && text) scanTextForTriggers(text, child.marks, false)
        const isLink = hasLinkMark(child.marks)
        if (isLink) {
          inLinkRun = true
          if (options.wantInlineTags) flushTagRun()
          return
        }
        inLinkRun = false
        if (isHeading && options.wantHeadings) headingText += text
        if (options.wantInlineTags) {
          if (tagRunMarks !== null && sameNonLinkMarks(tagRunMarks, child.marks)) {
            tagRunText += text
          } else {
            flushTagRun()
            tagRunMarks = child.marks
            tagRunText = text
          }
        }
        return
      }

      inLinkRun = false
      if (options.wantInlineTags) flushTagRun()

      if (child.type.name === 'hashTag') {
        if (options.wantInlineTags) {
          const tag = (child.attrs as { tag?: string }).tag
          if (tag) recordTagsFromText(`#${tag}`)
        }
        return
      }

      if (scanTriggers && child.type.name === 'linkMention') {
        const { url, favicon, siteName, title } = child.attrs as {
          url?: string
          favicon?: string
          siteName?: string
          title?: string
        }
        if (url && (!favicon || !siteName || !title)) scan.linkMentionUrls.add(url)
      }
    })

    if (options.wantInlineTags) flushTagRun()

    if (isHeading && options.wantHeadings) {
      const trimmed = headingText.trim()
      if (trimmed) {
        const rawLevel = (contentNode.attrs as { level?: number }).level
        const level = HEADING_LEVELS.find((candidate) => candidate === rawLevel) ?? 1
        scan.headings.push({
          id: blockId,
          text: trimmed,
          level,
          position: headingPosition * 40
        })
      }
      headingPosition++
    }
  }

  const walkContainer = (container: ProseMirrorNode, isTopLevel: boolean): void => {
    const blockId = (container.attrs as { id?: string }).id ?? ''
    const contentNode = container.firstChild
    const hasChildrenGroup = container.childCount > 1

    if (contentNode) {
      const typeName = contentNode.type.name
      if (typeName === 'table') {
        if (scanTriggers) scanTableSubtree(contentNode)
      } else if (typeName === 'image') {
        if (scanTriggers && isTopLevel && !hasChildrenGroup && !scan.needsYoutubeImages) {
          const { url, name, caption } = contentNode.attrs as {
            url?: string
            name?: string
            caption?: string
          }
          if (url && !caption && parseYoutubeEmbedLine(serializeYoutubeEmbed(url, name ?? ''))) {
            scan.needsYoutubeImages = true
          }
        }
      } else if (typeName !== 'codeBlock' && contentNode.isTextblock) {
        if (
          scanTriggers ||
          options.wantInlineTags ||
          (options.wantHeadings && typeName === 'heading')
        ) {
          scanInlineBlock(blockId, contentNode, typeName === 'heading')
        }
      }
    }

    for (let i = 1; i < container.childCount; i++) {
      walkGroup(container.child(i), false)
    }
  }

  const walkGroup = (node: ProseMirrorNode, isTopLevel: boolean): void => {
    node.forEach((child) => {
      const typeName = child.type.name
      if (typeName === 'blockContainer') {
        walkContainer(child, isTopLevel)
      } else if (typeName === 'blockGroup' || typeName === 'columnList' || typeName === 'column') {
        walkGroup(child, typeName === 'blockGroup' ? isTopLevel : false)
      }
    })
  }

  walkGroup(doc, true)
  if (options.wantInlineTags) {
    scan.inlineTags = Array.from(tagsByKey.values())
  }

  return scan
}

/**
 * Promote legacy inline/block tokens in a collaborative note on open, then
 * return the note's initial headings, inline tags, and unhydrated link-mention
 * URLs — reading `editor.document` zero times when nothing needs promotion and
 * at most once when promotion runs.
 */
export function prepareSharedDocOnOpen(params: SharedDocOpenParams): SharedDocOpenResult {
  const {
    editor,
    editingWikiLinkBlockId,
    noteTags,
    tagColorMap,
    tagIconMap,
    wantHeadings,
    wantInlineTags
  } = params
  const checkHashTags = Boolean(noteTags?.length && tagColorMap)
  const liveDoc = getLiveDoc(editor)

  if (liveDoc) {
    const scan = scanSharedDoc(liveDoc, { checkHashTags, wantHeadings, wantInlineTags })
    const anyPromotionNeeded =
      scan.needsWikiLinks ||
      scan.needsLinkMentions ||
      scan.needsInlineCheckboxes ||
      scan.needsDateMentions ||
      scan.needsYoutubeImages ||
      scan.needsHashTags

    if (!anyPromotionNeeded) {
      return {
        headings: scan.headings,
        inlineTags: scan.inlineTags,
        linkMentionUrls: scan.linkMentionUrls
      }
    }

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
    const initialBlocks = editor.document as Block[]
    let blocks = initialBlocks
    let didChange = false

    if (scan.needsWikiLinks) {
      const normalized = normalizeWikiLinks(blocks, { skipBlockId: editingWikiLinkBlockId() })
      if (normalized.didChange) {
        blocks = normalized.blocks
        didChange = true
      }
    }
    if (scan.needsLinkMentions) {
      const normalized = normalizeLinkMentions(blocks)
      if (normalized.didChange) {
        blocks = normalized.blocks
        didChange = true
      }
    }
    if (scan.needsInlineCheckboxes) {
      const normalized = normalizeInlineCheckboxes(blocks)
      if (normalized.didChange) {
        blocks = normalized.blocks
        didChange = true
      }
    }
    if (scan.needsDateMentions) {
      const normalized = normalizeDateMentions(blocks)
      if (normalized.didChange) {
        blocks = normalized.blocks
        didChange = true
      }
    }
    if (scan.needsYoutubeImages) {
      const normalized = normalizeYoutubeImages(blocks)
      if (normalized.didChange) {
        blocks = normalized.blocks
        didChange = true
      }
    }
    if (scan.needsHashTags && noteTags?.length && tagColorMap) {
      const tagSet = new Set(noteTags.map((tag) => foldTag(tag)))
      const normalized = normalizeHashTags(blocks, tagSet, tagColorMap, tagIconMap, {
        unmarkedRunsOnly: true
      })
      if (normalized.didChange) {
        blocks = normalized.blocks
        didChange = true
      }
    }

    if (didChange) {
      editor.replaceBlocks(initialBlocks, blocks)
      const updatedDoc = getLiveDoc(editor)
      if (updatedDoc) {
        const updatedScan = scanSharedDoc(updatedDoc, {
          checkHashTags: false,
          wantHeadings,
          wantInlineTags
        })
        return {
          headings: updatedScan.headings,
          inlineTags: updatedScan.inlineTags,
          linkMentionUrls: updatedScan.linkMentionUrls
        }
      }
    }

    return {
      headings: scan.headings,
      inlineTags: scan.inlineTags,
      linkMentionUrls: scan.linkMentionUrls
    }
  }

  // Fallback for mock editors without a ProseMirror `state.doc`: read
  // `editor.document` once and run all promotions in a single pass.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const initialBlocks = editor.document as Block[]
  let blocks = initialBlocks
  let didChange = false

  const wiki = normalizeWikiLinks(blocks, { skipBlockId: editingWikiLinkBlockId() })
  if (wiki.didChange) {
    blocks = wiki.blocks
    didChange = true
  }
  const mentions = normalizeLinkMentions(blocks)
  if (mentions.didChange) {
    blocks = mentions.blocks
    didChange = true
  }
  const checkboxes = normalizeInlineCheckboxes(blocks)
  if (checkboxes.didChange) {
    blocks = checkboxes.blocks
    didChange = true
  }
  const dates = normalizeDateMentions(blocks)
  if (dates.didChange) {
    blocks = dates.blocks
    didChange = true
  }
  const youtube = normalizeYoutubeImages(blocks)
  if (youtube.didChange) {
    blocks = youtube.blocks
    didChange = true
  }
  if (checkHashTags && noteTags?.length && tagColorMap) {
    const tagSet = new Set(noteTags.map((tag) => foldTag(tag)))
    const tags = normalizeHashTags(blocks, tagSet, tagColorMap, tagIconMap, {
      unmarkedRunsOnly: true
    })
    if (tags.didChange) {
      blocks = tags.blocks
      didChange = true
    }
  }

  if (didChange) {
    editor.replaceBlocks(initialBlocks, blocks)
  }

  return {
    headings: wantHeadings ? extractHeadings(blocks) : [],
    inlineTags: wantInlineTags ? extractInlineTags(blocks) : [],
    linkMentionUrls: null
  }
}
