/**
 * Tags IPC API Contract
 *
 * Handles tag management for the sidebar drill-down feature.
 * Provides operations for viewing, pinning, renaming, and deleting tags.
 */

import { z } from 'zod'

// Import and re-export channels from the contract-local surface.
import { TagsChannels } from './ipc-channels'
export { TagsChannels }

// ============================================================================
// Types
// ============================================================================

export interface TagNoteItem {
  id: string
  path: string
  title: string
  created: string
  modified: string
  tags: string[]
  wordCount: number
  isPinned: boolean
  pinnedAt: string | null
  emoji?: string | null
  iconColor?: string | null
}

export interface TagDetail {
  name: string
  color: string
  count: number
  pinnedNotes: TagNoteItem[]
  allNotes: TagNoteItem[]
}

export type TagSortBy = 'modified' | 'created' | 'title'
export type TagSortOrder = 'asc' | 'desc'

// ============================================================================
// Request Schemas
// ============================================================================

export const GetNotesByTagSchema = z.object({
  tag: z.string().min(1),
  sortBy: z.enum(['modified', 'created', 'title']).default('modified'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
  includeDescendants: z.boolean().default(false)
})

export const PinNoteToTagSchema = z.object({
  noteId: z.string().min(1),
  tag: z.string().min(1)
})

export const UnpinNoteFromTagSchema = z.object({
  noteId: z.string().min(1),
  tag: z.string().min(1)
})

export const RenameTagSchema = z.object({
  oldName: z.string().min(1),
  newName: z.string().min(1).max(50),
  /** Tags the `tags:progress` events of this rename; main makes one up when absent. */
  runId: z.string().min(1).max(100).optional()
})

export const UpdateTagColorSchema = z.object({
  tag: z.string().min(1),
  color: z.string().min(1)
})

export const UpdateTagIconSchema = z.object({
  tag: z.string().min(1),
  // Raw emoji "📚" or "icon:Name"; null clears the icon back to the default.
  icon: z.string().min(1).nullable()
})

export const RemoveTagFromNoteSchema = z.object({
  noteId: z.string().min(1),
  tag: z.string().min(1)
})

export const MergeTagSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1)
})

// ============================================================================
// Response Types
// ============================================================================

export interface GetNotesByTagResponse {
  tag: string
  color: string
  count: number
  pinnedNotes: TagNoteItem[]
  unpinnedNotes: TagNoteItem[]
}

export interface TagOperationResponse {
  success: boolean
  error?: string
}

export interface RenameTagResponse extends TagOperationResponse {
  /** Notes the rename wrote. */
  affectedNotes?: number
  /** Notes it could not write; the tag still moved in the index for them. */
  failedNoteIds?: string[]
  /**
   * The new name cannot be written as an inline `#tag` (a space, a leading
   * digit, a non-ASCII letter), so body `#tags` kept the old name.
   */
  bodySkipped?: boolean
}

export interface DeleteTagResponse extends TagOperationResponse {
  affectedNotes?: number
}

export interface MergeTagResponse extends TagOperationResponse {
  affectedItems?: number
}

export interface TagWithCount {
  name: string
  count: number
  color?: string
  icon?: string | null
  categoryId?: string | null
  sortOrder?: number
}

export interface GetAllWithCountsResponse {
  tags: TagWithCount[]
}

// ============================================================================
// Handler Signatures
// ============================================================================

export interface TagsHandlers {
  [TagsChannels.invoke.GET_NOTES_BY_TAG]: (
    input: z.infer<typeof GetNotesByTagSchema>
  ) => Promise<GetNotesByTagResponse>

  [TagsChannels.invoke.PIN_NOTE_TO_TAG]: (
    input: z.infer<typeof PinNoteToTagSchema>
  ) => Promise<TagOperationResponse>

  [TagsChannels.invoke.UNPIN_NOTE_FROM_TAG]: (
    input: z.infer<typeof UnpinNoteFromTagSchema>
  ) => Promise<TagOperationResponse>

  [TagsChannels.invoke.RENAME_TAG]: (
    input: z.infer<typeof RenameTagSchema>
  ) => Promise<RenameTagResponse>

  [TagsChannels.invoke.UPDATE_TAG_COLOR]: (
    input: z.infer<typeof UpdateTagColorSchema>
  ) => Promise<TagOperationResponse>

  [TagsChannels.invoke.UPDATE_TAG_ICON]: (
    input: z.infer<typeof UpdateTagIconSchema>
  ) => Promise<TagOperationResponse>

  [TagsChannels.invoke.DELETE_TAG]: (tag: string) => Promise<DeleteTagResponse>

  [TagsChannels.invoke.REMOVE_TAG_FROM_NOTE]: (
    input: z.infer<typeof RemoveTagFromNoteSchema>
  ) => Promise<TagOperationResponse>

  [TagsChannels.invoke.GET_ALL_WITH_COUNTS]: () => Promise<GetAllWithCountsResponse>

  [TagsChannels.invoke.MERGE_TAG]: (
    input: z.infer<typeof MergeTagSchema>
  ) => Promise<MergeTagResponse>
}

// ============================================================================
// Event Payloads
// ============================================================================

export interface TagRenamedEvent {
  oldName: string
  newName: string
  affectedNotes: number
}

export interface TagColorUpdatedEvent {
  tag: string
  color: string
}

export interface TagDeletedEvent {
  tag: string
  affectedNotes: number
}

export interface TagNotesChangedEvent {
  tag: string
  noteId: string
  action: 'pinned' | 'unpinned' | 'removed' | 'added'
}

// ============================================================================
// Client API
// ============================================================================

/**
 * Tags service client interface for renderer process
 *
 * @example
 * ```typescript
 * const tags = window.api.tags;
 *
 * // Get notes for a tag
 * const { pinnedNotes, unpinnedNotes } = await tags.getNotesByTag({
 *   tag: 'design-systems',
 *   sortBy: 'modified'
 * });
 *
 * // Pin a note
 * await tags.pinNoteToTag({ noteId: 'abc123', tag: 'design-systems' });
 *
 * // Listen for changes
 * window.api.on('tags:notes-changed', ({ tag, noteId, action }) => {
 *   if (tag === currentTag) refreshTagView();
 * });
 * ```
 */
export interface TagsClientAPI {
  getNotesByTag(input: z.infer<typeof GetNotesByTagSchema>): Promise<GetNotesByTagResponse>
  pinNoteToTag(input: z.infer<typeof PinNoteToTagSchema>): Promise<TagOperationResponse>
  unpinNoteFromTag(input: z.infer<typeof UnpinNoteFromTagSchema>): Promise<TagOperationResponse>
  renameTag(input: z.infer<typeof RenameTagSchema>): Promise<RenameTagResponse>
  updateTagColor(input: z.infer<typeof UpdateTagColorSchema>): Promise<TagOperationResponse>
  updateTagIcon(input: z.infer<typeof UpdateTagIconSchema>): Promise<TagOperationResponse>
  deleteTag(tag: string): Promise<DeleteTagResponse>
  removeTagFromNote(input: z.infer<typeof RemoveTagFromNoteSchema>): Promise<TagOperationResponse>
  getAllWithCounts(): Promise<GetAllWithCountsResponse>
  mergeTag(input: z.infer<typeof MergeTagSchema>): Promise<MergeTagResponse>
}
