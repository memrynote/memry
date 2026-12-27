/* oxlint-disable typescript/no-explicit-any */

import { foldTag } from '@memry/shared/tag-fold'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { removeAndInsertBlocks, type Block, type PartialBlock } from '@blocknote/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { ySyncPluginKey, yUndoPluginKey } from 'y-prosemirror'
import type * as Y from 'yjs'
import { extractHeadings, normalizeWikiLinks, normalizeLoadedMarkdown } from '../wiki-link-utils'
import { normalizeHashTags, extractInlineTags } from '../hash-tag'
import { normalizeNoteBlocks } from '../normalize-note-blocks'
import {
  expandToBlockContainers,
  getTransactionChangedRange,
  isFullDocRange,
  type ChangedRange
} from '../pm-changed-range'
import {
  collectUnhydratedLinkMentionUrlsInRange,
  extractHeadingsFromDoc,
  extractInlineTagsFromDoc,
  getLiveDoc,
  isProseMirrorDoc,
  prepareSharedDocOnOpen,
  rangeNeedsWikiLinkNormalization,
  rangeTouchesHeading,
  rangeTouchesInlineTag
} from './shared-doc-open'
import {
  parseMarkdownPreservingBlanks,
  sanitizeBlockIds,
  serializeBlocksPreservingBlanks
} from '../markdown-utils'
import { recordLoadedMarkdownSource, serializeMarkdownPreservingSource } from '../markdown-source'
import { hydrateLinkMentions } from './link-mention-hydration'
import type { HeadingInfo, InlineTagsOrigin } from '../types'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { isEditingWikiLinkText } from '../wiki-link-edit-plugin'
import { activeNoteEditors, getActiveNoteEditor } from './active-note-editor-registry'

export { getActiveNoteEditor }

const log = createLogger('Hook:EditorSync')

/**
 * The block to exempt from wiki-link promotion, or undefined when there is none.
 *
 * Narrow on purpose: ONLY while the caret sits inside a raw `[[…]]` run that the
 * user is editing (`wiki-link-edit-plugin.ts`). Exempting the caret's block
 * unconditionally would also stop a hand-typed `[[Note]]` from becoming a chip
 * until the caret left the block — that promotion is immediate today and there
 * is no reason for this to change it.
 *
 * Every lookup is defensive. BlockNote throws rather than returning null when the
 * selection is not in a block with content (an image block, a fresh editor), and
 * a normalization pass is not the place to care.
 */
function editingWikiLinkBlockId(editor: any): string | undefined {
  const state = editor?._tiptapEditor?.state
  if (!state || !isEditingWikiLinkText(state)) return undefined
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the any-typed editor's block ids are strings
    return editor.getTextCursorPosition?.()?.block?.id as string | undefined
  } catch {
    return undefined
  }
}

/**
 * True when the change being handled was dispatched BY y-prosemirror: a remote
 * update, the IPC handshake, or a Yjs undo/redo rendered into the editor.
 *
 * y-prosemirror renders those inside its binding mutex, and BlockNote's
 * `onChange` fires synchronously from that same dispatch. Anything the handler
 * writes back from there reaches ProseMirror but NOT the Y.Doc: the binding's
 * view update sees the mutex held and skips `_prosemirrorChanged`. The editor
 * shows the result, the shared doc never gets it, and the next Y change
 * re-renders the paragraph from the doc — which still holds the old text.
 */
function isYSyncRender(editor: any): boolean {
  const state = editor?._tiptapEditor?.state
  if (!state) return false
  return ySyncPluginKey.getState(state)?.isChangeOrigin === true
}

/**
 * Promote `[[…]]` that reached the editor through Yjs rather than a keystroke.
 *
 * Run after the y-prosemirror render has returned (see `isYSyncRender`), so the
 * write lands in the Y.Doc and every later render keeps the chip. Kept off the
 * undo stack: the user did not type this text, so Cmd+Z must undo their last
 * edit, not turn a link they never touched back into brackets.
 */
function promoteSyncedWikiLinks(editor: any): void {
  if (editor?._tiptapEditor?.isDestroyed) return
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const normalized = normalizeWikiLinks(editor.document as Block[], {
    skipBlockId: editingWikiLinkBlockId(editor)
  })
  if (!normalized.didChange) return

  editor.transact((tr: any) => {
    tr.setMeta('addToHistory', false)
    editor.replaceBlocks(editor.document, normalized.blocks)
  })
}

function replaceInitialBlocksWithoutHistory(editor: any, blocks: PartialBlock[]): void {
  if (typeof editor.transact !== 'function') {
    editor.replaceBlocks(editor.document, blocks)
    return
  }

  editor.transact((tr: any) => {
    tr.setMeta?.('addToHistory', false)
    return removeAndInsertBlocks(
      tr,
      editor.document,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the preview editor's block parameter type is the default schema; the diff blocks are valid members
      blocks as Parameters<typeof removeAndInsertBlocks>[2]
    )
  })
}

function clearYjsUndoHistory(editor: any): void {
  const state = editor?._tiptapEditor?.state
  if (!state) return

  const undoManager = yUndoPluginKey.getState(state)?.undoManager
  undoManager?.clear?.(true, true)
  undoManager?.stopCapturing?.()
}

export async function extractMarkdownFromActiveEditor(noteId?: string): Promise<string | null> {
  if (!noteId) return null

  const editor = activeNoteEditors.get(noteId)
  if (!editor) return null

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  return serializeBlocksPreservingBlanks(editor, editor.document as Block[])
}

/**
 * Insert inline content at the selection of the editor open for `noteId`.
 * False when no editor holds the note, so the caller can say so instead of
 * writing the file under an editor that would overwrite it.
 */
export function insertInlineContentInActiveEditor(noteId: string, content: unknown[]): boolean {
  if (!activeNoteEditors.has(noteId)) return false

  activeNoteEditors.get(noteId).insertInlineContent(content, { updateSelection: true })
  return true
}

interface EditorSyncParams {
  editor: any
  noteId?: string
  /** Vault-relative path of the note, so embed targets resolve relative to it. */
  notePath?: string
  initialContent?: Block[] | string
  contentType?: 'html' | 'markdown' | 'blocks'
  yjsFragment?: Y.XmlFragment
  /**
   * Bumped by the owner when `initialContent` was replaced by an edit that did
   * NOT come from this editor (device sync, an on-disk edit, an agent write).
   * The editor is an uncontrolled component, so without this the content only
   * loads once per instance and the owner has to remount the whole editor.
   */
  externalContentRevision?: number
  isRemoteUpdateRef?: React.RefObject<boolean>
  noteTags?: string[]
  tagColorMap?: Map<string, string>
  tagIconMap?: Map<string, string>
  onContentChange?: (blocks: Block[]) => void
  onMarkdownChange?: (markdown: string) => void
  /**
   * With a live Y.Doc the doc owns the body and no markdown save runs. This still hears the
   * editor's text, debounced, so the review marks the window owns follow it (#4425). `local`:
   * no remote change came in since the last delivery, so the change is this editor's own.
   */
  onLiveMarkdownChange?: (markdown: string, local: boolean) => void
  /**
   * Optional predicate gating `onLiveMarkdownChange` serialization so notes with
   * zero review marks avoid full-document markdown serialization after every keystroke.
   */
  shouldFollowLiveMarkdown?: () => boolean
  /**
   * Called on a local doc change when `shouldFollowLiveMarkdown` returns false so
   * the review controller can invalidate its undo stack without serializing markdown.
   */
  onSkippedLiveMarkdownChange?: () => void
  onHeadingsChange?: (headings: HeadingInfo[]) => void
  /**
   * Reports the inline `#tags` in the body. `origin` separates the tag set the
   * note was OPENED with (`'load'`) from one the user just typed (`'edit'`):
   * opening a note must not modify it, so the load report is a baseline to diff
   * against and never something to persist (#1454).
   */
  onInlineTagsChange?: (tags: string[], origin: InlineTagsOrigin) => void
}

interface EditorSyncResult {
  handleChange: () => void
  /**
   * Run the debounced markdown save right now instead of waiting for its timer.
   * Used at teardown so an edit made inside the debounce window still persists
   * before the editor is destroyed. The markdown goes to `deliver` when given,
   * otherwise to `onMarkdownChange`; resolves once it has been handed over.
   */
  flushPendingMarkdown: (deliver?: (markdown: string) => void) => Promise<void>
  /**
   * The editor's text as markdown now, serialized as `onLiveMarkdownChange` delivers it but
   * without its debounce, which trails the typing.
   */
  readMarkdown: () => Promise<string>
  isContentReadyRef: React.RefObject<boolean>
  prevInlineTagsRef: React.RefObject<string[]>
  lastNormalizedTagsRef: React.RefObject<string>
}

export function useEditorSync({
  editor,
  noteId,
  notePath,
  initialContent,
  contentType = 'html',
  yjsFragment,
  externalContentRevision,
  isRemoteUpdateRef,
  noteTags,
  tagColorMap,
  tagIconMap,
  onContentChange,
  onMarkdownChange,
  onLiveMarkdownChange,
  shouldFollowLiveMarkdown,
  onSkippedLiveMarkdownChange,
  onHeadingsChange,
  onInlineTagsChange
}: EditorSyncParams): EditorSyncResult {
  const loadedContentRevisionRef = useRef<number | null>(null)
  const isContentReadyRef = useRef(false)
  const prevInlineTagsRef = useRef<string[]>([])
  const lastNormalizedTagsRef = useRef<string>('')

  const markdownDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const headingsDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inlineTagsDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveSawRemoteRef = useRef(false)
  const shouldFollowLiveMarkdownRef = useRef(shouldFollowLiveMarkdown)
  // oxlint-disable-next-line react/refs -- latest-value ref so handleChange avoids re-binding when review marks flip
  shouldFollowLiveMarkdownRef.current = shouldFollowLiveMarkdown
  const onSkippedLiveMarkdownChangeRef = useRef(onSkippedLiveMarkdownChange)
  // oxlint-disable-next-line react/refs -- latest-value ref so handleChange avoids re-binding when review callbacks change
  onSkippedLiveMarkdownChangeRef.current = onSkippedLiveMarkdownChange
  const lastTransactionRef = useRef<{
    doc: ProseMirrorNode
    range: ChangedRange | null
  } | null>(null)
  const headingsDirtyRef = useRef(false)
  const inlineTagsDirtyRef = useRef(false)
  // The debounced markdown save, kept callable so teardown can run it early.
  const pendingMarkdownSaveRef = useRef<
    ((deliver?: (markdown: string) => void) => Promise<void>) | null
  >(null)
  // What the loaded markdown said, so a save gives the author's spelling back
  // wherever the document did not change (#1915). Null for anything that did
  // not load from markdown, or that the editor already spells the same way.
  const markdownSourceRef = useRef<string | null>(null)

  // Cleanup debounce timers on unmount
  useEffect(() => {
    return () => {
      if (markdownDebounceRef.current) clearTimeout(markdownDebounceRef.current)
      if (headingsDebounceRef.current) clearTimeout(headingsDebounceRef.current)
      if (inlineTagsDebounceRef.current) clearTimeout(inlineTagsDebounceRef.current)
      if (liveDebounceRef.current) clearTimeout(liveDebounceRef.current)
    }
  }, [])

  // Track changed ProseMirror ranges ahead of TipTap's `update` event so
  // `handleChange` and the debounced outline/tag extractors only inspect edited
  // blocks instead of converting all blocks via `editor.document`.
  useLayoutEffect(() => {
    const tiptap = editor?._tiptapEditor
    if (typeof tiptap?.on !== 'function' || typeof tiptap?.off !== 'function') return undefined

    const onTransaction = ({ transaction }: { transaction?: any }): void => {
      if (!transaction?.docChanged) return
      const oldDoc: unknown = transaction.docs?.[0]
      const newDoc: unknown = transaction.doc
      if (!isProseMirrorDoc(oldDoc) || !isProseMirrorDoc(newDoc)) {
        lastTransactionRef.current = null
        headingsDirtyRef.current = true
        inlineTagsDirtyRef.current = true
        return
      }
      const range = getTransactionChangedRange(transaction, oldDoc)
      lastTransactionRef.current = { doc: newDoc, range }
      if (!range || isFullDocRange(range, newDoc)) {
        headingsDirtyRef.current = true
        inlineTagsDirtyRef.current = true
        return
      }
      const oldBounds = expandToBlockContainers(oldDoc, range.oldFrom, range.oldTo)
      const newBounds = expandToBlockContainers(newDoc, range.newFrom, range.newTo)
      if (
        !headingsDirtyRef.current &&
        (rangeTouchesHeading(oldDoc, oldBounds.from, oldBounds.to) ||
          rangeTouchesHeading(newDoc, newBounds.from, newBounds.to))
      ) {
        headingsDirtyRef.current = true
      }
      if (
        !inlineTagsDirtyRef.current &&
        (rangeTouchesInlineTag(oldDoc, oldBounds.from, oldBounds.to) ||
          rangeTouchesInlineTag(newDoc, newBounds.from, newBounds.to))
      ) {
        inlineTagsDirtyRef.current = true
      }
    }

    tiptap.on('transaction', onTransaction)
    return () => {
      tiptap.off('transaction', onTransaction)
      lastTransactionRef.current = null
    }
  }, [editor])

  useEffect(() => {
    if (!noteId) return undefined

    activeNoteEditors.set(noteId, editor)
    return () => {
      if (activeNoteEditors.get(noteId) === editor) activeNoteEditors.delete(noteId)
    }
  }, [editor, noteId])

  // Parse content on initial mount (uncontrolled component pattern), and again
  // whenever the owner reports that `initialContent` was replaced from outside
  // this editor (`externalContentRevision`). Re-parsing in place is what lets
  // the owner keep one editor instance alive across external updates instead of
  // remounting a brand-new one.
  // Cancellation flag + cleanup return mark this as a synchronization effect
  // so the unnecessary-effect lints recognize it as legitimate.
  useEffect(() => {
    const revision = externalContentRevision ?? 0
    if (loadedContentRevisionRef.current === revision) {
      return undefined
    }
    const isExternalReload = loadedContentRevisionRef.current !== null
    loadedContentRevisionRef.current = revision

    let cancelled = false

    /**
     * Report the tag set the note was opened with as the baseline for later
     * edits, without asking anyone to persist it. Opening a note must not
     * modify it (#1454), and every hash tag in the body reads as "new" until
     * this baseline exists.
     */
    const reportLoadedInlineTags = (): void => {
      if (!onInlineTagsChange) return
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
      const tags = extractInlineTags(editor.document as Block[])
      prevInlineTagsRef.current = tags
      onInlineTagsChange(tags, 'load')
    }

    // Collaboration owns the document: the main process feeds an external edit
    // into the shared Y.Doc (`feedExternalEditToCrdt`), the IPC provider applies
    // it here, and y-prosemirror merges it into this editor in place. Replacing
    // the blocks from `initialContent` would clobber that merge — including any
    // edit the user is making concurrently.
    if (isExternalReload && yjsFragment) {
      return undefined
    }

    if (yjsFragment) {
      // Single-pass scan + promotion before history is cleared, so opening a
      // note never leaves an undoable step and never converts `editor.document`
      // 7-8 times in a row.
      const opened = prepareSharedDocOnOpen({
        editor,
        editingWikiLinkBlockId: () => editingWikiLinkBlockId(editor),
        noteTags,
        tagColorMap,
        tagIconMap,
        wantHeadings: Boolean(onHeadingsChange),
        wantInlineTags: Boolean(onInlineTagsChange)
      })
      if (noteTags?.length && tagColorMap) {
        lastNormalizedTagsRef.current = noteTags.toSorted().join(',')
      }
      clearYjsUndoHistory(editor)
      hydrateLinkMentions(editor, yjsFragment.doc, opened.linkMentionUrls)
      isContentReadyRef.current = true
      if (onHeadingsChange && !cancelled) {
        onHeadingsChange(opened.headings)
      }
      if (onInlineTagsChange && !cancelled) {
        prevInlineTagsRef.current = opened.inlineTags
        onInlineTagsChange(opened.inlineTags, 'load')
      }
      return () => {
        cancelled = true
      }
    }

    async function loadContent(): Promise<void> {
      let loadedSuccessfully = false
      markdownSourceRef.current = null
      try {
        if (typeof initialContent === 'string' && initialContent.trim()) {
          try {
            let content = initialContent

            if (contentType === 'markdown') {
              content = normalizeLoadedMarkdown(content)
            }

            let blocks
            if (contentType === 'markdown') {
              blocks = await parseMarkdownPreservingBlanks(editor, content, notePath)
            } else {
              blocks = await editor.tryParseHTMLToBlocks(content)
            }

            let normalizedBlocks = normalizeNoteBlocks(
              blocks,
              contentType === 'markdown' ? content : null
            )

            if (noteTags?.length && tagColorMap) {
              const tagSet = new Set(noteTags.map((t) => foldTag(t)))
              const hashNormalized = normalizeHashTags(
                normalizedBlocks,
                tagSet,
                tagColorMap,
                tagIconMap
              )
              normalizedBlocks = hashNormalized.blocks
              lastNormalizedTagsRef.current = noteTags.toSorted().join(',')
            }

            normalizedBlocks = sanitizeBlockIds(normalizedBlocks)
            replaceInitialBlocksWithoutHistory(editor, normalizedBlocks)
            hydrateLinkMentions(editor, null)
            if (contentType === 'markdown') {
              markdownSourceRef.current = await recordLoadedMarkdownSource(editor, content)
            }
            loadedSuccessfully = true
          } catch (error) {
            // The user sees a blank/stale editor and thinks the note is gone.
            log.error(`Failed to parse ${contentType} content`, error)
            trackRendererError('editor_content_parse', error)
          }
        } else if (Array.isArray(initialContent) && initialContent.length > 0) {
          let normalizedBlocks = normalizeNoteBlocks(initialContent, null)

          if (noteTags?.length && tagColorMap) {
            const tagSet = new Set(noteTags.map((t) => foldTag(t)))
            const hashNormalized = normalizeHashTags(
              normalizedBlocks,
              tagSet,
              tagColorMap,
              tagIconMap
            )
            normalizedBlocks = hashNormalized.blocks
            lastNormalizedTagsRef.current = noteTags.toSorted().join(',')
          }

          normalizedBlocks = sanitizeBlockIds(normalizedBlocks)
          replaceInitialBlocksWithoutHistory(editor, normalizedBlocks)
          hydrateLinkMentions(editor, null)
          loadedSuccessfully = true
        } else {
          // An outside edit that emptied the body (a tag template's Undo, a file
          // cleared on disk) empties the editor too. A note that opens empty
          // already shows an empty editor.
          if (isExternalReload && initialContent !== undefined) {
            replaceInitialBlocksWithoutHistory(editor, [{ type: 'paragraph' }])
            // The empty paragraph serializes to blank lines; the reload's change must save
            // back the file's own bytes, or the note page takes it for typing.
            if (contentType === 'markdown') {
              markdownSourceRef.current = typeof initialContent === 'string' ? initialContent : ''
            }
          }
          loadedSuccessfully = true
        }
      } finally {
        if (loadedSuccessfully) {
          isContentReadyRef.current = true
        }
        if (!cancelled && loadedSuccessfully) {
          if (onHeadingsChange) {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
            const headings = extractHeadings(editor.document as Block[])
            onHeadingsChange(headings)
          }
          reportLoadedInlineTags()
        }
      }
    }
    void loadContent()
    return () => {
      cancelled = true
    }
    // oxlint-disable-next-line react/exhaustive-deps
  }, [editor, externalContentRevision])

  // Debounced change handler
  const handleChange = useCallback(() => {
    const liveDoc = getLiveDoc(editor)
    const lastTx =
      liveDoc && lastTransactionRef.current?.doc === liveDoc ? lastTransactionRef.current : null
    const localRange =
      liveDoc && lastTx?.range && !isFullDocRange(lastTx.range, liveDoc) ? lastTx.range : null
    const localBounds =
      liveDoc && localRange
        ? expandToBlockContainers(liveDoc, localRange.newFrom, localRange.newTo)
        : null

    let blocks: Block[] | null = null
    const getBlocks = (): Block[] => {
      if (blocks === null) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
        blocks = editor.document as Block[]
      }
      return blocks
    }

    // Only convert `editor.document` and run `normalizeWikiLinks` when raw
    // `[[…]]` syntax actually appears in the changed block(s) (or on mock editors).
    const needsWikiCheck = liveDoc
      ? localBounds
        ? rangeNeedsWikiLinkNormalization(liveDoc, localBounds.from, localBounds.to)
        : rangeNeedsWikiLinkNormalization(liveDoc, 0, liveDoc.content.size)
      : true

    if (needsWikiCheck) {
      // The block under the caret is exempt from wiki-link promotion while the
      // user is editing a link's raw `[[…]]` text — see `wiki-link-edit-plugin.ts`
      // and `NormalizeWikiLinksOptions`.
      const normalized = normalizeWikiLinks(getBlocks(), {
        skipBlockId: editingWikiLinkBlockId(editor)
      })
      if (normalized.didChange) {
        // Inside a y-prosemirror render the write would be swallowed (see
        // `isYSyncRender`), so it waits until that render has returned. The
        // promotion's own change event runs the rest of this handler.
        if (isYSyncRender(editor)) {
          queueMicrotask(() => promoteSyncedWikiLinks(editor))
          return
        }
        editor.replaceBlocks(editor.document, normalized.blocks)
        return
      }
    }

    if (liveDoc && localBounds) {
      const urls = collectUnhydratedLinkMentionUrlsInRange(
        liveDoc,
        localBounds.from,
        localBounds.to
      )
      if (urls.size > 0) hydrateLinkMentions(editor, yjsFragment?.doc ?? null, urls)
    } else {
      hydrateLinkMentions(editor, yjsFragment?.doc ?? null)
    }

    if (onContentChange) {
      onContentChange(getBlocks())
    }

    if (yjsFragment && onLiveMarkdownChange && isContentReadyRef.current) {
      if (shouldFollowLiveMarkdownRef.current?.() ?? true) {
        if (isRemoteUpdateRef?.current) liveSawRemoteRef.current = true
        if (liveDebounceRef.current) clearTimeout(liveDebounceRef.current)
        liveDebounceRef.current = setTimeout(() => {
          liveDebounceRef.current = null
          const local = !liveSawRemoteRef.current
          liveSawRemoteRef.current = false
          void serializeMarkdownPreservingSource(
            editor,
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
            editor.document as Block[],
            markdownSourceRef.current,
            notePath
          ).then(
            (markdown) => onLiveMarkdownChange(markdown, local),
            (error: unknown) => log.error('Failed to convert blocks to markdown', error)
          )
        }, 150)
      } else if (!isRemoteUpdateRef?.current) {
        onSkippedLiveMarkdownChangeRef.current?.()
      }
    }

    if (isRemoteUpdateRef?.current) return

    // When Yjs collaboration is active, the main-process CRDT doc owns body
    // persistence and writes merged markdown back to disk. Avoid racing that
    // writeback with a separate renderer-triggered markdown save.
    if (!yjsFragment && onMarkdownChange && isContentReadyRef.current) {
      if (markdownDebounceRef.current) {
        clearTimeout(markdownDebounceRef.current)
      }
      const save = async (
        deliver: (markdown: string) => void = onMarkdownChange
      ): Promise<void> => {
        pendingMarkdownSaveRef.current = null
        try {
          const markdown = await serializeMarkdownPreservingSource(
            editor,
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
            editor.document as Block[],
            markdownSourceRef.current,
            notePath
          )

          deliver(markdown)
        } catch (error) {
          // The debounced save silently stops while the user keeps typing.
          log.error('Failed to convert blocks to markdown', error)
          trackRendererError('editor_serialize_save', error)
        }
      }
      pendingMarkdownSaveRef.current = save
      markdownDebounceRef.current = setTimeout(() => {
        markdownDebounceRef.current = null
        void save()
      }, 150)
    }

    if (onHeadingsChange && (!liveDoc || !lastTx || headingsDirtyRef.current)) {
      if (headingsDebounceRef.current) {
        clearTimeout(headingsDebounceRef.current)
      }
      headingsDebounceRef.current = setTimeout(() => {
        headingsDebounceRef.current = null
        headingsDirtyRef.current = false
        const currentDoc = getLiveDoc(editor)
        const headings = currentDoc
          ? extractHeadingsFromDoc(currentDoc)
          : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
            extractHeadings(editor.document as Block[])
        onHeadingsChange(headings)
      }, 200)
    }

    if (onInlineTagsChange && (!liveDoc || !lastTx || inlineTagsDirtyRef.current)) {
      if (inlineTagsDebounceRef.current) clearTimeout(inlineTagsDebounceRef.current)
      inlineTagsDebounceRef.current = setTimeout(() => {
        inlineTagsDebounceRef.current = null
        inlineTagsDirtyRef.current = false
        const currentDoc = getLiveDoc(editor)
        const tags = currentDoc
          ? extractInlineTagsFromDoc(currentDoc)
          : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
            extractInlineTags(editor.document as Block[])
        // oxlint-disable-next-line unicorn/no-array-sort -- in-place on purpose: the sorted `tags` array is what prevInlineTagsRef stores and onInlineTagsChange receives
        const tagsKey = tags.sort().join(',')
        const prevKey = prevInlineTagsRef.current.toSorted().join(',')
        if (tagsKey !== prevKey) {
          prevInlineTagsRef.current = tags
          onInlineTagsChange(tags, 'edit')
        }
      }, 300)
    }
  }, [
    editor,
    onContentChange,
    isRemoteUpdateRef,
    yjsFragment,
    onMarkdownChange,
    onLiveMarkdownChange,
    notePath,
    onHeadingsChange,
    onInlineTagsChange
  ])

  // Teardown hook: run the debounced save now. The unmount cleanup above only
  // clears the timer, so without this an edit made in the last 150ms before the
  // tab/journal date closed would never reach `onMarkdownChange`.
  const flushPendingMarkdown = useCallback(
    async (deliver?: (markdown: string) => void): Promise<void> => {
      if (markdownDebounceRef.current) {
        clearTimeout(markdownDebounceRef.current)
        markdownDebounceRef.current = null
      }
      await pendingMarkdownSaveRef.current?.(deliver)
    },
    []
  )

  const readMarkdown = useCallback(
    () =>
      serializeMarkdownPreservingSource(
        editor,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
        editor.document as Block[],
        markdownSourceRef.current,
        notePath
      ),
    [editor, notePath]
  )

  return {
    handleChange,
    flushPendingMarkdown,
    readMarkdown,
    isContentReadyRef,
    prevInlineTagsRef,
    lastNormalizedTagsRef
  }
}
