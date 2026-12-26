/**
 * Unified Properties IPC API Contract
 *
 * Handles property operations for both notes and journal entries.
 * Uses a unified approach where entity ID works for any cached entity.
 *
 * @module contracts/properties-api
 */

import { z } from 'zod'

import { PropertiesChannels } from './ipc-channels'
import { PropertyTypes, type PropertyType } from './property-types'
import type { RelationKind } from './relation-uri'

// Re-export channels from the contract-local surface.
export { PropertiesChannels }

// Re-export canonical persisted property types.
export { PropertyTypes, type PropertyType }

// Re-export relation URI types for the resolveRefs response shape.
export type { RelationKind }

// ============================================================================
// Property Types
// ============================================================================

/**
 * Property value as stored and returned from the database.
 */
export interface PropertyValue {
  name: string
  value: unknown
  type: PropertyType
}

// ============================================================================
// Request Schemas
// ============================================================================

/**
 * Schema for getting properties by entity ID.
 */
export const GetPropertiesSchema = z.object({
  entityId: z.string().min(1, 'Entity ID is required')
})

/**
 * Schema for setting properties on an entity.
 */
export const SetPropertiesSchema = z.object({
  entityId: z.string().min(1, 'Entity ID is required'),
  properties: z.record(z.string(), z.unknown())
})

/**
 * Schema for merging values into an entity's properties: the given keys are
 * set, a null value removes its key, every other property stays.
 */
export const MergePropertiesSchema = z.object({
  entityId: z.string().min(1, 'Entity ID is required'),
  values: z.record(z.string(), z.unknown())
})

/**
 * Schema for renaming a property on an entity.
 * Note-only scope: rename only affects the current entity's frontmatter.
 */
export const RenamePropertySchema = z.object({
  entityId: z.string().min(1, 'Entity ID is required'),
  oldName: z.string().min(1, 'Old property name is required'),
  newName: z.string().min(1, 'New property name is required')
})

/** Schema for listing the notes that use one property. */
export const ListNotesWithPropertySchema = z.object({
  name: z.string().min(1, 'Property name is required')
})

/**
 * Schema for resolving relation property URIs to display data.
 */
export const ResolveRefsSchema = z.object({
  uris: z.array(z.string())
})

// ============================================================================
// Response Types
// ============================================================================

/**
 * Response from set properties operation. A set replaces the entity's whole
 * property record: `properties` is the record as stored, `removed` names the
 * properties the set deleted because the call left them out.
 */
export type SetPropertiesResponse =
  | { success: true; properties: Record<string, unknown>; removed: string[] }
  | { success: false; error: string }

/**
 * Response from rename property operation.
 */
export type RenamePropertyResponse = { success: true } | { success: false; error: string }

/**
 * How many notes use a property. A property's type is vault-wide, so a note
 * can hold a value that type cannot show (`rating: good` under a number
 * property); `mismatchCount` counts those notes.
 */
export interface PropertyUsage {
  name: string
  noteCount: number
  mismatchCount: number
}

/** A note that uses a property. `mismatch` marks a value the property's type cannot show. */
export interface PropertyNoteUsage {
  id: string
  title: string
  path: string
  emoji: string | null
  iconColor?: string | null
  mismatch: boolean
}

/**
 * A relation property URI resolved to display data for a chip: a title to
 * render, and whether the target still exists. Order matches the input URI
 * array 1:1 so callers can zip the two together.
 */
export interface ResolvedRelationRef {
  uri: string
  targetType: RelationKind
  targetId: string
  title: string
  subtitle?: string
  exists: boolean
  fileType?: string
  /** Note targets only, and only markdown ones — chips show it instead of the kind icon. */
  emoji?: string
  /** Icon badge background color id for note targets. */
  iconColor?: string | null
  /** Task targets only. Scopes the tasks list when a chip navigates. */
  projectId?: string
  /** Event targets only. The calendar needs the date to move its range before it can focus the event. */
  startAt?: string
  /**
   * Event targets only: the calendar item to focus. A native event is its own
   * id; an external event is its mirror row id, or the native event it was
   * promoted into.
   */
  calendarItemId?: string
  /**
   * Journal targets only: the local ISO date the entry belongs to. It is also
   * the target id — a journal is addressed by its day, not by a row id — and it
   * is what the journal tab's `viewState.date` needs.
   */
  date?: string
}

// ============================================================================
// Inferred Types
// ============================================================================

export type GetPropertiesInput = z.infer<typeof GetPropertiesSchema>
export type SetPropertiesInput = z.infer<typeof SetPropertiesSchema>
export type RenamePropertyInput = z.infer<typeof RenamePropertySchema>
export type ResolveRefsInput = z.infer<typeof ResolveRefsSchema>
