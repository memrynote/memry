/**
 * Project and Status query functions for Drizzle ORM.
 * These queries operate on data.db (source of truth for projects).
 *
 * @module db/queries/projects
 */

import { nanoid } from 'nanoid'
import { eq, asc, and, or, ne, isNull, inArray, sql, count } from 'drizzle-orm'
import { projects, type Project, type NewProject } from '@memry/db-schema/schema/projects'
import { statuses, type Status, type NewStatus } from '@memry/db-schema/schema/statuses'
import { tasks } from '@memry/db-schema/schema/tasks'
import { projectLinks, type ProjectLink } from '@memry/db-schema/schema/project-links'
import { noteMetadata } from '@memry/db-schema/schema/note-metadata'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import type {
  ProjectContents,
  ProjectLinkedEvent,
  ProjectLinkedFile,
  ProjectLinkedNote
} from '@memry/domain-tasks'
import type { DataDb } from '../types'
import type { DrizzleDb } from '@memry/db-schema/drizzle-db'

// ============================================================================
// Project CRUD
// ============================================================================

/**
 * Insert a new project.
 */
export function insertProject(db: DataDb, project: NewProject): Project {
  return db.insert(projects).values(project).returning().get()
}

/**
 * Update an existing project.
 */
export function updateProject(
  db: DataDb,
  id: string,
  updates: Partial<Omit<Project, 'id' | 'createdAt'>>
): Project | undefined {
  return db
    .update(projects)
    .set({
      ...updates,
      modifiedAt: new Date().toISOString()
    })
    .where(eq(projects.id, id))
    .returning()
    .get()
}

/**
 * Delete a project by ID.
 * Note: This will cascade delete all tasks and statuses in the project.
 */
export function deleteProject(db: DataDb, id: string): void {
  // Don't allow deleting the inbox
  const project = getProjectById(db, id)
  if (project?.isInbox) {
    throw new Error('Cannot delete the inbox project')
  }

  db.delete(projects).where(eq(projects.id, id)).run()
}

/**
 * Get a project by ID.
 */
export function getProjectById(db: DataDb, id: string): Project | undefined {
  return db.select().from(projects).where(eq(projects.id, id)).get()
}

/**
 * True when the id resolves to a markdown note — the one item kind whose project
 * links are derived from frontmatter. Keys off `file_type`, not the caller's
 * `item_type`: a binary file can carry `item_type: 'note'` from before a
 * conversion, and treating it as frontmatter-owned would drop its link.
 */
export function isMarkdownNote(db: DrizzleDb, itemId: string): boolean {
  const row = db
    .select({ fileType: noteMetadata.fileType })
    .from(noteMetadata)
    .where(eq(noteMetadata.id, itemId))
    .get()
  return row?.fileType === 'markdown'
}

/**
 * Check if a project exists.
 */
export function projectExists(db: DataDb, id: string): boolean {
  const result = db.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).get()
  return result !== undefined
}

/**
 * Get the inbox project.
 */
export function getInboxProject(db: DataDb): Project | undefined {
  return db.select().from(projects).where(eq(projects.isInbox, true)).get()
}

// ============================================================================
// Project Listing
// ============================================================================

/**
 * List all projects (excluding archived by default).
 */
export function listProjects(db: DataDb, includeArchived: boolean = false): Project[] {
  let query = db.select().from(projects)

  if (!includeArchived) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- drizzle where() narrows the builder type; assertion restores the dynamic-query type
    query = query.where(isNull(projects.archivedAt)) as typeof query
  }

  return query.orderBy(asc(projects.position)).all()
}

/**
 * Project with task statistics.
 */
export interface ProjectWithStats extends Project {
  taskCount: number
  completedCount: number
  overdueCount: number
}

/**
 * Get all projects with task statistics.
 */
export function getProjectsWithStats(
  db: DataDb,
  includeArchived: boolean = false
): ProjectWithStats[] {
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  const projectList = listProjects(db, includeArchived)
  if (projectList.length === 0) return []

  const statsRows = db
    .select({
      projectId: tasks.projectId,
      taskCount: count(),
      completedCount: sql<number>`sum(case when ${tasks.completedAt} is not null then 1 else 0 end)`,
      overdueCount: sql<number>`sum(case when ${tasks.dueDate} < ${today} and ${tasks.completedAt} is null then 1 else 0 end)`
    })
    .from(tasks)
    .where(isNull(tasks.archivedAt))
    .groupBy(tasks.projectId)
    .all()

  const statsMap = new Map(statsRows.map((r) => [r.projectId, r]))

  return projectList.map((project) => {
    const stats = statsMap.get(project.id)
    return {
      ...project,
      taskCount: stats?.taskCount ?? 0,
      completedCount: stats?.completedCount ?? 0,
      overdueCount: stats?.overdueCount ?? 0
    }
  })
}

// ============================================================================
// Project Actions
// ============================================================================

/**
 * Archive a project.
 */
export function archiveProject(db: DataDb, id: string): Project | undefined {
  const project = getProjectById(db, id)
  if (project?.isInbox) {
    throw new Error('Cannot archive the inbox project')
  }

  return db
    .update(projects)
    .set({
      archivedAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString()
    })
    .where(eq(projects.id, id))
    .returning()
    .get()
}

/**
 * Unarchive a project.
 */
export function unarchiveProject(db: DataDb, id: string): Project | undefined {
  return db
    .update(projects)
    .set({
      archivedAt: null,
      modifiedAt: new Date().toISOString()
    })
    .where(eq(projects.id, id))
    .returning()
    .get()
}

/**
 * Reorder projects by updating their positions.
 */
export function reorderProjects(db: DataDb, projectIds: string[], positions: number[]): void {
  if (projectIds.length !== positions.length) {
    throw new Error('projectIds and positions arrays must have the same length')
  }

  db.transaction((tx) => {
    const now = new Date().toISOString()
    for (let i = 0; i < projectIds.length; i++) {
      tx.update(projects)
        .set({ position: positions[i], modifiedAt: now })
        .where(eq(projects.id, projectIds[i]))
        .run()
    }
  })
}

/**
 * Get the next available position for a new project.
 */
export function getNextProjectPosition(db: DataDb): number {
  const result = db
    .select({ maxPosition: sql<number>`max(${projects.position})` })
    .from(projects)
    .get()

  return (result?.maxPosition ?? -1) + 1
}

// ============================================================================
// Status CRUD
// ============================================================================

/**
 * Insert a new status.
 */
export function insertStatus(db: DataDb, status: NewStatus): Status {
  return db.insert(statuses).values(status).returning().get()
}

/**
 * Update an existing status.
 */
export function updateStatus(
  db: DataDb,
  id: string,
  updates: Partial<Omit<Status, 'id' | 'projectId' | 'createdAt'>>
): Status | undefined {
  return db.update(statuses).set(updates).where(eq(statuses.id, id)).returning().get()
}

/**
 * Delete a status by ID.
 * Tasks with this status will have their statusId set to null (onDelete: 'set null').
 */
export function deleteStatus(db: DataDb, id: string): void {
  db.delete(statuses).where(eq(statuses.id, id)).run()
}

/**
 * Get a status by ID.
 */
export function getStatusById(db: DataDb, id: string): Status | undefined {
  return db.select().from(statuses).where(eq(statuses.id, id)).get()
}

// ============================================================================
// Status Listing
// ============================================================================

/**
 * Get all statuses for a project.
 */
export function getStatusesByProject(db: DataDb, projectId: string): Status[] {
  return db
    .select()
    .from(statuses)
    .where(eq(statuses.projectId, projectId))
    .orderBy(asc(statuses.position))
    .all()
}

/**
 * Get the default status for a project.
 */
export function getDefaultStatus(db: DataDb, projectId: string): Status | undefined {
  return db
    .select()
    .from(statuses)
    .where(and(eq(statuses.projectId, projectId), eq(statuses.isDefault, true)))
    .get()
}

/**
 * Get the "done" status for a project.
 */
export function getDoneStatus(db: DataDb, projectId: string): Status | undefined {
  return db
    .select()
    .from(statuses)
    .where(and(eq(statuses.projectId, projectId), eq(statuses.isDone, true)))
    .get()
}

/**
 * Get an equivalent status in a project based on status type.
 * Returns the first matching status or the default status as fallback.
 */
export function getEquivalentStatus(
  db: DataDb,
  targetProjectId: string,
  sourceStatus: Status | undefined
): Status | undefined {
  if (!sourceStatus) {
    // No source status, return default
    return getDefaultStatus(db, targetProjectId)
  }

  // If source is a "done" status, find the done status in target project
  if (sourceStatus.isDone) {
    const doneStatus = getDoneStatus(db, targetProjectId)
    if (doneStatus) return doneStatus
  }

  // If source is the default/todo status, find the default in target project
  if (sourceStatus.isDefault) {
    const defaultStatus = getDefaultStatus(db, targetProjectId)
    if (defaultStatus) return defaultStatus
  }

  // For in-progress statuses, find a non-default, non-done status
  // or fall back to default
  const targetStatuses = getStatusesByProject(db, targetProjectId)
  const inProgressStatus = targetStatuses.find((s) => !s.isDefault && !s.isDone)
  if (inProgressStatus) return inProgressStatus

  // Final fallback: return the default status
  return getDefaultStatus(db, targetProjectId)
}

// ============================================================================
// Status Actions
// ============================================================================

/**
 * Reorder statuses by updating their positions.
 */
export function reorderStatuses(db: DataDb, statusIds: string[], positions: number[]): void {
  if (statusIds.length !== positions.length) {
    throw new Error('statusIds and positions arrays must have the same length')
  }

  db.transaction((tx) => {
    for (let i = 0; i < statusIds.length; i++) {
      tx.update(statuses).set({ position: positions[i] }).where(eq(statuses.id, statusIds[i])).run()
    }
  })
}

/**
 * Get the next available position for a new status in a project.
 */
export function getNextStatusPosition(db: DataDb, projectId: string): number {
  const result = db
    .select({ maxPosition: sql<number>`max(${statuses.position})` })
    .from(statuses)
    .where(eq(statuses.projectId, projectId))
    .get()

  return (result?.maxPosition ?? -1) + 1
}

/**
 * Set a status as the default for a project (unsets previous default).
 */
export function setDefaultStatus(db: DataDb, projectId: string, statusId: string): void {
  // Unset current default
  db.update(statuses)
    .set({ isDefault: false })
    .where(and(eq(statuses.projectId, projectId), eq(statuses.isDefault, true)))
    .run()

  // Set new default
  db.update(statuses).set({ isDefault: true }).where(eq(statuses.id, statusId)).run()
}

/**
 * Set a status as the "done" status for a project (unsets previous done).
 */
export function setDoneStatus(db: DataDb, projectId: string, statusId: string): void {
  // Unset current done status
  db.update(statuses)
    .set({ isDone: false })
    .where(and(eq(statuses.projectId, projectId), eq(statuses.isDone, true)))
    .run()

  // Set new done status
  db.update(statuses).set({ isDone: true }).where(eq(statuses.id, statusId)).run()
}

// ============================================================================
// Project with Statuses (Combined)
// ============================================================================

/**
 * Project with its statuses.
 */
export interface ProjectWithStatuses extends Project {
  statuses: Status[]
}

/**
 * Get a project with all its statuses.
 */
export function getProjectWithStatuses(db: DataDb, id: string): ProjectWithStatuses | undefined {
  const project = getProjectById(db, id)
  if (!project) {
    return undefined
  }

  const projectStatuses = getStatusesByProject(db, id)

  return {
    ...project,
    statuses: projectStatuses
  }
}

/**
 * Get all projects with their statuses.
 */
export function getProjectsWithStatuses(
  db: DataDb,
  includeArchived: boolean = false
): ProjectWithStatuses[] {
  const projectList = listProjects(db, includeArchived)
  if (projectList.length === 0) return []

  const allStatuses = db.select().from(statuses).orderBy(asc(statuses.position)).all()

  const statusesByProject = new Map<string, Status[]>()
  for (const status of allStatuses) {
    const list = statusesByProject.get(status.projectId) ?? []
    list.push(status)
    statusesByProject.set(status.projectId, list)
  }

  return projectList.map((project) => ({
    ...project,
    statuses: statusesByProject.get(project.id) ?? []
  }))
}

// ============================================================================
// Bulk Operations
// ============================================================================

/**
 * Create default statuses for a new project.
 */
export function createDefaultStatuses(db: DataDb, projectId: string): Status[] {
  const todoStatus = insertStatus(db, {
    id: `${projectId}-todo`,
    projectId,
    name: 'To Do',
    color: '#6b7280',
    position: 0,
    isDefault: true,
    isDone: false
  })

  const inProgressStatus = insertStatus(db, {
    id: `${projectId}-in-progress`,
    projectId,
    name: 'In Progress',
    color: '#F59E0B',
    position: 1,
    isDefault: false,
    isDone: false
  })

  const doneStatus = insertStatus(db, {
    id: `${projectId}-done`,
    projectId,
    name: 'Done',
    color: '#22c55e',
    position: 2,
    isDefault: false,
    isDone: true
  })

  return [todoStatus, inProgressStatus, doneStatus]
}

export function createCustomStatuses(
  db: DataDb,
  projectId: string,
  inputs: Array<{
    name: string
    color: string
    type: 'todo' | 'in_progress' | 'done'
    order: number
  }>
): Status[] {
  return inputs.map((input) =>
    insertStatus(db, {
      id: `${projectId}-${input.order}`,
      projectId,
      name: input.name,
      color: input.color,
      position: input.order,
      isDefault: input.type === 'todo' && input.order === 0,
      isDone: input.type === 'done'
    })
  )
}

/**
 * Reconcile project statuses against a new set of inputs.
 * Creates, updates, or deletes statuses to match the incoming list.
 */
export function reconcileProjectStatuses(
  db: DataDb,
  projectId: string,
  inputs: Array<{
    id?: string
    name: string
    color: string
    type: 'todo' | 'in_progress' | 'done'
    order: number
  }>
): void {
  const existing = getStatusesByProject(db, projectId)
  const existingIds = new Set(existing.map((s) => s.id))
  const inputIds = new Set(inputs.filter((s) => s.id).map((s) => s.id!))

  for (const ex of existing) {
    if (!inputIds.has(ex.id)) {
      deleteStatus(db, ex.id)
    }
  }

  for (const input of inputs) {
    const isDefault = input.type === 'todo' && input.order === 0
    const isDone = input.type === 'done'

    if (input.id && existingIds.has(input.id)) {
      updateStatus(db, input.id, {
        name: input.name,
        color: input.color,
        position: input.order,
        isDefault,
        isDone
      })
    } else {
      insertStatus(db, {
        id: nanoid(),
        projectId,
        name: input.name,
        color: input.color,
        position: input.order,
        isDefault,
        isDone
      })
    }
  }
}

/**
 * Count tasks in a status.
 */
export function countTasksInStatus(db: DataDb, statusId: string): number {
  const result = db.select({ count: count() }).from(tasks).where(eq(tasks.statusId, statusId)).get()

  return result?.count ?? 0
}

// ============================================================================
// Project Links
// ============================================================================

/**
 * Link an item (note, calendar event, or file) to a project.
 */
export function insertProjectLink(
  db: DataDb,
  link: { id: string; projectId: string; itemType: string; itemId: string }
): ProjectLink {
  return db.insert(projectLinks).values(link).returning().get()
}

/**
 * Unlink an item from a project.
 */
export function deleteProjectLink(
  db: DataDb,
  projectId: string,
  itemType: string,
  itemId: string
): void {
  db.delete(projectLinks)
    .where(
      and(
        eq(projectLinks.projectId, projectId),
        eq(projectLinks.itemType, itemType),
        eq(projectLinks.itemId, itemId)
      )
    )
    .run()
}

/**
 * Get a single project link by its (projectId, itemType, itemId) tuple.
 */
export function getProjectLink(
  db: DataDb,
  projectId: string,
  itemType: string,
  itemId: string
): ProjectLink | undefined {
  return db
    .select()
    .from(projectLinks)
    .where(
      and(
        eq(projectLinks.projectId, projectId),
        eq(projectLinks.itemType, itemType),
        eq(projectLinks.itemId, itemId)
      )
    )
    .get()
}

/**
 * A project's link to one item, matched without `item_type`. Frontmatter-owned
 * rows are identified by the note they point at, so a stale `item_type` on the
 * local row (or on the incoming entry) must not hide it.
 */
export function getProjectLinkForItem(
  db: DrizzleDb,
  projectId: string,
  itemId: string
): ProjectLink | undefined {
  return db
    .select()
    .from(projectLinks)
    .where(and(eq(projectLinks.projectId, projectId), eq(projectLinks.itemId, itemId)))
    .get()
}

/**
 * List all items linked to a project.
 */
export function getProjectLinks(db: DataDb, projectId: string): ProjectLink[] {
  return db
    .select()
    .from(projectLinks)
    .where(eq(projectLinks.projectId, projectId))
    .orderBy(asc(projectLinks.position), asc(projectLinks.createdAt))
    .all()
}

/**
 * A project's links minus the frontmatter-owned ones. Markdown-note membership
 * rides along in the note payload; carrying it here too would let a project pull
 * delete rows the local frontmatter had just derived.
 */
export function listTableOwnedProjectLinks(db: DrizzleDb, projectId: string): ProjectLink[] {
  return db
    .select()
    .from(projectLinks)
    .leftJoin(noteMetadata, eq(noteMetadata.id, projectLinks.itemId))
    .where(
      and(
        eq(projectLinks.projectId, projectId),
        or(isNull(noteMetadata.id), ne(noteMetadata.fileType, 'markdown'))
      )
    )
    .all()
    .map((row) => row.project_links)
}

/**
 * Pin or unpin a linked item. Unpinning keeps the link — only the hub's
 * overview rail changes. Bumps the project so the change rides the next push.
 */
export function setProjectLinkPinned(
  db: DataDb,
  projectId: string,
  itemId: string,
  pinned: boolean
): void {
  db.update(projectLinks)
    .set({ pinned: pinned ? 1 : 0 })
    .where(and(eq(projectLinks.projectId, projectId), eq(projectLinks.itemId, itemId)))
    .run()
  db.update(projects)
    .set({ modifiedAt: new Date().toISOString() })
    .where(eq(projects.id, projectId))
    .run()
}

/**
 * Resolve everything a project links to in one pass, for the project hub.
 *
 * Inner joins do the orphan filtering: a link whose note or event was deleted
 * elsewhere simply produces no row, so callers never see a half-resolved item.
 */
export function getProjectContents(db: DataDb, projectId: string): ProjectContents {
  const noteRows = db
    .select({
      id: noteMetadata.id,
      title: noteMetadata.title,
      emoji: noteMetadata.emoji,
      iconColor: noteMetadata.iconColor,
      fileType: noteMetadata.fileType,
      mimeType: noteMetadata.mimeType,
      fileSize: noteMetadata.fileSize,
      modifiedAt: noteMetadata.modifiedAt,
      pinned: projectLinks.pinned
    })
    .from(projectLinks)
    .innerJoin(noteMetadata, eq(noteMetadata.id, projectLinks.itemId))
    .where(
      and(eq(projectLinks.projectId, projectId), inArray(projectLinks.itemType, ['note', 'file']))
    )
    .orderBy(asc(projectLinks.position), asc(noteMetadata.title))
    .all()

  const eventRows = db
    .select({
      id: calendarEvents.id,
      title: calendarEvents.title,
      startAt: calendarEvents.startAt,
      endAt: calendarEvents.endAt,
      isAllDay: calendarEvents.isAllDay
    })
    .from(projectLinks)
    .innerJoin(calendarEvents, eq(calendarEvents.id, projectLinks.itemId))
    .where(and(eq(projectLinks.projectId, projectId), eq(projectLinks.itemType, 'calendar_event')))
    .orderBy(asc(calendarEvents.startAt))
    .all()

  // `item_type` records what the user linked; `file_type` is what the row
  // actually is. Trust the row — a link written before a file was converted
  // would otherwise land in the wrong list.
  const notes: ProjectLinkedNote[] = noteRows
    .filter((row) => row.fileType === 'markdown')
    .map((row) => ({
      id: row.id,
      title: row.title,
      emoji: row.emoji,
      iconColor: row.iconColor,
      modifiedAt: row.modifiedAt,
      pinned: row.pinned === 1
    }))

  const files: ProjectLinkedFile[] = noteRows
    .filter((row) => row.fileType !== 'markdown')
    .map((row) => ({
      id: row.id,
      title: row.title,
      fileType: row.fileType,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      modifiedAt: row.modifiedAt
    }))

  const events: ProjectLinkedEvent[] = eventRows.map((row) => ({
    id: row.id,
    title: row.title,
    startAt: row.startAt,
    endAt: row.endAt,
    isAllDay: row.isAllDay
  }))

  return {
    notes,
    files,
    events,
    counts: { notes: notes.length, files: files.length, events: events.length }
  }
}

export interface ProjectLinkCounts {
  notes: number
  files: number
  events: number
}

/**
 * Linked-item counts for every project in one pass, for callers that list
 * projects and would otherwise run `getProjectContents` per row.
 *
 * Same inner joins and same `file_type` split as `getProjectContents`, for the
 * same reason: a count that includes orphaned links would promise items the
 * hub does not show. Projects with no links are absent from the map.
 */
export function getProjectLinkCounts(db: DataDb): Map<string, ProjectLinkCounts> {
  const noteRows = db
    .select({
      projectId: projectLinks.projectId,
      fileType: noteMetadata.fileType,
      total: count()
    })
    .from(projectLinks)
    .innerJoin(noteMetadata, eq(noteMetadata.id, projectLinks.itemId))
    .where(inArray(projectLinks.itemType, ['note', 'file']))
    .groupBy(projectLinks.projectId, noteMetadata.fileType)
    .all()

  const eventRows = db
    .select({ projectId: projectLinks.projectId, total: count() })
    .from(projectLinks)
    .innerJoin(calendarEvents, eq(calendarEvents.id, projectLinks.itemId))
    .where(eq(projectLinks.itemType, 'calendar_event'))
    .groupBy(projectLinks.projectId)
    .all()

  const counts = new Map<string, ProjectLinkCounts>()
  const entryFor = (projectId: string): ProjectLinkCounts => {
    const existing = counts.get(projectId)
    if (existing) return existing
    const created = { notes: 0, files: 0, events: 0 }
    counts.set(projectId, created)
    return created
  }

  for (const row of noteRows) {
    const entry = entryFor(row.projectId)
    if (row.fileType === 'markdown') entry.notes += row.total
    else entry.files += row.total
  }

  for (const row of eventRows) {
    entryFor(row.projectId).events += row.total
  }

  return counts
}

/**
 * Set (or clear) a project's home note.
 */
export function updateProjectHomeNote(db: DataDb, projectId: string, noteId: string | null): void {
  db.update(projects)
    .set({ homeNoteId: noteId, modifiedAt: new Date().toISOString() })
    .where(eq(projects.id, projectId))
    .run()
}

/**
 * List the projects a given item (note, calendar event, or file) belongs to.
 *
 * Ordered oldest link first, same as `getProjectLinks`. Consumers that render a
 * single-select control over this many-to-many table treat the first row as the
 * item's project, so an unordered result would let an unrelated write reshuffle
 * what the UI calls "the" project.
 */
export function getProjectsForItem(db: DataDb, itemType: string, itemId: string) {
  return db
    .select({
      id: projects.id,
      name: projects.name,
      color: projects.color,
      icon: projects.icon
    })
    .from(projectLinks)
    .innerJoin(projects, eq(projectLinks.projectId, projects.id))
    .where(and(eq(projectLinks.itemType, itemType), eq(projectLinks.itemId, itemId)))
    .orderBy(asc(projectLinks.createdAt), asc(projectLinks.id))
    .all()
}

/**
 * Delete every project link that points at a given item (across all projects).
 * Returns the distinct project ids that lost at least one link, so callers can
 * re-enqueue those projects for sync (the project payload carries its links).
 */
export function deleteProjectLinksForItem(db: DataDb, itemType: string, itemId: string): string[] {
  const affected = [
    ...new Set(
      db
        .select({ projectId: projectLinks.projectId })
        .from(projectLinks)
        .where(and(eq(projectLinks.itemType, itemType), eq(projectLinks.itemId, itemId)))
        .all()
        .map((row) => row.projectId)
    )
  ]

  if (affected.length > 0) {
    db.delete(projectLinks)
      .where(and(eq(projectLinks.itemType, itemType), eq(projectLinks.itemId, itemId)))
      .run()
  }

  return affected
}

/**
 * Resolve project names case-insensitively, oldest-first. Names are not
 * unique and the column carries no NOCASE collation, so the case-fold has to
 * be explicit in the query rather than left to SQLite's default comparison.
 * Ordering oldest-first is load-bearing: callers resolve a duplicate name to
 * the first row they see for it.
 */
export function listProjectsByNames(
  db: DataDb,
  names: string[]
): { id: string; name: string; createdAt: string }[] {
  if (names.length === 0) return []
  const lowered = names.map((n) => n.toLowerCase())
  return db
    .select({ id: projects.id, name: projects.name, createdAt: projects.createdAt })
    .from(projects)
    .where(sql`lower(${projects.name}) IN ${lowered}`)
    .orderBy(asc(projects.createdAt))
    .all()
}

/**
 * Markdown notes linked to a project — the ones whose frontmatter names it,
 * for rename/delete propagation into note files.
 */
export function listMarkdownNoteIdsForProject(db: DataDb, projectId: string): string[] {
  return db
    .select({ id: noteMetadata.id })
    .from(projectLinks)
    .innerJoin(noteMetadata, eq(noteMetadata.id, projectLinks.itemId))
    .where(and(eq(projectLinks.projectId, projectId), eq(noteMetadata.fileType, 'markdown')))
    .all()
    .map((row) => row.id)
}

/**
 * Every project link pointing at one markdown note, for the frontmatter
 * reconciler.
 *
 * Membership is keyed on `file_type`, never on the row's `item_type`: the
 * project-hub file importer wrote `item_type: 'file'` for imported `.md` files,
 * and such a row is frontmatter-owned all the same. Filtering it out here would
 * leave it invisible to the only path that can delete it — `listTableOwnedProjectLinks`
 * excludes it too — so it would show up in the hub forever.
 */
export function listNoteProjectLinkIds(
  db: DataDb,
  noteId: string
): { id: string; projectId: string; itemType: string }[] {
  return db
    .select({
      id: projectLinks.id,
      projectId: projectLinks.projectId,
      itemType: projectLinks.itemType
    })
    .from(projectLinks)
    .innerJoin(noteMetadata, eq(noteMetadata.id, projectLinks.itemId))
    .where(and(eq(projectLinks.itemId, noteId), eq(noteMetadata.fileType, 'markdown')))
    .all()
}

/**
 * Every frontmatter-owned project link in the vault, paired with the name of the
 * project it points at. The input to the one-time frontmatter backfill.
 *
 * Keyed on `file_type` rather than the row's `item_type`, exactly as
 * `listNoteProjectLinkIds` is: the rows this exists for were written by the
 * project hub's file importer and carry `item_type: 'file'` for an imported
 * `.md`. Filtering on `item_type` would miss them.
 *
 * Both joins are inner joins, so a link pointing at a binary file, a calendar
 * event, or a project that no longer exists produces no row.
 */
export function listMarkdownNoteProjectLinks(
  db: DataDb
): { noteId: string; projectName: string }[] {
  return db
    .select({ noteId: projectLinks.itemId, projectName: projects.name })
    .from(projectLinks)
    .innerJoin(noteMetadata, eq(noteMetadata.id, projectLinks.itemId))
    .innerJoin(projects, eq(projects.id, projectLinks.projectId))
    .where(eq(noteMetadata.fileType, 'markdown'))
    .orderBy(asc(projectLinks.createdAt), asc(projectLinks.id))
    .all()
}

/**
 * Clear home_note_id on any project that points at the given note, bumping
 * modifiedAt. Returns the project ids that were changed, so callers can
 * re-enqueue those projects for sync.
 */
export function clearProjectsHomeNote(db: DataDb, noteId: string): string[] {
  const affected = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.homeNoteId, noteId))
    .all()
    .map((row) => row.id)

  if (affected.length > 0) {
    db.update(projects)
      .set({ homeNoteId: null, modifiedAt: new Date().toISOString() })
      .where(eq(projects.homeNoteId, noteId))
      .run()
  }

  return affected
}
