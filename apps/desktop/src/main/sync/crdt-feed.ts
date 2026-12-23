/**
 * Shared CRDT body-replace: swap an open note's editor body for new markdown.
 * Used by the vault watcher (external file edits) and template-apply.
 *
 * @module sync/crdt-feed
 */

import * as Y from 'yjs'
import { getCrdtProvider, ORIGIN_LOCAL } from './crdt-provider'
import { loadBlockNoteConverter } from './blocknote-converter-loader'
import { renderedSuggestionOffsets } from './writing-markdown'
import { replaceKeepingUnchangedBlocks } from './fragment-reconcile'
import { classifyMarkdownContent } from '@memry/shared/markdown-class'
import { getIndexDatabase } from '../database'
import { getNoteCacheById } from '@main/database/queries/notes'
import { createLogger } from '../lib/logger'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  anchorNewSuggestions,
  captureSuggestionRebind,
  suggestionLayout,
  readCriticMarkupMarksFromYDoc,
  type WritingFrontmatter
} from '@memry/shared'

const log = createLogger('CrdtFeed')

/**
 * The note's vault-relative path, so embed targets are rewritten relative to it
 * rather than as this machine's absolute paths. Unknown notes resolve to
 * undefined, which keeps the previous absolute-URL behaviour.
 */
function noteCachePath(noteId: string): string | undefined {
  try {
    return getNoteCacheById(getIndexDatabase(), noteId)?.path
  } catch {
    return undefined
  }
}

/**
 * Replace of a note's body inside its live Y.Doc. Blocks the markdown leaves
 * unchanged at the start and end keep their Yjs items; the rest is replaced
 * (`replaceKeepingUnchangedBlocks`). No-op (returns false) when the doc is not
 * open, the markdown is large-file class, or the markdown is unparseable.
 *
 * `writing` is the file's `writing` frontmatter, when the caller read the whole
 * file; without it the doc keeps its own alternative versions and overflow.
 */
export async function replaceNoteBodyInCrdt(
  noteId: string,
  markdown: string,
  writing?: WritingFrontmatter
): Promise<boolean> {
  const doc = getCrdtProvider().getDoc(noteId)
  return doc ? replaceDocBody(doc, noteId, markdown, writing) : false
}

/**
 * `replaceNoteBodyInCrdt` for a doc the caller holds. With `unlessChangedFrom`
 * (the fragment's `toJSON()` when the caller read the body), the replace
 * happens only if the fragment still holds exactly that, checked in the same
 * transaction, so a keystroke typed meanwhile is never overwritten.
 */
export async function replaceDocBody(
  doc: Y.Doc,
  noteId: string,
  markdown: string,
  writing?: WritingFrontmatter,
  unlessChangedFrom?: string
): Promise<boolean> {
  // The other markdown → Y.Doc door, alongside the seed in `crdt-provider`, and
  // the one a receiver walks through: an oversized note arriving over sync gets
  // written back to disk, the watcher sees that write and feeds the file
  // straight back in here. `markdownToBlocks` below is the parse that froze the
  // sending device, so the receiver must refuse it for the same reason.
  const classification = classifyMarkdownContent(markdown)
  if (classification.sizeClass === 'large-file') {
    log.warn('Refusing to replace a note body with large-file-class markdown', {
      noteId,
      reason: classification.reason,
      fileBytes: classification.fileBytes,
      largestBlockBytes: classification.largestBlockBytes
    })
    return false
  }

  // Shares its parse (task-block upgrade included) and both side-channel
  // writes with the initial markdown seed (markdownToYFragment), so an
  // external edit refreshes link-reference definitions/usages (#1909) and
  // CriticMarkup marks the same way a freshly seeded note does, instead of
  // leaving the previous body's copies in place (#1959).
  // Parsing yields. A mark removed while it runs is a resolution, not a
  // new suggestion authored by the file. A reused live ID stays generation-bound.
  const removed = new Set<string>()
  if (doc.share.has(CRITIC_MARKUP_MARKS_ARRAY)) {
    for (const mark of readCriticMarkupMarksFromYDoc(doc)) {
      if ('anchorStart' in mark) removed.add(mark.id)
    }
  }
  const converter = await loadBlockNoteConverter()
  const { prepareFragmentSeed, applyFragmentSideChannels, recordMarkdownSourceInYDoc } = converter
  const prepared = await prepareFragmentSeed(markdown, noteCachePath(noteId), writing)
  if (!prepared) return false
  // An open editor always holds at least one block, and its binding stops
  // following the doc once the fragment is emptied under it: every later feed
  // lands in the doc but never on screen, and the editor's stale empty body is
  // what it saves next. An empty body is BlockNote's empty document instead.
  if (prepared.blocks.length === 0) prepared.blocks = converter.emptyDocumentBlocks()
  // Built apart and then reconciled, so the blocks the edit left alone keep
  // their Yjs items and a peer's concurrent edit inside them (#5319).
  const next = new Y.Doc().getXmlFragment('prosemirror')
  if (!converter.blocksToYFragment(prepared.blocks, next)) return false

  const hasRetained = prepared.marks.some((mark) => removed.has(mark.id))
  let target = next
  if (hasRetained && (prepared.writingSentinels.size || prepared.definitions.length)) {
    // Match the live fragment after side channels consume writing sentinels.
    target = new Y.Doc().getXmlFragment('prosemirror')
    if (!converter.blocksToYFragment(prepared.blocks, target)) return false
    applyFragmentSideChannels(prepared, target)
  }
  const layout = hasRetained ? suggestionLayout(Y, target) : null
  const offsets =
    layout && !layout.matches(prepared.plainText)
      ? await renderedSuggestionOffsets(
          target,
          layout,
          prepared.plainText,
          converter.yDocToMarkdown
        )
      : undefined

  const fragment = doc.getXmlFragment('prosemirror')
  let replaced = false
  doc.transact((transaction) => {
    if (unlessChangedFrom !== undefined && fragment.toJSON() !== unlessChangedFrom) return
    if (removed.size) {
      for (const mark of readCriticMarkupMarksFromYDoc(doc)) removed.delete(mark.id)
      prepared.marks = prepared.marks.filter((mark) => !removed.has(mark.id))
    }
    const rebind = captureSuggestionRebind(
      Y,
      fragment,
      prepared.marks,
      anchorNewSuggestions(Y, target, prepared.plainText, offsets)
    )
    if (!rebind) {
      log.warn('Refusing a body replacement with an unproven suggestion range', { noteId })
      return
    }
    replaceKeepingUnchangedBlocks(fragment, next)
    applyFragmentSideChannels(prepared, fragment)
    rebind(transaction, anchorNewSuggestions(Y, fragment, prepared.plainText, offsets))
    replaced = true
  }, ORIGIN_LOCAL)
  if (!replaced) return false

  // The file's new bytes are the source from here on: whatever the write-back
  // does not change comes back spelled the way this edit spelled it (#1915).
  // Without the markers: a source still holding them would put a deleted
  // range's comments back on the next write.
  await recordMarkdownSourceInYDoc(doc, prepared.plainText, 'prosemirror')

  return true
}

/**
 * Replace a note's Y.Doc tag array to match a given tag list.
 * No-op (returns false) when the doc is not open.
 * Used after a FULL-mode template apply so the CRDT writeback (which treats
 * the Y.Doc tag array as authoritative) doesn't revert file tags.
 */
export function replaceNoteTagsInCrdt(noteId: string, tags: string[]): boolean {
  const doc = getCrdtProvider().getDoc(noteId)
  if (!doc) return false
  replaceDocTags(doc, tags)
  return true
}

/** `replaceNoteTagsInCrdt` for a doc the caller holds. */
export function replaceDocTags(doc: Y.Doc, tags: string[]): void {
  const tagArray = doc.getArray('tags')
  doc.transact(() => {
    tagArray.delete(0, tagArray.length)
    if (tags.length > 0) tagArray.push(tags)
  }, ORIGIN_LOCAL)
}
