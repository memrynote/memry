/**
 * ContentArea Type Definitions
 * TypeScript interfaces for the BlockNote-based rich text editor
 */

import type { Block } from '@blocknote/core'
import type { WritingToolsSession } from '../writing-tools/writing-tools-session'
import type { XmlFragment } from 'yjs'
import type { CriticMarkupMark } from '@memry/shared'
import type { DocReadOnly } from '@/sync/yjs-ipc-provider'

// =============================================================================
// HEADING TYPES
// =============================================================================

/**
 * Heading information extracted from editor content
 * Used by OutlineEdge component for document navigation
 */
export interface HeadingInfo {
  /** Unique ID for scrolling (block id) */
  id: string
  /** Heading text content */
  text: string
  /** Heading level: 1-6 (H1-H6) */
  level: 1 | 2 | 3 | 4 | 5 | 6
  /** Vertical position in pixels (for outline visualization) */
  position: number
}

// =============================================================================
// INLINE TAG TYPES
// =============================================================================

/**
 * Where an inline-tag report came from.
 *
 * `'load'` — the tag set the editor opened with. It is the baseline later
 * reports are diffed against; persisting it would rewrite the file on open.
 * `'edit'` — the user changed the body, so the note's tags follow.
 */
export type InlineTagsOrigin = 'load' | 'edit'

/** Where a wiki link opens when not by a plain click: middle-click or the link's menu. */
export type WikiLinkOpenTarget = 'newTab' | 'backgroundTab' | 'side'

// =============================================================================
// SELECTION TYPES
// =============================================================================

/**
 * Information about the current text selection
 */
export interface SelectionInfo {
  /** Start position of selection */
  from: number
  /** End position of selection */
  to: number
  /** Selected text content */
  text: string
  /** Whether selection is empty (cursor only) */
  isEmpty: boolean
}

export interface ReviewSelection {
  /** Selected text visible in the editor */
  text: string
  /** Whether selection is empty/collapsed */
  isEmpty: boolean
  /** Top position of the selection relative to the shared marquee zone, when available */
  top?: number
  /** ProseMirror start position for the selected text, when available */
  from?: number
  /** ProseMirror end position for the selected text, when available */
  to?: number
}

/** Writes one review action's marks into the bound Y.Doc, at once: these ids only. */
export type ReviewMarksDocWriter = (change: {
  upsert: CriticMarkupMark[]
  remove: string[]
}) => void

/** The live Y.Doc the editor is bound to: the review reads its body and writes its marks. */
export interface ReviewDocBinding {
  writeMarks: ReviewMarksDocWriter
  /** The editor's body as markdown now, ahead of the debounced `onLivePlainMarkdownChange`. */
  readBody: () => Promise<string>
}

// =============================================================================
// CONTENT AREA PROPS
// =============================================================================

/**
 * Props for the ContentArea component (BlockNote-based)
 */
/** Highlight info for scrolling to and highlighting text from reminders */
export interface HighlightInfo {
  /** Text to highlight */
  text: string
  /** Character start position (optional, for more precise matching) */
  start?: number
  /** Character end position (optional, for more precise matching) */
  end?: number
}

export interface CollaborationInfo {
  fragment: XmlFragment
  provider: { awareness?: unknown }
}

export interface ContentAreaProps {
  /** Note ID for attachment uploads (T069) */
  noteId?: string
  /** Current note title (used for back-to-note navigation from PDF citations, C3). */
  noteTitle?: string
  /** Whether this note stays local-only (used by E6 local-only highlight privacy guards). */
  noteLocalOnly?: boolean
  /**
   * The note's path relative to the vault root (`Folder/Note.md`). Used to
   * resolve relative image/file URLs written by other apps (Obsidian,
   * Capacities) against the note's own folder at render time.
   */
  notePath?: string
  /**
   * The journal day (`YYYY-MM-DD`) this editor shows; absent for a note. "Move
   * to journal day" starts its calendar on the next day and refuses this one.
   */
  journalDate?: string
  /**
   * When false, this editor writes no task rows: no checkbox conversion,
   * automatic or by right-click, and no delete when a task block goes. Either a
   * sibling editor on the same note in this window owns them (R17), or the body
   * is not a note at all (the template editor). Defaults to true; standalone
   * callers own their effects.
   */
  runSideEffects?: boolean
  /** Initial content as BlockNote blocks, HTML string, or markdown string */
  initialContent?: Block[] | string
  /** Type of content being passed: 'html', 'markdown', or 'blocks' */
  contentType?: 'html' | 'markdown' | 'blocks'
  /**
   * Bump this when `initialContent` was replaced by an edit that did not come
   * from this editor (device sync, an on-disk edit, an agent write). The editor
   * re-reads `initialContent` in place, so the caller never has to remount it.
   * Ignored while collaboration is active — the shared Y.Doc already merges the
   * update into the live editor.
   */
  externalContentRevision?: number
  /** Placeholder text when editor is empty */
  placeholder?: string
  /** Whether the editor is read-only */
  editable?: boolean
  /**
   * Why the editor host refuses this window's edits of the note (the open header, or a refused
   * edit), or null. The page shows the lock notice for `locked` (#3531).
   */
  onReadOnlyChange?: (readOnly: DocReadOnly | null) => void
  /** Whether to auto-focus the editor on mount */
  autoFocus?: boolean
  /** Whether to show sticky formatting toolbar (always visible above editor) */
  stickyToolbar?: boolean
  /** Persists a pin/unpin chosen from the toolbar's overflow menu */
  onStickyToolbarChange?: (sticky: boolean) => void
  /** Whether to enable browser spell checking in the editor */
  spellCheck?: boolean
  /** Callback when content changes (returns blocks) */
  onContentChange?: (blocks: Block[]) => void
  /** Callback when content changes (returns markdown string) */
  onMarkdownChange?: (markdown: string) => void
  /** Callback when headings change (for outline) */
  onHeadingsChange?: (headings: HeadingInfo[]) => void
  /** Callback when selection changes */
  onSelectionChange?: (selection: SelectionInfo) => void
  /** Callback when external link is clicked */
  onLinkClick?: (href: string) => void
  /** Callback when internal [[wiki-link]] is clicked (note id or title). No `open`: a plain click. */
  onInternalLinkClick?: (noteIdOrTitle: string, open?: WikiLinkOpenTarget) => void
  /** Additional CSS classes */
  className?: string
  /** Initial highlight info to scroll to and highlight (from reminder navigation) */
  initialHighlight?: HighlightInfo
  /** Inline date pill anchor id to scroll to (from note_date reminder navigation) */
  initialAnchorId?: string
  /** Note tags for hash tag normalization on markdown load */
  noteTags?: string[]
  /** Map of tag name to color name for hash tag styling */
  tagColorMap?: Map<string, string>
  /** Map of tag name to icon (raw emoji or "icon:Name") for inline hash tag display */
  tagIconMap?: Map<string, string>
  /**
   * Callback when inline #tags change in editor content.
   *
   * `origin` says where the report came from: `'load'` is the tag set the note
   * was OPENED with — a baseline to diff later edits against, never something
   * to persist — and `'edit'` is a real change the user made. Opening a note
   * must not modify it (#1454), so only `'edit'` may write.
   */
  onInlineTagsChange?: (tags: string[], origin: InlineTagsOrigin) => void
  /** Ref that receives a focusAtEnd function to focus the editor at the end of the document */
  focusAtEndRef?: React.RefObject<((clickY?: number) => void) | null>
  /**
   * Ref that receives a function opening the template picker at the caret, so
   * surfaces outside the editor (the note's overflow menu) reach the same
   * insert-at-cursor path `/insert template` uses instead of overwriting the
   * note body.
   */
  openTemplateInsertRef?: React.RefObject<(() => void) | null>
  /**
   * Ref that receives a function running the debounced markdown save now, for
   * owners that must read the latest text at a moment of their choosing (the
   * agent review draft reads it on Accept) instead of waiting out the debounce.
   */
  flushMarkdownRef?: React.RefObject<(() => Promise<void>) | null>
  /**
   * The outer wrapper element that owns the marquee selection trigger area
   * (and the overlay's coordinate space). When omitted, falls back to the
   * inner `.bn-container` so callers that don't want the extended hit area
   * still get the original behavior.
   */
  marqueeZoneEl?: HTMLDivElement | null
  /** Optional CriticMarkup review behavior for comments */
  review?: {
    plainMarkdown: string
    marks: CriticMarkupMark[]
    hoveredMarkId: string | null
    onEditorReady?: (editor: unknown) => void
    onAddComment?: (selection: ReviewSelection) => void
    getMarkdownSourceOffsetForEditorOffset?: (editorOffset: number) => number | null
    getEditorOffsetForMarkdownSourceOffset?: (sourceOffset: number) => number | null
    onPersistCurrentMarkdown?: () => void
    onPlainMarkdownChange?: (markdown: string) => string
    onLivePlainMarkdownChange?: (markdown: string, local: boolean) => void
    onInvalidateReviewUndo?: () => void
    onHoveredMarkChange?: (id: string | null) => void
    onMarkPositionsChange?: (positions: Record<string, number>) => void
    onReplaceMarksFromYjs?: (marks: CriticMarkupMark[]) => void
    /**
     * A live Y.Doc is bound (its binding) or let go (`null`): while bound, the marks come
     * from the doc, and each review action writes its change through the binding.
     */
    onMarksDocBound?: (binding: ReviewDocBinding | null) => void
  }
  /**
   * The note page's writing tools (alternatives, ghosts, overflow). When
   * set, the editor attaches to the session and right-clicking text opens the
   * editor's own context menu instead of the native one.
   */
  writingTools?: WritingToolsSession
}

// =============================================================================
// BLOCK TYPES (Re-export from BlockNote for convenience)
// =============================================================================

export type { Block } from '@blocknote/core'
