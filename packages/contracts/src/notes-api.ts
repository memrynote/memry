/**
 * Notes IPC API Contract
 *
 * Handles note CRUD operations, frontmatter management, and file operations.
 * Notes are stored as markdown files; this API bridges file system to renderer.
 */

import { z } from 'zod'
import { MAX_NOTE_ALIASES, MAX_NOTE_ALIAS_LENGTH } from '@memry/shared/note-names'

// Import and re-export channels from the contract-local surface.
import { NotesChannels } from './ipc-channels'
import { PropertyTypes } from './property-types'
import { PlainChecklistsOptionSchema } from './plain-checklists'
export { NotesChannels }

// ============================================================================
// Types
// ============================================================================

/**
 * Raw user frontmatter keys of a note. Every key is a plain user property;
 * only `tags`/`aliases` carry Memry-read semantics. Identity, title, and
 * dates are top-level `Note` fields sourced from the sidecar DBs.
 */
export interface NoteFrontmatter {
  tags?: string[]
  aliases?: string[]
  [key: string]: unknown
}

/**
 * Whether a vault file may be opened as an editable, CRDT-seeded note.
 *
 * Mirrors `MarkdownSizeClass` / `LargeFileReason` in `@memry/shared`, which owns
 * the classifier. Contracts does not depend on shared, so the unions are
 * restated here and their agreement is gated by a parity test in the desktop
 * app, which depends on both.
 */
export type NoteSizeClass = 'note' | 'large-file'
export type NoteLargeFileReason = 'file-bytes' | 'block-bytes'

export interface NoteLargeFileInfo {
  reason: NoteLargeFileReason
  fileBytes: number
  /** Null when the file was classified on `stat` alone and never read. */
  largestBlockBytes: number | null
}

export interface Note {
  id: string
  path: string // Relative to vault root
  title: string
  content: string
  frontmatter: NoteFrontmatter
  created: Date
  modified: Date
  /** Header and inline `#tags` together: the set the editor turns into chips. */
  tags: string[]
  /** The frontmatter `tags:` list alone: what the tags row shows and `headerTags` edits change. */
  headerTags: string[]
  aliases: string[]
  wordCount: number
  emoji?: string | null // Emoji icon for visual identification
  iconColor?: string | null
  /** The note's changes never leave this device. Absent where a read does not report it. */
  localOnly?: boolean
  /**
   * Absent on notes written by older app versions, which is read as `'note'`.
   * `'large-file'` means the file is too big, or holds too large a single block,
   * to run through the BlockNote parser — it opens read-only instead.
   */
  sizeClass?: NoteSizeClass
  /** The measurements behind `'large-file'`; absent for note class. */
  largeFile?: NoteLargeFileInfo | null
  /**
   * True when `content` is empty because the body was deliberately not
   * delivered, not because the file is empty. Always set for `'large-file'`.
   */
  contentOmitted?: boolean
}

/**
 * A row of `notes:list`.
 *
 * The optional fields are the ones `NoteListFields` controls: with
 * `fields: 'tree'` the main process omits `snippet` (and the file-metadata
 * pair on the main-side row type) because the sidebar tree never reads them,
 * and a whole-vault sidebar fetch would otherwise ship ~200 chars of snippet
 * per note across IPC on every list invalidation. Every field a caller can
 * rely on unconditionally stays required, so `'tree'` rows are still ordinary
 * `NoteListItem`s and no existing consumer needs a guard.
 *
 * `wordCount` and `snippet` are separately nullable, for a different reason:
 * vault ingest lists a new file from `stat` alone and reads it later, so a
 * freshly added row carries no measurements yet. Null means "not measured",
 * never "empty".
 */
export interface NoteListItem {
  id: string
  path: string
  title: string
  created: Date
  modified: Date
  tags: string[]
  /** Other names (frontmatter `aliases`); omitted by `fields: 'tree'` lists. */
  aliases?: string[]
  /** Null until the file's body has been read. */
  wordCount: number | null
  snippet?: string | null // First 200 chars of content — omitted when fields: 'tree'
  emoji?: string | null // Emoji icon for visual identification
  iconColor?: string | null
  localOnly?: boolean
  /** Set on journal entries, which only `includeJournals` lists return. */
  journalDate?: string | null
}

/**
 * Which per-note fields `notes:list` should build.
 *
 * - `full` (default, and what every pre-existing caller gets by omitting it):
 *   the complete `NoteListItem`.
 * - `tree`: identity + what the sidebar renders (path, title, modified, tags,
 *   emoji, localOnly, fileType). Heavy display-only fields are left off.
 */
export type NoteListFields = 'full' | 'tree'

/** A connection drawn on a canvas: an arrow from one card to another (#2482). */
export interface CanvasLinkVia {
  kind: 'canvas'
  canvasId: string
  /** Null for an untitled canvas. */
  canvasTitle: string | null
}

/**
 * Where a non-wiki-link reference comes from. Absent on a plain `[[link]]`.
 * Older builds only knew `property`; a renderer must tolerate kinds it does
 * not know by falling back to the plain title.
 */
export type LinkVia =
  | { kind: 'property'; propertyName: string }
  | CanvasLinkVia
  /** The source note shows the target through a portal block. */
  | { kind: 'portal' }

export interface NoteLink {
  sourceId: string
  targetId: string | null
  targetTitle: string
  /** Set for a canvas arrow; absent for a wiki link. */
  via?: CanvasLinkVia
}

export interface BacklinkContext {
  snippet: string
  linkStart: number
  linkEnd: number
}

/** What the reference filters on a note page read about a referencing note. */
export interface ReferenceSourceFacets {
  /** The day (YYYY-MM-DD) when the source is a journal entry, else null. */
  sourceJournalDate: string | null
  sourceTags: string[]
}

export interface Backlink extends ReferenceSourceFacets {
  sourceId: string
  sourcePath: string
  sourceTitle: string
  contexts: BacklinkContext[]
  via?: LinkVia
  /**
   * Every link to the note in the source, when it is more than `contexts`
   * holds. Absent means `contexts.length` (Electron sends none).
   */
  mentionCount?: number
  /** Some links have no context: the source's snippets stopped at a size bound. */
  truncated?: boolean
}

// ============================================================================
// Request Schemas
// ============================================================================

export const NoteCreateSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().default(''),
  folder: z.string().optional(), // Subfolder path relative to notes/
  tags: z.array(z.string().max(50)).max(50).optional(),
  template: z.string().optional(), // Template ID to use
  properties: z.record(z.string(), z.unknown()).optional(),
  emoji: z.string().nullable().optional(),
  iconColor: z.string().nullable().optional(),
  ...PlainChecklistsOptionSchema.shape
})

const HeaderTagNameSchema = z.string().trim().min(1).max(50)

/**
 * A change to a note's frontmatter `tags:` list, applied to the list in the
 * file: removes first, then renames in place, then adds the list does not hold.
 * Names compare case-insensitively. A delta rather than a list, so a caller can
 * never write the inline `#tags` it read from a note into its header.
 *
 * `source: 'inline'` marks the `#tags` typed into or deleted from the body.
 * Main applies only the plain ones: a tag with fields stays a mention in the
 * text and never joins or leaves the header that way.
 */
export const HeaderTagEditSchema = z.object({
  add: z.array(HeaderTagNameSchema).max(50).optional(),
  remove: z.array(HeaderTagNameSchema).max(50).optional(),
  rename: z
    .array(z.object({ from: HeaderTagNameSchema, to: HeaderTagNameSchema }))
    .max(50)
    .optional(),
  source: z.literal('inline').optional()
})
export type HeaderTagEdit = z.infer<typeof HeaderTagEditSchema>

export const NoteUpdateSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(200).optional(),
  content: z.string().optional(),
  headerTags: HeaderTagEditSchema.optional(),
  /**
   * Shipped agent API contract: the whole `tags:` list. Main turns it into a
   * header delta against the file's own list, so it replaces the header and
   * never promotes inline tags. Ignored when `headerTags` is set.
   */
  tags: z.array(z.string().max(50)).max(50).optional(),
  frontmatter: z.record(z.string(), z.unknown()).optional(), // Custom frontmatter fields; never `tags`
  emoji: z.string().nullable().optional(), // Emoji icon for visual identification
  iconColor: z.string().nullable().optional()
})

const PROPERTY_TYPE_ENUM = z.enum([
  PropertyTypes.TEXT,
  PropertyTypes.NUMBER,
  PropertyTypes.CHECKBOX,
  PropertyTypes.DATE,
  PropertyTypes.URL,
  PropertyTypes.STATUS,
  PropertyTypes.SELECT,
  PropertyTypes.MULTISELECT
])

const PROPERTY_OPTION = z.object({
  value: z.string(),
  color: z.string(),
  default: z.boolean().optional()
})

export const CreatePropertyDefinitionSchema = z.object({
  name: z.string().min(1),
  type: PROPERTY_TYPE_ENUM,
  options: z.array(PROPERTY_OPTION).optional(),
  defaultValue: z.unknown().optional(),
  color: z.string().optional()
})

export const UpdatePropertyDefinitionSchema = z.object({
  name: z.string().min(1),
  type: PROPERTY_TYPE_ENUM.optional(),
  options: z.array(PROPERTY_OPTION).optional(),
  defaultValue: z.unknown().optional(),
  color: z.string().optional()
})

// Strict: the caller never names the file. Export always asks through the save
// dialog, and a call that still carries the retired `outputPath` is refused (#7292).
export const ExportNoteSchema = z
  .object({
    noteId: z.string().min(1),
    includeMetadata: z.boolean().default(true),
    pageSize: z.enum(['A4', 'Letter', 'Legal']).default('A4'),
    includeTaskMarkers: z.boolean().default(false)
  })
  .strict()

/** The option `notes:add-property-option` and `notes:add-status-option` add. */
export const PropertyOptionInputSchema = z.object({
  value: z.string().min(1),
  color: z.string().min(1)
})

/** `notes:ensure-property-definition` creates only these option-carrying types. */
export const EnsurePropertyDefinitionSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['status', 'select', 'multiselect'])
})

export const AddPropertyOptionSchema = z.object({
  propertyName: z.string().min(1),
  option: PropertyOptionInputSchema
})

export const AddStatusOptionSchema = z.object({
  propertyName: z.string().min(1),
  categoryKey: z.enum(['todo', 'in_progress', 'done']),
  option: PropertyOptionInputSchema
})

export const RemovePropertyOptionSchema = z.object({
  propertyName: z.string().min(1),
  optionValue: z.string().min(1)
})

export const RenamePropertyOptionSchema = z.object({
  propertyName: z.string().min(1),
  oldValue: z.string().min(1),
  newValue: z.string().min(1)
})

export const UpdateOptionColorSchema = z.object({
  propertyName: z.string().min(1),
  optionValue: z.string().min(1),
  newColor: z.string().min(1)
})

export const DeletePropertyDefinitionSchema = z.object({ name: z.string().min(1) })

export const SetCalendarPropertyVisibilitySchema = z.object({
  name: z.string().min(1),
  showOnCalendar: z.boolean()
})

export const ImportFilesSchema = z.object({
  sourcePaths: z.array(z.string()),
  targetFolder: z.string().optional(),
  options: PlainChecklistsOptionSchema.optional()
})

export const NoteRenameSchema = z.object({
  id: z.string(),
  newTitle: z.string().min(1).max(200)
})

export const NoteMoveSchema = z.object({
  id: z.string(),
  newFolder: z.string() // Relative path from notes/
})

export const AttachmentActionSchema = z.object({
  noteId: z.string(),
  /** Raw `props.url` from a file/image block — note-relative or legacy `memry-file://local/…` */
  url: z.string().min(1)
})

export const AttachmentRenameSchema = z.object({
  noteId: z.string(),
  /** Raw `props.url` from a file/image block — note-relative or legacy `memry-file://local/…` */
  url: z.string().min(1),
  /** What the user typed. Sanitized in main; the nanoid prefix and extension are kept. */
  newName: z.string().min(1).max(200)
})

export interface AttachmentRenameResult {
  /** New basename on disk, e.g. `k3f9x2-invoice.pdf` */
  storedFilename: string
  /** New note-relative ref for the block's `url` prop */
  url: string
  /** New display name for the block's `name` prop */
  name: string
}

export const InsertExistingAttachmentSchema = z.object({
  /** The note that will carry the new block. */
  noteId: z.string(),
  /** The note whose `attachments/<id>/` folder stores the bytes. */
  ownerNoteId: z.string(),
  /** Stored basename inside that folder, e.g. `k3f9x2-report.pdf` */
  filename: z.string().min(1)
})

/**
 * One stored attachment anywhere in the vault (#2077).
 *
 * Identity is `(ownerNoteId, filename)` — the folder the bytes live in plus
 * their name. That pair is what a second note references; nothing is copied.
 */
export interface VaultAttachmentEntry {
  ownerNoteId: string
  /** Null when the owning note is no longer in the index; the bytes still are. */
  ownerNoteTitle: string | null
  /** Stored basename, e.g. `k3f9x2-report.pdf` */
  filename: string
  /** The stored basename without its nanoid prefix, for display. */
  displayName: string
  size: number
  mimeType: string
  type: 'image' | 'file'
  /** File mtime, ISO-8601. The picker lists newest first. */
  modifiedAt: string
}

/**
 * Copy an image at a public URL into a note's own attachments folder.
 *
 * The renderer cannot do this itself: its CSP allows `img-src https:` but not
 * `connect-src https:`, so it can display a remote image and never read its
 * bytes. Main fetches, and only main ever holds the URL.
 */
export const DownloadAttachmentFromUrlSchema = z.object({
  noteId: z.string().min(1),
  url: z
    .url()
    .max(2048)
    .refine((value) => {
      try {
        const parsed = new URL(value)
        return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      } catch {
        return false
      }
    }, 'Expected an http(s) URL')
})

export type DownloadAttachmentFromUrlInput = z.infer<typeof DownloadAttachmentFromUrlSchema>

/**
 * Why a link produced no attachment.
 *
 * `not-an-image` covers the common paste: a link to a page that shows a photo
 * rather than to the photo itself, which answers with HTML.
 */
export type DownloadAttachmentFromUrlFailure =
  | 'not-an-image'
  | 'too-large'
  | 'offline'
  | 'failed'
  | 'write-failed'

export type DownloadAttachmentFromUrlResult =
  | {
      ok: true
      /** Note-relative attachment path, the same shape an upload produces. */
      ref: string
    }
  | { ok: false; reason: DownloadAttachmentFromUrlFailure }

/**
 * Where a copied block's attachment refs were written: the vault and the note
 * they are relative to. Copying blocks puts it on the clipboard next to
 * `blocknote/html`, and a paste into another note or vault hands it back with
 * each ref (#7195).
 */
export const PastedAttachmentSourceSchema = z.object({
  vaultPath: z.string().min(1),
  notePath: z.string().min(1),
  noteId: z.string().min(1)
})

export type PastedAttachmentSource = z.infer<typeof PastedAttachmentSourceSchema>

/**
 * Make a pasted block's attachment ref work in the note it was pasted into.
 * In the source vault the ref is rewritten to point at the same file. From
 * another vault the file is copied into the note's own attachments folder.
 */
export const AdoptPastedAttachmentSchema = z.object({
  /** The note the blocks were pasted into. */
  noteId: z.string().min(1),
  /** The block's `url` prop as it was copied. */
  ref: z.string().min(1).max(4096),
  source: PastedAttachmentSourceSchema
})

export type AdoptPastedAttachmentInput = z.infer<typeof AdoptPastedAttachmentSchema>

/** `source-missing`: the copied file is gone, or its vault is not a known vault. */
export type AdoptPastedAttachmentResult =
  | { ok: true; ref: string }
  | { ok: false; reason: 'source-missing' | 'failed' }

/** Block props for an embed that points at an already-stored attachment. */
export interface InsertExistingAttachmentResult {
  /** Ref for the block's `url` prop, relative to the receiving note. */
  url: string
  /** Display name for the block's `name` prop. */
  name: string
  filename: string
  ownerNoteId: string
  size: number
  mimeType: string
  type: 'image' | 'file'
}

export interface AttachmentResolveResult {
  /** Absolute on-disk path, remapped to this device's vault for cross-device notes */
  absolutePath: string
  /** Basename on disk, e.g. `k3f9x2-report.pdf` */
  storedFilename: string
  /** False while the attachment has not been downloaded/synced to this device yet */
  exists: boolean
}

export const NoteListSchema = z.object({
  folder: z.string().optional(),
  tags: z.array(z.string()).optional(),
  sortBy: z.enum(['modified', 'created', 'title', 'position']).default('modified'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
  limit: z.number().int().min(1).max(10000).default(100),
  offset: z.number().int().min(0).default(0),
  // Optional (not `.default()`) on purpose: an older renderer omits it and the
  // handler still resolves to the full shape, so the payload an existing
  // caller receives is byte-identical to before this field existed.
  fields: z.enum(['full', 'tree']).optional(),
  // Journal entries are left out unless asked for, for the same reason: the
  // sidebar asks only when the user shows the journal folder in it.
  includeJournals: z.boolean().optional()
})

export const NoteReorderSchema = z.object({
  folderPath: z.string(),
  notePaths: z.array(z.string())
})

export const NoteGetPositionsSchema = z.object({
  folderPath: z.string()
})

export const SetLocalOnlySchema = z.object({
  id: z.string(),
  localOnly: z.boolean()
})

export const UndoTagTemplateSchema = z.object({
  noteId: z.string(),
  undoToken: z.string()
})

const AliasNameSchema = z.string().max(MAX_NOTE_ALIAS_LENGTH)

/**
 * A change to a note's other names, applied to the list in the file: removes
 * by name key, then adds. A delta, not a list, so two edits that race (the
 * header and a sync pull) both land.
 */
export const NoteAliasEditSchema = z.object({
  id: z.string(),
  add: z.array(AliasNameSchema).max(MAX_NOTE_ALIASES),
  remove: z.array(AliasNameSchema).max(MAX_NOTE_ALIASES)
})
export type NoteAliasEdit = z.infer<typeof NoteAliasEditSchema>

export interface NoteAliasEditResponse {
  aliases: string[]
}

/**
 * A note that mentions another note's title or alias as plain text, without
 * linking to it (#3320). `contexts[i]` is the source's i-th mention, the
 * ordinal `notes:link-mention` takes.
 */
export interface UnlinkedMention extends ReferenceSourceFacets {
  sourceId: string
  sourcePath: string
  sourceTitle: string
  contexts: Array<{ snippet: string; linkStart: number; linkEnd: number }>
}

/** Turn a source's `ordinal`-th unlinked mention of `targetId` into a wiki link. */
export const NoteLinkMentionSchema = z.object({
  sourceId: z.string().min(1),
  targetId: z.string().min(1),
  ordinal: z.number().int().min(0)
})
export type NoteLinkMention = z.infer<typeof NoteLinkMentionSchema>

export interface NoteLinkMentionResponse {
  /** `false` when the mention is gone, e.g. the source changed since it was listed. */
  linked: boolean
}

export const ApplyTemplateSchema = z.object({
  noteId: z.string(),
  templateId: z.string(),
  mode: z.enum(['full', 'body']),
  ...PlainChecklistsOptionSchema.shape
})

/**
 * Append a slice of markdown to the end of another note's body.
 *
 * The renderer half of "Move to" removes the block from the source editor only
 * AFTER this resolves, so the source note is named here purely to rewrite
 * note-relative refs into the target note's folder — never to edit it.
 */
export const NoteAppendBlocksSchema = z.object({
  sourceNoteId: z.string(),
  targetNoteId: z.string(),
  markdown: z.string()
})

/**
 * Append a slice of markdown to the end of a journal day's body, creating the
 * day when it has none. The target half of "Move to journal day"; the source
 * is named to refuse a move onto its own day and to rewrite note-relative refs.
 */
export const NoteAppendBlocksToJournalSchema = z.object({
  sourceNoteId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  markdown: z.string(),
  /**
   * The day's template, resolved by the renderer: main writes it above the
   * block only when the day has no entry at the moment it appends.
   */
  seed: z
    .object({
      content: z.string(),
      tags: z.array(z.string()).optional(),
      properties: z.record(z.string(), z.unknown()).optional()
    })
    .optional()
})

export type JournalAppend = z.infer<typeof NoteAppendBlocksToJournalSchema>
export type JournalDaySeed = NonNullable<JournalAppend['seed']>
/** `entryId` is the day's entry, which moved task lines are relinked to. */
export type JournalAppended = { success: boolean; entryId?: string; error?: string }

/**
 * The notes a delete is about to remove: single notes by id, and folders by
 * path (every note under them). Main answers with the tasks those notes carry
 * as `{task:<id>}` lines, so the delete dialog can offer to delete them too.
 */
export const NoteCarriedTasksSchema = z.object({
  noteIds: z.array(z.string()).max(10_000).default([]),
  folderPaths: z.array(z.string()).max(1_000).default([])
})

/**
 * One window of lines from an open large-file session.
 *
 * `count` is capped because the response is an IPC payload: the viewer only
 * ever renders a screenful plus overscan, and an uncapped window would put the
 * file back into one message.
 */
export const LargeFileReadLinesSchema = z.object({
  sessionId: z.string(),
  startLine: z.number().int().min(0),
  count: z.number().int().min(1).max(2000)
})

/**
 * One in-file search over an open large-file session.
 *
 * The query is literal, never a pattern: a regex over a 2 GB file is an
 * unbounded amount of backtracking driven by whatever the renderer sent. The
 * length cap is for the same reason — the search carries one query-length
 * overlap between windows, so the query is part of the memory bound.
 */
export const LargeFileSearchSchema = z.object({
  sessionId: z.string(),
  query: z.string().min(1).max(200)
})

// ============================================================================
// Response Types
// ============================================================================

export interface NoteCreateResponse {
  success: boolean
  note: Note | null
  error?: string
}

/** What adding a header tag did with that tag's template (`notes:update`). */
export type NoteTagTemplateOutcome =
  | { kind: 'applied'; tag: string; undoToken: string }
  | { kind: 'offered'; tag: string }

export interface NoteUpdateResponse {
  success: boolean
  note: Note | null
  error?: string
  /** The refusal's machine-readable code, when the failure carried one (`note_locked`). */
  code?: string
  tagTemplate?: NoteTagTemplateOutcome
  /** The save went over an outside edit the editor had no event for, kept as a version. */
  keptOutsideEdit?: boolean
  /**
   * The body the save left in the file, as the note's event reads it. `note` is read after the
   * save and can hold a later edit (a tag's template, an outside edit).
   */
  savedContent?: string
}

export interface UndoTagTemplateResponse {
  status: 'restored' | 'stale'
}

export interface NoteListResponse {
  notes: NoteListItem[]
  total: number
  hasMore: boolean
}

export interface NoteLinksResponse {
  outgoing: NoteLink[]
  incoming: Backlink[]
}

// ============================================================================
// Similarity (local embeddings)
// ============================================================================

/**
 * Why a similarity answer is empty, so the renderer can hide the surface
 * instead of showing a misleading "nothing similar":
 * - `disabled`: the local embedding model is turned off in settings.
 * - `no-embedding`: this note has no vector yet (too short, or not embedded).
 * - `ready`: the answer is real, even when the list is empty.
 */
export type NoteSimilarityStatus = 'disabled' | 'no-embedding' | 'ready'

export const NoteSimilarRequestSchema = z.object({
  noteId: z.string().min(1),
  limit: z.number().int().min(1).max(20).optional()
})

/**
 * Most notes one grouping request may carry. Grouping is O(n³) in the worst
 * case and runs on the main thread, so a board past this is grouped a
 * selection at a time.
 */
export const MAX_CLUSTER_NOTES = 300

export const NoteClusterRequestSchema = z.object({
  noteIds: z.array(z.string().min(1)).max(MAX_CLUSTER_NOTES)
})

export interface SimilarNoteItem {
  id: string
  title: string
  path: string
  emoji: string | null
  iconColor?: string | null
  snippet: string | null
  /** Cosine similarity to the source note, 0..1. */
  similarity: number
}

export interface SimilarNotesResponse {
  status: NoteSimilarityStatus
  notes: SimilarNoteItem[]
}

export interface NoteTagSuggestion {
  tag: string
  /** 0..1. */
  confidence: number
  /** How many similar notes carry the tag. */
  support: number
}

export interface NoteTagSuggestionsResponse {
  status: NoteSimilarityStatus
  tags: NoteTagSuggestion[]
}

export interface NoteClusterGroup {
  noteIds: string[]
  /** Titles in `noteIds` order, so a proposal can be reviewed without N lookups. */
  titles: string[]
  /** A tag or folder most members share, or null when they share none. */
  suggestedName: string | null
}

export interface NoteClustersResponse {
  status: Exclude<NoteSimilarityStatus, 'no-embedding'>
  /** Proposed groups of two or more notes, largest first. */
  groups: NoteClusterGroup[]
  /** Notes with a vector that joined no group. */
  ungrouped: string[]
  /** Notes with no vector (too short, not embedded yet, or not a note). */
  missing: string[]
}

// ============================================================================
// Large-file viewer
// ============================================================================

/**
 * The answer to clicking a large-file-class row.
 *
 * `'too-large'` carries the ceiling as well as the size so the renderer never
 * restates a limit the main process owns, and so a row that cannot open still
 * explains itself rather than reporting a bare failure.
 */
export type LargeFileOpenResult =
  | { status: 'indexing'; sessionId: string; fileBytes: number }
  | { status: 'ready'; sessionId: string; fileBytes: number; lineCount: number }
  | { status: 'too-large'; fileBytes: number; maxBytes: number }
  | { status: 'missing' }

export interface LargeFileLinesResult {
  startLine: number
  lines: string[]
  /** Absolute line numbers that were cut at the per-line byte cap. */
  truncated: number[]
  lineCount: number
}

/** Progress of the one streaming scan that builds a file's line-offset index. */
export type LargeFileIndexEvent =
  | { sessionId: string; status: 'scanning'; bytesScanned: number; fileBytes: number }
  | { sessionId: string; status: 'ready'; fileBytes: number; lineCount: number }
  | { sessionId: string; status: 'error'; message: string }
  /**
   * The session went away while someone was still holding it — the file
   * changed on disk, or the main process needed the handle back.
   *
   * Distinct from `error` on purpose: nothing failed and reopening resolves
   * it, so the viewer reopens rather than showing a dead end. A consumer that
   * is already showing pages would find out anyway, from a read that returns
   * null; one still waiting on the scan never reads a page and would otherwise
   * wait forever.
   */
  | { sessionId: string; status: 'closed' }

/**
 * One match: which line, and which occurrence on that line.
 *
 * Deliberately not a byte offset. Byte offsets would have to be translated back
 * into character positions against text the renderer already holds, and the
 * translation is exactly where a multi-byte character goes wrong.
 */
export interface LargeFileSearchHit {
  line: number
  ordinal: number
}

/**
 * The end of one in-file search.
 *
 * `hits` is capped for navigation while `total` counts every match in the file,
 * so a query that matches millions of times still reports honestly instead of
 * carrying millions of positions across IPC. `cancelled` is a query the user
 * typed past — the caller should keep showing the newer one.
 */
export type LargeFileSearchResult =
  | {
      status: 'complete'
      query: string
      hits: LargeFileSearchHit[]
      total: number
      /** True when `hits` was cut short and `total` is the larger truth. */
      limited: boolean
    }
  | { status: 'cancelled'; query: string }

/** A count that is still growing. Never render this as a final answer. */
export interface LargeFileSearchProgressEvent {
  sessionId: string
  query: string
  bytesSearched: number
  fileBytes: number
  /** Matches found so far, not the total. */
  total: number
}

// ============================================================================
// Handler Signatures
// ============================================================================

export interface NotesHandlers {
  [NotesChannels.invoke.CREATE]: (
    input: z.infer<typeof NoteCreateSchema>
  ) => Promise<NoteCreateResponse>

  [NotesChannels.invoke.GET]: (id: string) => Promise<Note | null>

  [NotesChannels.invoke.GET_BY_PATH]: (path: string) => Promise<Note | null>

  [NotesChannels.invoke.UPDATE]: (
    input: z.infer<typeof NoteUpdateSchema>
  ) => Promise<NoteUpdateResponse>

  [NotesChannels.invoke.RENAME]: (
    input: z.infer<typeof NoteRenameSchema>
  ) => Promise<NoteUpdateResponse>

  [NotesChannels.invoke.MOVE]: (
    input: z.infer<typeof NoteMoveSchema>
  ) => Promise<NoteUpdateResponse>

  [NotesChannels.invoke.DELETE]: (id: string) => Promise<{ success: boolean; error?: string }>

  [NotesChannels.invoke.LIST]: (input: z.infer<typeof NoteListSchema>) => Promise<NoteListResponse>

  [NotesChannels.invoke.GET_TAGS]: () => Promise<{ tag: string; color: string; count: number }[]>

  [NotesChannels.invoke.GET_LINKS]: (id: string) => Promise<NoteLinksResponse>

  [NotesChannels.invoke.GET_FOLDERS]: () => Promise<string[]>

  [NotesChannels.invoke.CREATE_FOLDER]: (path: string) => Promise<{ success: boolean }>

  [NotesChannels.invoke.RENAME_FOLDER]: (
    oldPath: string,
    newPath: string
  ) => Promise<{ success: boolean }>

  [NotesChannels.invoke.EXISTS]: (titleOrPath: string) => Promise<boolean>

  [NotesChannels.invoke.OPEN_EXTERNAL]: (id: string) => Promise<void>

  [NotesChannels.invoke.REVEAL_IN_FINDER]: (id: string) => Promise<void>

  [NotesChannels.invoke.REVEAL_FOLDER_IN_FINDER]: (folderPath: string) => Promise<void>

  [NotesChannels.invoke.APPLY_TEMPLATE]: (
    input: z.infer<typeof ApplyTemplateSchema>
  ) => Promise<NoteUpdateResponse>

  [NotesChannels.invoke.UNDO_TAG_TEMPLATE]: (
    input: z.infer<typeof UndoTagTemplateSchema>
  ) => Promise<UndoTagTemplateResponse>

  [NotesChannels.invoke.EDIT_ALIASES]: (input: NoteAliasEdit) => Promise<NoteAliasEditResponse>
  [NotesChannels.invoke.GET_UNLINKED_MENTIONS]: (id: string) => Promise<UnlinkedMention[]>
  [NotesChannels.invoke.LINK_MENTION]: (input: NoteLinkMention) => Promise<NoteLinkMentionResponse>

  [NotesChannels.invoke.LARGE_FILE_OPEN]: (noteId: string) => Promise<LargeFileOpenResult>

  /** `null` when the session is gone — after a main restart, or an eviction. */
  [NotesChannels.invoke.LARGE_FILE_READ_LINES]: (
    input: z.infer<typeof LargeFileReadLinesSchema>
  ) => Promise<LargeFileLinesResult | null>

  [NotesChannels.invoke.LARGE_FILE_CLOSE]: (sessionId: string) => Promise<void>

  /** `null` when the session is gone. Partial counts arrive as events. */
  [NotesChannels.invoke.LARGE_FILE_SEARCH]: (
    input: z.infer<typeof LargeFileSearchSchema>
  ) => Promise<LargeFileSearchResult | null>
}

// ============================================================================
// Event Payloads
// ============================================================================

/**
 * Who produced a note event. `sync` is a remote pull or CRDT write-back
 * landing on this device — it has always been emitted at runtime, the union
 * just never admitted it.
 */
export type NoteEventSource = 'internal' | 'external' | 'sync'

export interface NoteCreatedEvent {
  note: NoteListItem
  source: NoteEventSource
}

export interface NoteLinksChangedEvent {
  sourceIds: string[]
  targetIds: string[]
}

export interface NoteUpdatedEvent {
  id: string
  /**
   * The fields this event actually changed. Always present — subscribers read
   * it without guarding, so an emitter that omits it throws in the renderer.
   */
  changes: Partial<Note>
  source: NoteEventSource
}

export interface NoteDeletedEvent {
  id: string
  path: string
  source: NoteEventSource
}

export interface NoteRenamedEvent {
  id: string
  oldPath: string
  newPath: string
  oldTitle: string
  newTitle: string
}

export interface NoteMovedEvent {
  id: string
  oldPath: string
  newPath: string
}

// ============================================================================
// Client API
// ============================================================================

/**
 * Notes service client interface for renderer process
 *
 * @example
 * ```typescript
 * const notes = window.api.notes;
 *
 * // Create a note
 * const result = await notes.create({
 *   title: 'My New Note',
 *   content: '# Hello\n\nThis is my note.',
 *   tags: ['work', 'important']
 * });
 *
 * // List notes
 * const { notes, total } = await notes.list({
 *   sortBy: 'modified',
 *   limit: 50
 * });
 *
 * // Listen for external changes
 * window.api.on('notes:external-change', ({ id, type }) => {
 *   if (type === 'modified' && id === currentNoteId) {
 *     reloadCurrentNote();
 *   }
 * });
 * ```
 */
export interface NotesClientAPI {
  create(input: z.infer<typeof NoteCreateSchema>): Promise<NoteCreateResponse>
  get(id: string): Promise<Note | null>
  getByPath(path: string): Promise<Note | null>
  update(input: z.infer<typeof NoteUpdateSchema>): Promise<NoteUpdateResponse>
  rename(id: string, newTitle: string): Promise<NoteUpdateResponse>
  move(id: string, newFolder: string): Promise<NoteUpdateResponse>
  delete(id: string): Promise<{ success: boolean; error?: string }>
  list(options?: z.infer<typeof NoteListSchema>): Promise<NoteListResponse>
  getTags(): Promise<{ tag: string; color: string; count: number }[]>
  getLinks(id: string): Promise<NoteLinksResponse>
  getFolders(): Promise<string[]>
  createFolder(path: string): Promise<{ success: boolean }>
  exists(titleOrPath: string): Promise<boolean>
  openExternal(id: string): Promise<void>
  revealInFinder(id: string): Promise<void>
  revealFolderInFinder(folderPath: string): Promise<void>
  resolveAttachment(noteId: string, url: string): Promise<AttachmentResolveResult>
  revealAttachmentInFinder(noteId: string, url: string): Promise<void>
  openAttachmentExternal(noteId: string, url: string): Promise<void>
  renameAttachment(noteId: string, url: string, newName: string): Promise<AttachmentRenameResult>
  applyTemplate(input: z.infer<typeof ApplyTemplateSchema>): Promise<NoteUpdateResponse>
  undoTagTemplate(input: z.infer<typeof UndoTagTemplateSchema>): Promise<UndoTagTemplateResponse>
  editAliases(input: NoteAliasEdit): Promise<NoteAliasEditResponse>
  getUnlinkedMentions(id: string): Promise<UnlinkedMention[]>
  linkMention(input: NoteLinkMention): Promise<NoteLinkMentionResponse>
}
