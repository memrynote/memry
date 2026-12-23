import { eq, and, inArray, sql } from 'drizzle-orm'
import {
  noteCache,
  noteProperties,
  propertyDefinitions,
  type NoteCache,
  type NewNoteProperty,
  type PropertyDefinition,
  type NewPropertyDefinition,
  type PropertyType
} from '@memry/db-schema/schema/notes-cache'
import type { PropertyNoteUsage, PropertyUsage } from '@memry/contracts/properties-api'
import type { IndexDb } from '../../types'
import { serializeValue, deserializeValue, fileValueOf } from './query-helpers'
import { setPropertyRefs } from './property-ref-queries'
import { resolvePropertyType, valueFitsType } from '@main/vault/property-type'

// ============================================================================
// Property Value Operations
// ============================================================================

export interface PropertyValue {
  name: string
  value: unknown
  type: PropertyType
}

/**
 * Where a note's property values come from: `file` when parsed from its
 * frontmatter, `wire` for any other writer (a sync payload, a UI edit that
 * does not go through the file).
 */
export type PropertyValueSource = 'file' | 'wire'

/**
 * Replaces a note's property rows. `yaml_string` records only what a parsed
 * file said; values from the wire or the UI carry no YAML type, because the
 * wire turns a date and a list into text (REVIEW-5738). Their rows leave it
 * NULL and read back as rows older builds wrote.
 */
export function setNoteProperties(
  db: IndexDb,
  noteId: string,
  properties: Record<string, unknown>,
  getType: (name: string, value: unknown) => PropertyType,
  source: PropertyValueSource
): void {
  db.delete(noteProperties).where(eq(noteProperties.noteId, noteId)).run()

  const entries = Object.entries(properties)

  if (entries.length > 0) {
    const propertyRecords: NewNoteProperty[] = entries.map(([name, value]) => {
      const type = getType(name, value)
      ensurePropertyDefinition(db, name, type)
      return {
        noteId,
        name,
        value: serializeValue(value),
        type,
        yamlString: source === 'file' ? typeof value === 'string' : null
      }
    })
    db.insert(noteProperties).values(propertyRecords).run()
  }

  setPropertyRefs(db, noteId, properties)
}

/** Every indexed row of one property, with the note it belongs to. */
export function listNotePropertyRowsByName(
  db: IndexDb,
  name: string
): Array<{ noteId: string; type: string; value: string | null }> {
  return db
    .select({
      noteId: noteProperties.noteId,
      type: noteProperties.type,
      value: noteProperties.value
    })
    .from(noteProperties)
    .where(eq(noteProperties.name, name))
    .all()
}

export function setNotePropertyType(
  db: IndexDb,
  noteId: string,
  name: string,
  type: PropertyType
): void {
  db.update(noteProperties)
    .set({ type })
    .where(and(eq(noteProperties.noteId, noteId), eq(noteProperties.name, name)))
    .run()
}

function notePropertyRows(db: IndexDb, noteId: string) {
  return db
    .select()
    .from(noteProperties)
    .where(eq(noteProperties.noteId, noteId))
    .orderBy(sql`rowid`)
    .all()
}

export function getNoteProperties(db: IndexDb, noteId: string): PropertyValue[] {
  return notePropertyRows(db, noteId).map((row) => ({
    name: row.name,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
    value: deserializeValue(row.value, row.type as PropertyType),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
    type: row.type as PropertyType
  }))
}

/**
 * A note's properties as its file holds them, for a header rebuilt from the
 * index (#5558). `getNoteProperties` keeps the text the properties panel shows
 * instead. A row stores a date or a list as text, so a quoted string that
 * spells one reads back as the date or the list: a value in `file` that stores
 * as the row's text is taken as it is, keeping its YAML type, and a row that
 * records a string (`yamlString`) stays that string. A row older builds wrote
 * records neither (#5721).
 */
export function getNoteFileProperties(
  db: IndexDb,
  noteId: string,
  file: Record<string, unknown> = {}
): Record<string, unknown> {
  return Object.fromEntries(
    notePropertyRows(db, noteId).map((row) => {
      const own = Object.hasOwn(file, row.name) ? file[row.name] : undefined
      if (own !== undefined && serializeValue(own) === row.value) return [row.name, own]
      if (row.yamlString) return [row.name, row.value]
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
      return [row.name, fileValueOf(row.value, row.type as PropertyType)]
    })
  )
}

export function getNotePropertiesAsRecord(db: IndexDb, noteId: string): Record<string, unknown> {
  const properties = getNoteProperties(db, noteId)
  const result: Record<string, unknown> = {}
  for (const prop of properties) {
    result[prop.name] = prop.value
  }
  return result
}

export function getPropertiesForNotes(
  db: IndexDb,
  noteIds: string[]
): Map<string, Record<string, unknown>> {
  if (noteIds.length === 0) {
    return new Map()
  }

  const results = db
    .select({
      noteId: noteProperties.noteId,
      name: noteProperties.name,
      value: noteProperties.value,
      type: noteProperties.type
    })
    .from(noteProperties)
    .where(inArray(noteProperties.noteId, noteIds))
    .all()

  const propsMap = new Map<string, Record<string, unknown>>()

  for (const noteId of noteIds) {
    propsMap.set(noteId, {})
  }

  for (const row of results) {
    const props = propsMap.get(row.noteId)
    if (props) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
      props[row.name] = deserializeValue(row.value, row.type as PropertyType)
    }
  }

  return propsMap
}

/** Every property name in the index, with its note count and mismatched values. */
export function listPropertyUsage(db: IndexDb): PropertyUsage[] {
  const usage = new Map<string, PropertyUsage>()
  const rows = db
    .select({ name: noteProperties.name, type: noteProperties.type, value: noteProperties.value })
    .from(noteProperties)
    .all()
  for (const row of rows) {
    const entry = usage.get(row.name) ?? { name: row.name, noteCount: 0, mismatchCount: 0 }
    entry.noteCount++
    if (!valueFitsType(row.type, row.value)) entry.mismatchCount++
    usage.set(row.name, entry)
  }
  return [...usage.values()]
}

/** The notes that use one property, by title. */
export function listNotesWithProperty(db: IndexDb, name: string): PropertyNoteUsage[] {
  return db
    .select({
      id: noteCache.id,
      title: noteCache.title,
      path: noteCache.path,
      emoji: noteCache.emoji,
      iconColor: noteCache.iconColor,
      type: noteProperties.type,
      value: noteProperties.value
    })
    .from(noteProperties)
    .innerJoin(noteCache, eq(noteCache.id, noteProperties.noteId))
    .where(eq(noteProperties.name, name))
    .orderBy(sql`${noteCache.title} COLLATE NOCASE`)
    .all()
    .map(({ type, value, ...note }) => ({
      ...note,
      emoji: note.emoji ?? null,
      iconColor: note.iconColor ?? null,
      mismatch: !valueFitsType(type, value)
    }))
}

export function deleteNoteProperties(db: IndexDb, noteId: string): void {
  db.delete(noteProperties).where(eq(noteProperties.noteId, noteId)).run()
}

export function filterNotesByProperty(
  db: IndexDb,
  propertyName: string,
  propertyValue: string
): NoteCache[] {
  const noteIds = db
    .select({ noteId: noteProperties.noteId })
    .from(noteProperties)
    .where(and(eq(noteProperties.name, propertyName), eq(noteProperties.value, propertyValue)))
    .all()
    .map((r) => r.noteId)

  if (noteIds.length === 0) {
    return []
  }

  return db.select().from(noteCache).where(inArray(noteCache.id, noteIds)).all()
}

// ============================================================================
// Property Definitions
// ============================================================================

export function getPropertyDefinition(db: IndexDb, name: string): PropertyDefinition | undefined {
  return db.select().from(propertyDefinitions).where(eq(propertyDefinitions.name, name)).get()
}

export function insertPropertyDefinition(
  db: IndexDb,
  definition: NewPropertyDefinition
): PropertyDefinition {
  return db.insert(propertyDefinitions).values(definition).returning().get()
}

export function updatePropertyDefinition(
  db: IndexDb,
  name: string,
  updates: Partial<Omit<PropertyDefinition, 'name' | 'createdAt'>>
): PropertyDefinition | undefined {
  return db
    .update(propertyDefinitions)
    .set(updates)
    .where(eq(propertyDefinitions.name, name))
    .returning()
    .get()
}

export function deletePropertyDefinition(db: IndexDb, name: string): void {
  db.delete(propertyDefinitions).where(eq(propertyDefinitions.name, name)).run()
}

export function getAllPropertyDefinitions(db: IndexDb): PropertyDefinition[] {
  return db.select().from(propertyDefinitions).all()
}

export function ensurePropertyDefinition(
  db: IndexDb,
  name: string,
  inferredType: PropertyType
): PropertyDefinition {
  const existing = getPropertyDefinition(db, name)
  if (existing) {
    return existing
  }
  const result = insertPropertyDefinition(db, {
    name,
    type: inferredType,
    options: null,
    defaultValue: null,
    color: null
  })
  return result
}

export function getPropertyType(
  db: IndexDb,
  name: string,
  value: unknown,
  inferFn: (name: string, value: unknown) => PropertyType
): PropertyType {
  // Storage-aware wrapper: look up this DB's stored definition and hand it to
  // the shared ladder, which owns every precedence rule (reserved `project`
  // name, structural `relation` value, stored definition, inference).
  const definition = getPropertyDefinition(db, name)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
  return resolvePropertyType(name, value, definition?.type as PropertyType | undefined, inferFn)
}
