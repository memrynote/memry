/**
 * Saved Filters service client: the saved-filter commands (`commands/saved_filters.rs`) in the
 * shapes of Electron's `saved-filters:*` channels. A missing filter answers
 * `{ success: false, error }`; a refused input or a storage failure rejects, as Electron's
 * validated handlers do.
 *
 * @module services/saved-filters-service
 */

import type { TaskFilterGroup } from '@memry/domain-tasks/filtering'
import {
  commands,
  events,
  type SavedFilterMutation,
  type SavedFilterView,
  type Value
} from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'

// ============================================================================
// Types
// ============================================================================

export interface DueDateFilter {
  type:
    | 'any'
    | 'none'
    | 'overdue'
    | 'today'
    | 'tomorrow'
    | 'this-week'
    | 'next-week'
    | 'this-month'
    | 'custom'
  customStart?: string | null
  customEnd?: string | null
}

export interface TaskFiltersConfig {
  search: string
  projectIds: string[]
  priorities: Array<'urgent' | 'high' | 'medium' | 'low' | 'none'>
  tags: string[]
  dueDate: DueDateFilter
  statusIds: string[]
  completion: 'active' | 'completed' | 'all' | 'archived'
  repeatType: 'all' | 'repeating' | 'one-time'
  hasTime: 'all' | 'with-time' | 'without-time'
  /** Folders (subfolders included) whose notes' tasks match; absent on older rows. */
  folderPaths?: string[]
  /** Notes whose tasks match; absent on older rows. */
  noteIds?: string[]
}

export interface TaskSortConfig {
  field:
    | 'dueDate'
    | 'priority'
    | 'status'
    | 'createdAt'
    | 'title'
    | 'project'
    | 'completedAt'
    | 'folder'
    | 'note'
  direction: 'asc' | 'desc'
}

export interface SavedFilterConfig {
  filters: TaskFiltersConfig
  sort?: TaskSortConfig
  starred?: boolean
}

export interface SavedFilter {
  id: string
  name: string
  config: SavedFilterConfig
  /** Advanced rules beside `config`; null when the filter has none. */
  expression: TaskFilterGroup | null
  position: number
  createdAt: string
}

export interface SavedFilterCreateInput {
  name: string
  config: SavedFilterConfig
  expression?: TaskFilterGroup | null
}

export interface SavedFilterUpdateInput {
  id: string
  name?: string
  /** Merged key by key into the stored config, so keys a newer build wrote survive. */
  config?: SavedFilterConfig
  starred?: boolean
  expression?: TaskFilterGroup | null
  position?: number
}

// ============================================================================
// Wire Shapes
// ============================================================================

// `config` and `expression` cross the command boundary as untyped JSON, verbatim as this or a peer's build
// wrote it from SavedFilterConfigSchema and TaskFilterGroupSchema; the renderer reads it with defaults.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the caller's assertion about the stored JSON's shape
function fromJson<T>(value: Value): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above: stored from the saved-filter schemas
  return value as T
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- any plain JSON object the command carries as is
function toJson<T>(value: T): Value {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a SavedFilterConfig or TaskFilterGroup is plain JSON
  return value as Value
}

/** A filter as stored. */
function toSavedFilter(view: SavedFilterView): SavedFilter {
  return {
    ...view,
    config: fromJson<SavedFilterConfig>(view.config),
    expression: view.expression === null ? null : fromJson<TaskFilterGroup>(view.expression)
  }
}

function toMutation({ success, savedFilter, error }: SavedFilterMutation): {
  success: boolean
  savedFilter: SavedFilter | null
  error?: string
} {
  return {
    success,
    savedFilter: savedFilter ? toSavedFilter(savedFilter) : null,
    ...(error ? { error } : {})
  }
}

function toResult({ success, error }: { success: boolean; error?: string | null }): {
  success: boolean
  error?: string
} {
  return error ? { success, error } : { success }
}

// ============================================================================
// Service Methods
// ============================================================================

export const savedFiltersService = {
  /**
   * List all saved filters
   */
  list: async (): Promise<{ savedFilters: SavedFilter[] }> => {
    const { savedFilters } = await commands.savedFiltersList()
    return { savedFilters: savedFilters.map(toSavedFilter) }
  },

  /**
   * Create a new saved filter
   */
  create: async ({
    expression,
    ...input
  }: SavedFilterCreateInput): Promise<{
    success: boolean
    savedFilter: SavedFilter | null
    error?: string
  }> =>
    toMutation(
      await commands.savedFiltersCreate({
        name: input.name,
        config: toJson(input.config),
        ...(expression === undefined ? {} : { expression: expression && toJson(expression) })
      })
    ),

  /**
   * Update an existing saved filter
   */
  update: async ({
    config,
    expression,
    ...input
  }: SavedFilterUpdateInput): Promise<{
    success: boolean
    savedFilter: SavedFilter | null
    error?: string
  }> =>
    toMutation(
      await commands.savedFiltersUpdate({
        ...input,
        ...(config === undefined ? {} : { config: toJson(config) }),
        ...(expression === undefined ? {} : { expression: expression && toJson(expression) })
      })
    ),

  /**
   * Delete a saved filter
   */
  delete: async (id: string): Promise<{ success: boolean; error?: string }> =>
    toResult(await commands.savedFiltersDelete(id)),

  /**
   * Reorder saved filters
   */
  reorder: async (
    ids: string[],
    positions: number[]
  ): Promise<{ success: boolean; error?: string }> =>
    toResult(await commands.savedFiltersReorder({ ids, positions }))
}

// ============================================================================
// Event Subscription Helpers
// ============================================================================

/**
 * Subscribe to saved filter created events
 */
export function onSavedFilterCreated(
  callback: (event: { savedFilter: SavedFilter }) => void,
  onListening?: () => void
): () => void {
  return subscribeToEvent(
    events.savedFilterCreatedEvent,
    ({ savedFilter }) => callback({ savedFilter: toSavedFilter(savedFilter) }),
    onListening
  )
}

/**
 * Subscribe to saved filter updated events
 */
export function onSavedFilterUpdated(
  callback: (event: { id: string; savedFilter: SavedFilter }) => void,
  onListening?: () => void
): () => void {
  return subscribeToEvent(
    events.savedFilterUpdatedEvent,
    ({ id, savedFilter }) => callback({ id, savedFilter: toSavedFilter(savedFilter) }),
    onListening
  )
}

/**
 * Subscribe to saved filter deleted events
 */
export function onSavedFilterDeleted(
  callback: (event: { id: string }) => void,
  onListening?: () => void
): () => void {
  return subscribeToEvent(events.savedFilterDeletedEvent, callback, onListening)
}

// Default export
export default savedFiltersService
