import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TestDatabaseResult, TestDb } from '@tests/utils/test-db'
import { createTestDataDb, sql } from '@tests/utils/test-db'
import {
  insertProject,
  updateProject,
  deleteProject,
  getProjectById,
  projectExists,
  getInboxProject,
  listProjects,
  getProjectsWithStats,
  archiveProject,
  unarchiveProject,
  reorderProjects,
  getNextProjectPosition,
  insertStatus,
  updateStatus,
  deleteStatus,
  getStatusById,
  getStatusesByProject,
  getDefaultStatus,
  getDoneStatus,
  getEquivalentStatus,
  reorderStatuses,
  setDefaultStatus,
  setDoneStatus,
  createDefaultStatuses,
  countTasksInStatus,
  getProjectWithStatuses,
  getProjectsWithStatuses,
  getProjectContents,
  getProjectLinkCounts,
  insertProjectLink,
  deleteProjectLink,
  getProjectLink,
  getProjectLinkForItem,
  setProjectLinkPinned,
  updateProjectHomeNote,
  listProjectsByNames,
  listNoteProjectLinkIds,
  listMarkdownNoteIdsForProject,
  isMarkdownNote
} from './projects'
import { insertTask } from './tasks'
import { noteMetadata } from '@memry/db-schema/schema/note-metadata'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'

const BASE_TIME = new Date('2026-01-15T10:00:00.000Z')

describe('projects queries', () => {
  let dbResult: TestDatabaseResult
  let db: TestDb

  beforeEach(() => {
    dbResult = createTestDataDb()
    db = dbResult.db
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
  })

  afterEach(() => {
    vi.useRealTimers()
    dbResult.close()
  })

  it('inserts projects and retrieves them by id', () => {
    const project = insertProject(db, {
      id: 'project-1',
      name: 'Project 1',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })

    expect(project.id).toBe('project-1')
    expect(getProjectById(db, project.id)?.name).toBe('Project 1')
    expect(projectExists(db, project.id)).toBe(true)
  })

  it('updates and deletes projects with cascading data', () => {
    insertProject(db, {
      id: 'project-2',
      name: 'Project 2',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })
    insertStatus(db, {
      id: 'status-2',
      projectId: 'project-2',
      name: 'To Do',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })
    insertTask(db, {
      id: 'task-2',
      projectId: 'project-2',
      statusId: 'status-2',
      title: 'Task 2',
      position: 0
    })

    const updated = updateProject(db, 'project-2', { name: 'Renamed' })
    expect(updated?.name).toBe('Renamed')

    deleteProject(db, 'project-2')
    expect(projectExists(db, 'project-2')).toBe(false)
    expect(db.all(sql`SELECT * FROM statuses`)).toHaveLength(0)
    expect(db.all(sql`SELECT * FROM tasks`)).toHaveLength(0)
  })

  it('returns inbox project and lists non-archived projects', () => {
    insertProject(db, {
      id: 'inbox',
      name: 'Inbox',
      color: '#6366f1',
      position: 0,
      isInbox: true
    })
    insertProject(db, {
      id: 'project-3',
      name: 'Project 3',
      color: '#6366f1',
      position: 1,
      isInbox: false
    })
    insertProject(db, {
      id: 'project-4',
      name: 'Archived',
      color: '#6366f1',
      position: 2,
      isInbox: false,
      archivedAt: '2026-01-10T10:00:00.000Z'
    })

    expect(getInboxProject(db)?.id).toBe('inbox')
    const listed = listProjects(db)
    expect(listed.map((p) => p.id)).toEqual(['inbox', 'project-3'])
  })

  it('computes project stats', () => {
    insertProject(db, {
      id: 'project-5',
      name: 'Stats',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })

    insertTask(db, {
      id: 'task-5a',
      projectId: 'project-5',
      statusId: null,
      title: 'Overdue',
      dueDate: '2026-01-10',
      position: 0
    })
    insertTask(db, {
      id: 'task-5b',
      projectId: 'project-5',
      statusId: null,
      title: 'Complete',
      completedAt: '2026-01-12T10:00:00.000Z',
      position: 1
    })

    const stats = getProjectsWithStats(db)
    const projectStats = stats.find((p) => p.id === 'project-5')
    expect(projectStats?.taskCount).toBe(2)
    expect(projectStats?.completedCount).toBe(1)
    expect(projectStats?.overdueCount).toBe(1)
  })

  it('archives and unarchives projects', () => {
    insertProject(db, {
      id: 'project-6',
      name: 'Archive Me',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })

    const archived = archiveProject(db, 'project-6')
    expect(archived?.archivedAt).toBeTruthy()

    const unarchived = unarchiveProject(db, 'project-6')
    expect(unarchived?.archivedAt).toBeNull()
  })

  it('reorders projects and computes next position', () => {
    insertProject(db, {
      id: 'project-7',
      name: 'Project 7',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })
    insertProject(db, {
      id: 'project-8',
      name: 'Project 8',
      color: '#6366f1',
      position: 1,
      isInbox: false
    })

    reorderProjects(db, ['project-8', 'project-7'], [0, 1])
    const ordered = listProjects(db)
    expect(ordered.map((p) => p.id)).toEqual(['project-8', 'project-7'])

    expect(getNextProjectPosition(db)).toBe(2)
  })

  it('manages status CRUD operations', () => {
    insertProject(db, {
      id: 'project-9',
      name: 'Project 9',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })

    const status = insertStatus(db, {
      id: 'status-9',
      projectId: 'project-9',
      name: 'To Do',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })

    const updated = updateStatus(db, status.id, { name: 'Updated' })
    expect(updated?.name).toBe('Updated')

    insertTask(db, {
      id: 'task-9',
      projectId: 'project-9',
      statusId: status.id,
      title: 'Task 9',
      position: 0
    })

    deleteStatus(db, status.id)
    expect(getStatusById(db, status.id)).toBeUndefined()
    const task = db.get<{ status_id: string | null }>(sql`
      SELECT status_id FROM tasks WHERE id = 'task-9'
    `)
    expect(task?.status_id).toBeNull()
  })

  it('returns status collections and defaults', () => {
    insertProject(db, {
      id: 'project-10',
      name: 'Project 10',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })
    insertStatus(db, {
      id: 'status-10a',
      projectId: 'project-10',
      name: 'Todo',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })
    insertStatus(db, {
      id: 'status-10b',
      projectId: 'project-10',
      name: 'Done',
      color: '#22c55e',
      position: 1,
      isDefault: false,
      isDone: true
    })

    expect(getStatusesByProject(db, 'project-10')).toHaveLength(2)
    expect(getDefaultStatus(db, 'project-10')?.id).toBe('status-10a')
    expect(getDoneStatus(db, 'project-10')?.id).toBe('status-10b')
  })

  it('resolves equivalent statuses across projects', () => {
    insertProject(db, {
      id: 'project-11',
      name: 'Project 11',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })
    insertProject(db, {
      id: 'project-12',
      name: 'Project 12',
      color: '#6366f1',
      position: 1,
      isInbox: false
    })

    const todo = insertStatus(db, {
      id: 'status-11a',
      projectId: 'project-11',
      name: 'Todo',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })
    const done = insertStatus(db, {
      id: 'status-11b',
      projectId: 'project-11',
      name: 'Done',
      color: '#22c55e',
      position: 1,
      isDefault: false,
      isDone: true
    })

    insertStatus(db, {
      id: 'status-12a',
      projectId: 'project-12',
      name: 'Todo',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })
    insertStatus(db, {
      id: 'status-12b',
      projectId: 'project-12',
      name: 'In Progress',
      color: '#F59E0B',
      position: 1,
      isDefault: false,
      isDone: false
    })
    insertStatus(db, {
      id: 'status-12c',
      projectId: 'project-12',
      name: 'Done',
      color: '#22c55e',
      position: 2,
      isDefault: false,
      isDone: true
    })

    expect(getEquivalentStatus(db, 'project-12', getStatusById(db, todo.id))?.id).toBe('status-12a')
    expect(getEquivalentStatus(db, 'project-12', getStatusById(db, done.id))?.id).toBe('status-12c')
    const inProgress = getStatusById(db, 'status-12b')
    expect(getEquivalentStatus(db, 'project-11', inProgress)?.id).toBe('status-11a')
  })

  it('reorders statuses and updates default/done flags', () => {
    insertProject(db, {
      id: 'project-13',
      name: 'Project 13',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })
    insertStatus(db, {
      id: 'status-13a',
      projectId: 'project-13',
      name: 'Todo',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })
    insertStatus(db, {
      id: 'status-13b',
      projectId: 'project-13',
      name: 'Done',
      color: '#22c55e',
      position: 1,
      isDefault: false,
      isDone: true
    })

    reorderStatuses(db, ['status-13b', 'status-13a'], [0, 1])
    const statuses = getStatusesByProject(db, 'project-13')
    expect(statuses.map((s) => s.id)).toEqual(['status-13b', 'status-13a'])

    setDefaultStatus(db, 'project-13', 'status-13b')
    expect(getDefaultStatus(db, 'project-13')?.id).toBe('status-13b')

    setDoneStatus(db, 'project-13', 'status-13a')
    expect(getDoneStatus(db, 'project-13')?.id).toBe('status-13a')
  })

  it('creates default statuses and counts tasks by status', () => {
    insertProject(db, {
      id: 'project-14',
      name: 'Project 14',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })

    const statuses = createDefaultStatuses(db, 'project-14')
    expect(statuses).toHaveLength(3)
    expect(getDefaultStatus(db, 'project-14')?.name).toBe('To Do')
    expect(getDoneStatus(db, 'project-14')?.name).toBe('Done')

    insertTask(db, {
      id: 'task-14',
      projectId: 'project-14',
      statusId: statuses[0].id,
      title: 'Task 14',
      position: 0
    })
    expect(countTasksInStatus(db, statuses[0].id)).toBe(1)
  })

  it('returns projects with statuses included', () => {
    insertProject(db, {
      id: 'project-15',
      name: 'Project 15',
      color: '#6366f1',
      position: 0,
      isInbox: false
    })
    insertStatus(db, {
      id: 'status-15',
      projectId: 'project-15',
      name: 'Todo',
      color: '#6b7280',
      position: 0,
      isDefault: true,
      isDone: false
    })

    const projectWithStatuses = getProjectWithStatuses(db, 'project-15')
    expect(projectWithStatuses?.statuses).toHaveLength(1)

    const all = getProjectsWithStatuses(db)
    expect(all[0].statuses.length).toBeGreaterThan(0)
  })

  describe('project contents', () => {
    const seedNote = (
      id: string,
      title: string,
      fileType: string,
      extra: Record<string, unknown> = {}
    ): void => {
      db.insert(noteMetadata)
        .values({
          id,
          path: `notes/${id}.md`,
          title,
          fileType: fileType as never,
          createdAt: BASE_TIME.toISOString(),
          modifiedAt: BASE_TIME.toISOString(),
          ...extra
        })
        .run()
    }

    const seedProjectWithLinks = (): void => {
      insertProject(db, {
        id: 'p-hub',
        name: 'Hub',
        color: '#6366f1',
        position: 0,
        isInbox: false
      })
      seedNote('n1', 'Spec', 'markdown')
      seedNote('f1', 'diagram.png', 'image', { fileSize: 2048, mimeType: 'image/png' })
      db.insert(calendarEvents)
        .values({
          id: 'e1',
          title: 'Review',
          startAt: '2026-08-08T12:00:00.000Z',
          endAt: '2026-08-08T13:00:00.000Z',
          isAllDay: false,
          createdAt: BASE_TIME.toISOString(),
          modifiedAt: BASE_TIME.toISOString()
        })
        .run()

      insertProjectLink(db, { id: 'l1', projectId: 'p-hub', itemType: 'note', itemId: 'n1' })
      insertProjectLink(db, { id: 'l2', projectId: 'p-hub', itemType: 'file', itemId: 'f1' })
      insertProjectLink(db, {
        id: 'l3',
        projectId: 'p-hub',
        itemType: 'calendar_event',
        itemId: 'e1'
      })
      // Orphan: no note row with this id.
      insertProjectLink(db, { id: 'l4', projectId: 'p-hub', itemType: 'note', itemId: 'gone' })
    }

    it('returns linked notes, files and events, skipping orphaned links', () => {
      seedProjectWithLinks()
      setProjectLinkPinned(db, 'p-hub', 'n1', true)

      const contents = getProjectContents(db, 'p-hub')

      expect(contents.notes).toEqual([
        {
          id: 'n1',
          title: 'Spec',
          emoji: null,
          iconColor: null,
          modifiedAt: expect.any(String),
          pinned: true
        }
      ])
      expect(contents.files[0]).toMatchObject({
        id: 'f1',
        title: 'diagram.png',
        fileType: 'image',
        fileSize: 2048
      })
      expect(contents.events[0]).toMatchObject({
        id: 'e1',
        title: 'Review',
        startAt: '2026-08-08T12:00:00.000Z',
        isAllDay: false
      })
      expect(contents.counts).toEqual({ notes: 1, files: 1, events: 1 })
    })

    it('returns empty lists for a project with no links', () => {
      insertProject(db, {
        id: 'p-empty',
        name: 'Empty',
        color: '#6366f1',
        position: 0,
        isInbox: false
      })
      expect(getProjectContents(db, 'p-empty')).toEqual({
        notes: [],
        files: [],
        events: [],
        counts: { notes: 0, files: 0, events: 0 }
      })
    })

    it('counts linked items for every project in one pass, skipping orphans', () => {
      seedProjectWithLinks()
      insertProject(db, {
        id: 'p-other',
        name: 'Other',
        color: '#6366f1',
        position: 1,
        isInbox: false
      })
      insertProject(db, {
        id: 'p-none',
        name: 'None',
        color: '#6366f1',
        position: 2,
        isInbox: false
      })
      seedNote('n2', 'Brief', 'markdown')
      insertProjectLink(db, { id: 'l5', projectId: 'p-other', itemType: 'note', itemId: 'n2' })

      const counts = getProjectLinkCounts(db)

      expect(counts.get('p-hub')).toEqual({ notes: 1, files: 1, events: 1 })
      expect(counts.get('p-other')).toEqual({ notes: 1, files: 0, events: 0 })
      // A project with no links has no row at all — callers default to zero.
      expect(counts.get('p-none')).toBeUndefined()
    })

    it('keeps the hub fields on the record read by id', () => {
      insertProject(db, {
        id: 'p-shape',
        name: 'Shape',
        color: '#6366f1',
        position: 0,
        isInbox: false,
        icon: '🚀'
      })
      seedNote('n-home', 'Overview', 'markdown')
      updateProjectHomeNote(db, 'p-shape', 'n-home')

      expect(getProjectWithStatuses(db, 'p-shape')).toMatchObject({
        icon: '🚀',
        homeNoteId: 'n-home'
      })
    })

    it('pins and unpins a link without removing it', () => {
      seedProjectWithLinks()

      setProjectLinkPinned(db, 'p-hub', 'n1', true)
      expect(getProjectLink(db, 'p-hub', 'note', 'n1')?.pinned).toBe(1)

      setProjectLinkPinned(db, 'p-hub', 'n1', false)
      const link = getProjectLink(db, 'p-hub', 'note', 'n1')
      expect(link).toBeDefined()
      expect(link?.pinned).toBe(0)
    })
  })

  describe('listProjectsByNames', () => {
    it('resolves names case-insensitively against a real query', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      insertProject(db, { id: 'p2', name: 'Beta', color: '#000', position: 1, isInbox: false })

      const rows = listProjectsByNames(db, ['alpha', 'BETA', 'ghost'])

      expect(rows.map((r) => r.id).toSorted()).toEqual(['p1', 'p2'])
    })

    it('orders duplicate-named projects oldest-first', () => {
      insertProject(db, {
        id: 'old',
        name: 'Alpha',
        color: '#000',
        position: 0,
        isInbox: false,
        createdAt: '2026-01-01T00:00:00.000Z'
      })
      insertProject(db, {
        id: 'new',
        name: 'alpha',
        color: '#000',
        position: 1,
        isInbox: false,
        createdAt: '2026-05-01T00:00:00.000Z'
      })

      const rows = listProjectsByNames(db, ['Alpha'])

      expect(rows.map((r) => r.id)).toEqual(['old', 'new'])
    })

    it('returns nothing for an empty name list without querying', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      expect(listProjectsByNames(db, [])).toEqual([])
    })
  })

  describe('listNoteProjectLinkIds', () => {
    const seedNote = (id: string, fileType: string, ext = 'md'): void => {
      db.insert(noteMetadata)
        .values({
          id,
          path: `notes/${id}.${ext}`,
          title: id,
          fileType,
          createdAt: BASE_TIME.toISOString(),
          modifiedAt: BASE_TIME.toISOString()
        })
        .run()
    }

    it('lists links for the given note, ignoring other notes', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      insertProject(db, { id: 'p2', name: 'Beta', color: '#000', position: 1, isInbox: false })
      seedNote('n1', 'markdown')
      seedNote('other-note', 'markdown')
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'note', itemId: 'n1' })
      insertProjectLink(db, { id: 'l2', projectId: 'p2', itemType: 'note', itemId: 'n1' })
      insertProjectLink(db, { id: 'l3', projectId: 'p1', itemType: 'note', itemId: 'other-note' })

      const rows = listNoteProjectLinkIds(db, 'n1')

      expect(rows.map((r) => r.projectId).toSorted()).toEqual(['p1', 'p2'])
      expect(rows.every((r) => typeof r.id === 'string')).toBe(true)
    })

    // The project-hub file importer wrote `item_type: 'file'` for imported `.md`
    // files. Such a row is frontmatter-owned like any other, and the reconciler
    // is the only path that can ever delete it.
    it('includes a markdown-note link whose item_type says file, and reports that type', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      seedNote('n1', 'markdown')
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'file', itemId: 'n1' })

      expect(listNoteProjectLinkIds(db, 'n1')).toEqual([
        { id: 'l1', projectId: 'p1', itemType: 'file' }
      ])
    })

    it('excludes a link whose item is not a markdown note', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      seedNote('f1', 'image', 'png')
      // item_type says 'note' — a binary converted after the link was written.
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'note', itemId: 'f1' })

      expect(listNoteProjectLinkIds(db, 'f1')).toEqual([])
    })

    it('excludes a link whose item resolves to no note at all', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'note', itemId: 'ghost' })

      expect(listNoteProjectLinkIds(db, 'ghost')).toEqual([])
    })

    it('reflects a delete performed through the existing deleteProjectLink', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      seedNote('n1', 'markdown')
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'note', itemId: 'n1' })

      deleteProjectLink(db, 'p1', 'note', 'n1')

      expect(listNoteProjectLinkIds(db, 'n1')).toEqual([])
    })
  })

  describe('getProjectLinkForItem', () => {
    it('finds the link regardless of the item_type it was written with', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'file', itemId: 'n1' })

      expect(getProjectLinkForItem(db, 'p1', 'n1')?.id).toBe('l1')
    })

    it('does not cross project boundaries', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      insertProject(db, { id: 'p2', name: 'Beta', color: '#000', position: 1, isInbox: false })
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'note', itemId: 'n1' })

      expect(getProjectLinkForItem(db, 'p2', 'n1')).toBeUndefined()
    })
  })

  describe('listMarkdownNoteIdsForProject', () => {
    it('lists only markdown notes linked to the project, excluding files and other projects', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      insertProject(db, { id: 'p2', name: 'Beta', color: '#000', position: 1, isInbox: false })
      db.insert(noteMetadata)
        .values([
          {
            id: 'n1',
            path: 'notes/n1.md',
            title: 'Note 1',
            fileType: 'markdown',
            createdAt: BASE_TIME.toISOString(),
            modifiedAt: BASE_TIME.toISOString()
          },
          {
            id: 'n2',
            path: 'notes/n2.md',
            title: 'Note 2',
            fileType: 'markdown',
            createdAt: BASE_TIME.toISOString(),
            modifiedAt: BASE_TIME.toISOString()
          },
          {
            id: 'f1',
            path: 'notes/f1.png',
            title: 'diagram.png',
            fileType: 'image',
            createdAt: BASE_TIME.toISOString(),
            modifiedAt: BASE_TIME.toISOString()
          }
        ])
        .run()
      insertProjectLink(db, { id: 'l1', projectId: 'p1', itemType: 'note', itemId: 'n1' })
      insertProjectLink(db, { id: 'l2', projectId: 'p1', itemType: 'file', itemId: 'f1' })
      insertProjectLink(db, { id: 'l3', projectId: 'p2', itemType: 'note', itemId: 'n2' })

      expect(listMarkdownNoteIdsForProject(db, 'p1')).toEqual(['n1'])
    })

    it('returns an empty list when the project has no linked notes', () => {
      insertProject(db, { id: 'p1', name: 'Alpha', color: '#000', position: 0, isInbox: false })
      expect(listMarkdownNoteIdsForProject(db, 'p1')).toEqual([])
    })
  })

  describe('isMarkdownNote', () => {
    it('is true for a markdown note', () => {
      db.insert(noteMetadata)
        .values({
          id: 'n1',
          path: 'notes/n1.md',
          title: 'Spec',
          fileType: 'markdown',
          createdAt: BASE_TIME.toISOString(),
          modifiedAt: BASE_TIME.toISOString()
        })
        .run()

      expect(isMarkdownNote(db, 'n1')).toBe(true)
    })

    it('is false for a binary file, even one whose link carries item_type note', () => {
      db.insert(noteMetadata)
        .values({
          id: 'f1',
          path: 'notes/f1.png',
          title: 'diagram.png',
          fileType: 'image',
          createdAt: BASE_TIME.toISOString(),
          modifiedAt: BASE_TIME.toISOString()
        })
        .run()

      expect(isMarkdownNote(db, 'f1')).toBe(false)
    })

    it('is false when the id resolves to no note at all', () => {
      expect(isMarkdownNote(db, 'missing')).toBe(false)
    })
  })
})
