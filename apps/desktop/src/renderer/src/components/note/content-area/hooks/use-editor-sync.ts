/* oxlint-disable typescript/no-explicit-any */

import { foldTag } from '@memry/shared/tag-fold'
import { useCallback, useEffect, useRef } from 'react'
import { removeAndInsertBlocks, type Block, type PartialBlock } from '@blocknote/core'
import { ySyncPluginKey, yUndoPluginKey } from 'y-prosemirror'
import type * as Y from 'yjs'
import { extractHeadings, normalizeWikiLinks, normalizeLoadedMarkdown } from '../wiki-link-utils'
import { normalizeHashTags, extractInlineTags } from '../hash-tag'
import { normalizeNoteBlocks } from '../normalize-note-blocks'
import { normalizeInlineCheckboxes } from '../inline-checkbox-utils'
import { normalizeYoutubeImages } from '../youtube-image-utils'
import {
  parseMarkdownPreservingBlanks,
  sanitizeBlockIds,
  serializeBlocksPreservingBlanks
} from '../markdown-utils'
import { recordLoadedMarkdownSource, serializeMarkdownPreservingSource } from '../markdown-source'
import { normalizeDateMentions, normalizeLinkMentions } from '@memry/editor-schema/inline'
import { fetchLinkPreview, type UrlPreviewData } from '@/lib/url-metadata'
import type { HeadingInfo, InlineTagsOrigin } from '../types'
import { createLogger } from '@/lib/logger'
import { typingHoldOf } from '@/sync/typing-hold'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { isEditingWikiLinkText } from '../wiki-link-edit-plugin'

const log = createLogger('Hook:EditorSync')
const activeNoteEditors = new Map<string, any>()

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

/**
 * Promote the raw `[[…]]` text a collaborative document opens with (#1642).
 *
 * Main parses the vault file into the shared Y.Doc with a `wikiLink` spec that
 * has no `parse` rule, so `[[X]]` reaches the doc as plain TEXT — the renderer
 * is the only thing that promotes it (`wiki-link-collab-promotion.test.ts`).
 * The load effect below never did: it returns early for a collaborative
 * document, so `normalizeNoteBlocks` runs on the markdown path only. Promotion
 * on this path was left entirely to `handleChange`, which fires on a change
 * EVENT — in practice the transaction y-prosemirror dispatches when the shared
 * content reaches the editor, which is why opening a note usually does show
 * chips. But nothing guarantees that event: it has to land after BlockNote's
 * `onChange` subscriber is registered, and when it does not there is no second
 * chance, because a document that is merely READ never changes again. That is
 * the reported failure — a page of links that opens as plain, unclickable text
 * and stays that way until the user types into it.
 *
 * So the open path promotes for itself, and stops depending on the event.
 *
 * A NORMAL `replaceBlocks`, deliberately: this is a CRDT mutation like any
 * other, so y-prosemirror diffs it into the shared doc and it converges with
 * every other device. `replaceInitialBlocksWithoutHistory` must not be used
 * here — it removes and re-inserts the whole document, which on a shared doc is
 * one device overwriting another's body.
 *
 * Idempotent by construction: a promoted `wikiLink` node carries its target in
 * props, so `[[` never reappears and `normalizeWikiLinks` stops matching. A
 * second open writes no CRDT update at all, which is what keeps "opening a note
 * must not rewrite it" (#1434) true. Hash tags have their own promoter below,
 * `promoteHashTagsInSharedDoc`, because they need the note's tag list.
 */
function promoteWikiLinksInSharedDoc(editor: any): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const normalized = normalizeWikiLinks(editor.document as Block[], {
    skipBlockId: editingWikiLinkBlockId(editor)
  })
  if (!normalized.didChange) return

  editor.replaceBlocks(editor.document, normalized.blocks)
}

/**
 * Promote the raw `[ ]` text a collaborative document opens with.
 *
 * Exactly the same gap `promoteWikiLinksInSharedDoc` above closes, for the same
 * reason: `normalizeNoteBlocks` runs on the markdown path only, and the
 * collaborative path returns before it. Main parses the vault file into the
 * shared Y.Doc with an `inlineCheckbox` spec whose `parse` claims an
 * `<input type=checkbox>` — and there is never one, because GFM's task-list
 * syntax is list-item only, so `| [ ] task |` reaches the doc as plain TEXT.
 * The renderer is the only thing that can turn it back into a control.
 *
 * ON OPEN ONLY, deliberately — this is NOT added to `handleChange` the way wiki
 * links are. A bare `[ ]` with nothing after it is a cell a user may be
 * mid-way through typing, and promoting on every change would turn the third
 * keystroke of a literal `[ ]` into a checkbox under their cursor. The typing
 * gesture is owned by `inline-checkbox-plugin.ts`, which waits for the space
 * that completes the token; this pass only ever sees text that was already on
 * disk. An external edit that arrives later is promoted on the next open.
 *
 * Idempotent by construction: a promoted node leaves no `[ ]` text behind, so a
 * second open writes no CRDT update at all — which is what keeps "opening a
 * note must not rewrite it" (#1434) true. The bytes are unchanged either way,
 * since the node serializes back to the token it was promoted from.
 */
function promoteInlineCheckboxesInSharedDoc(editor: any): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const normalized = normalizeInlineCheckboxes(editor.document as Block[])
  if (!normalized.didChange) return

  editor.replaceBlocks(editor.document, normalized.blocks)
}

/**
 * Promote the raw `((date:…))` text a collaborative document opens with (#1845).
 *
 * The third instance of the gap above, and the one a user cannot read past.
 * Main parses the vault file into the shared Y.Doc with a `dateMention` spec
 * whose `parse` claims a `data-date-mention` element — markdown has none — so
 * the token reaches the doc as plain TEXT, and the renderer is the only thing
 * that can turn it back into a pill. The load effect returns before
 * `normalizeNoteBlocks` on this path, so nothing did: a note whose CRDT doc is
 * rebuilt from disk (a restart, a vault switch, a new device) opened showing a
 * two-hundred-character base64 run where the date had been. A reminder pill is
 * worse off than any other node here, because its text carries no readable
 * fallback at all.
 *
 * Byte-neutral for a well-formed token: the promoted node re-serializes to the
 * bytes it was promoted from, so a second open writes no CRDT update and
 * "opening a note must not rewrite it" (#1434) still holds. A token the parser
 * refuses is salvaged to a plain date instead, which does change the bytes —
 * once, on a note that was already unreadable.
 *
 * Main's seed builds the node itself now (#3871), so this only meets a doc
 * seeded by an older build.
 */
function promoteDateMentionsInSharedDoc(editor: any): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const normalized = normalizeDateMentions(editor.document as Block[])
  if (!normalized.didChange) return

  editor.replaceBlocks(editor.document, normalized.blocks)
}

/**
 * Promote the `((mention:…))` tokens a collaborative document opens with.
 *
 * The same gap the two promoters above close, and the one that made a saved
 * mention come back as literal text after a restart or a vault switch (#1844):
 * main seeds the shared doc straight from the vault file, where a mention is
 * plain text, and this path returns before `normalizeNoteBlocks` ever runs.
 *
 * Idempotent from the first open onwards — a promoted `linkMention` serializes
 * back to the token it was built from, so `((mention:` is gone from the
 * document and the second open matches nothing and writes no update. The one
 * exception is a token whose URL holds `_ * ! ~ '`, which older builds wrote
 * with those characters raw: promoting it rewrites the token in the closed
 * alphabet once, and every open after that is a no-op.
 *
 * The core's seed builds the node itself now (#3871), so this only meets a doc
 * seeded by an older build. A chip promoted here carries its domain only;
 * `hydrateLinkMentions` fills in the rest.
 */
function promoteLinkMentionsInSharedDoc(editor: any): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const normalized = normalizeLinkMentions(editor.document as Block[])
  if (!normalized.didChange) return

  editor.replaceBlocks(editor.document, normalized.blocks)
}

/**
 * Turn image blocks pointing at a YouTube video into embeds, on open.
 *
 * Older builds parsed another app's `![alt](youtube-url)` line as an image,
 * which renders broken, and the shared doc kept that block. Byte-neutral and
 * idempotent: the embed writes the same line, and a second open finds no
 * image to convert. See `normalizeYoutubeImages`.
 */
function promoteYoutubeImagesInSharedDoc(editor: any): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const normalized = normalizeYoutubeImages(editor.document as Block[])
  if (!normalized.didChange) return

  editor.replaceBlocks(editor.document, normalized.blocks)
}

/**
 * Promote the `#tag` text a collaborative document opens with.
 *
 * The same gap as the promoters above: a `hashTag` node serializes to plain
 * `#tag` in the vault file, main seeds the shared doc from that file, and this
 * path returns before the markdown path's `normalizeHashTags` ever runs. A note
 * or journal entry whose CRDT doc was rebuilt from disk opened with its inline
 * tags as plain text while the tag row above still listed them.
 *
 * Restricted exactly as the markdown path is (the caller checks): only tags in
 * the note's own tag list, and only when the owner passed a colour map.
 * Narrower in one way, on purpose: a tag inside a marked run stays text
 * (`unmarkedRunsOnly`), because the node cannot carry the mark and promoting
 * it would rewrite the file.
 *
 * Idempotent by construction: a promoted node leaves no `#tag` text in an
 * unmarked run, and it serializes to the bytes it was promoted from, so a
 * second open writes no CRDT update and "opening a note must not rewrite it"
 * (#1434) holds.
 */
function promoteHashTagsInSharedDoc(
  editor: any,
  noteTags: string[],
  tagColorMap: Map<string, string>,
  tagIconMap: Map<string, string> | undefined
): void {
  const tagSet = new Set(noteTags.map((t) => foldTag(t)))
  const options = { unmarkedRunsOnly: true }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
  const blocks = editor.document as Block[]
  const normalized = normalizeHashTags(blocks, tagSet, tagColorMap, tagIconMap, options)
  if (!normalized.didChange) return

  editor.replaceBlocks(editor.document, normalized.blocks)
}

function clearYjsUndoHistory(editor: any): void {
  const state = editor?._tiptapEditor?.state
  if (!state) return

  const undoManager = yUndoPluginKey.getState(state)?.undoManager
  undoManager?.clear?.(true, true)
  undoManager?.stopCapturing?.()
}

export function getActiveNoteEditor(noteId?: string): any {
  if (!noteId) return null
  return activeNoteEditors.get(noteId) ?? null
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

/**
 * Each editor's previews by URL, so a change never refetches. Null while the
 * fetch is in flight, and for good once it failed.
 */
const linkPreviews = new WeakMap<object, Map<string, UrlPreviewData | null>>()

/**
 * Fill in the title, favicon and site name of every link mention missing them.
 *
 * The token on disk carries only the URL, so a mention built from markdown —
 * on load, by the core's seed, or by an edit fed in from outside the editor
 * (a restore, the file watcher, an agent write) — is a bare domain until this
 * runs. Running on open only left every such chip bare on a collaborative note
 * for good, which is how a page of mentions came to look like plain links
 * (#3871). So it runs on every change too, and asks for each URL once. A URL
 * already resolved is filled from memory: an outside edit or a restore that
 * rebuilds a chip bare would otherwise leave it bare until the note reopens
 * (#4475). The fill writes only attrs that differ, so it starts no change loop.
 *
 * The preview is written as the mention's attributes, on the node found again
 * when it arrives: content captured before the fetch would put back whatever
 * the block held then. Off the undo stack, because Cmd+Z must undo the user's
 * edit, not strip a chip. On a shared doc it is an attribute set, which merges
 * with the same write from another device rather than adding a node.
 *
 * `doc` is the note's shared doc, null on the markdown path: while the window holds typing for
 * an outside edit, the fill waits for the hold to end. Sent during the hold, the plugin would
 * refuse it as typing and replay it over the edit, as an undoable step that puts back a
 * mention the edit deleted. A fill from memory waits the same way.
 */
function hydrateLinkMentions(editor: any, doc: Y.Doc | null): void {
  const state = editor?._tiptapEditor?.state
  if (!state?.doc || typeof editor.transact !== 'function') return

  let previews = linkPreviews.get(editor)
  if (!previews) {
    previews = new Map()
    linkPreviews.set(editor, previews)
  }

  const urls = new Set<string>()
  state.doc.descendants((node: any) => {
    if (node.type.name !== 'linkMention') return
    const { url, favicon, siteName, title } = node.attrs
    if (url && (!favicon || !siteName || !title)) urls.add(url)
  })

  for (const url of urls) {
    const known = previews.get(url)
    if (known === null) continue
    if (!known) previews.set(url, null)
    // A known preview still resolves on a microtask: inside a y-prosemirror
    // render the write would miss the Y.Doc (see `isYSyncRender`).
    const preview = known
      ? Promise.resolve(known)
      : fetchLinkPreview(url).then((fetched) => {
          previews.set(url, fetched)
          return fetched
        })
    preview
      .then((resolved) => applyLinkPreview(editor, doc, url, resolved))
      .catch((error: unknown) => log.warn('Link mention preview failed', error))
  }
}

async function applyLinkPreview(
  editor: any,
  doc: Y.Doc | null,
  url: string,
  preview: UrlPreviewData
): Promise<void> {
  if (editor?._tiptapEditor?.isDestroyed) return
  const hold = doc ? typingHoldOf(doc) : null
  if (hold?.held) {
    await hold.settled()
    await applyLinkPreview(editor, doc, url, preview)
    return
  }

  editor.transact((tr: any) => {
    tr.setMeta('addToHistory', false)
    tr.doc.descendants((node: any, pos: number) => {
      if (node.type.name !== 'linkMention' || node.attrs.url !== url) return
      const attrs = {
        ...node.attrs,
        domain: preview.domain || node.attrs.domain,
        title: preview.title || node.attrs.title,
        favicon: preview.favicon || node.attrs.favicon,
        siteName: preview.siteName || node.attrs.siteName
      }
      const changed = Object.keys(attrs).some((key) => attrs[key] !== node.attrs[key])
      if (changed) tr.setNodeMarkup(pos, undefined, attrs)
    })
  })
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
      // Before the history is cleared, so opening a note never leaves an
      // undoable step: Cmd+Z here would turn the chips back into raw text and
      // push that to every device.
      promoteWikiLinksInSharedDoc(editor)
      promoteLinkMentionsInSharedDoc(editor)
      promoteInlineCheckboxesInSharedDoc(editor)
      promoteDateMentionsInSharedDoc(editor)
      promoteYoutubeImagesInSharedDoc(editor)
      if (noteTags?.length && tagColorMap) {
        promoteHashTagsInSharedDoc(editor, noteTags, tagColorMap, tagIconMap)
        lastNormalizedTagsRef.current = noteTags.toSorted().join(',')
      }
      clearYjsUndoHistory(editor)
      hydrateLinkMentions(editor, yjsFragment.doc)
      isContentReadyRef.current = true
      if (onHeadingsChange) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
        const headings = extractHeadings(editor.document as Block[])
        if (!cancelled) onHeadingsChange(headings)
      }
      // The shared fragment is already bound to the editor here (that is what
      // `extractHeadings` above reads), so this is the note's opening tag set.
      if (!cancelled) reportLoadedInlineTags()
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
    const blocks = editor.document

    // The block under the caret is exempt from wiki-link promotion while the
    // user is editing a link's raw `[[…]]` text — see `wiki-link-edit-plugin.ts`
    // and `NormalizeWikiLinksOptions`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
    const normalized = normalizeWikiLinks(blocks as Block[], {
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

    hydrateLinkMentions(editor, yjsFragment?.doc ?? null)

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
    onContentChange?.(blocks as Block[])

    if (yjsFragment && onLiveMarkdownChange && isContentReadyRef.current) {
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

    if (onHeadingsChange) {
      if (headingsDebounceRef.current) {
        clearTimeout(headingsDebounceRef.current)
      }
      headingsDebounceRef.current = setTimeout(() => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
        const headings = extractHeadings(editor.document as Block[])
        onHeadingsChange(headings)
      }, 200)
    }

    if (onInlineTagsChange) {
      if (inlineTagsDebounceRef.current) clearTimeout(inlineTagsDebounceRef.current)
      inlineTagsDebounceRef.current = setTimeout(() => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
        const currentBlocks = editor.document as Block[]
        const tags = extractInlineTags(currentBlocks)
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
