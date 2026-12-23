/**
 * Integration tests for notes.ts
 * Tests note CRUD operations with real file system and in-memory database.
 *
 * @module vault/notes.test
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { createTestVault, readTestNote, type TestVaultResult } from '@tests/utils/test-vault'
import {
  createTestDataDb,
  createTestIndexDb,
  sql,
  type TestDatabaseResult
} from '@tests/utils/test-db'
import type { VaultStatus, VaultConfig } from '@memry/contracts/vault-api'
import { startProjectionRuntime, stopProjectionRuntime } from '../projections'
import { createNoteDerivedStateProjector } from '../projections/projectors/note-derived-state-projector'
import * as projections from '../projections'
import { readVaultConfig } from './init'
import { parseNote } from './frontmatter'
import { reconcileTaskCheckboxesFromMarkdown } from '../tasks/reconcile-markdown-tasks'
import { VAULT_LOCKED_FOLDER_MESSAGE } from '@memry/contracts/vault-locks-api'
import { JournalChannels } from '@memry/contracts/ipc-channels'
import { installVaultLockSource, invalidateVaultLocks } from '../vault-locks/registry'
import { writeLockRow } from '../vault-locks/store'
import type * as IndexModule from './status'
import type * as DatabaseModule from '../database'
import type * as NotesModule from './notes'
import type { SyncNoteDelete } from './notes-crud'

// ============================================================================
// Type-Safe Mocks
// ============================================================================

// Mock electron (must be at module level)
vi.mock('electron', () => {
  const mockWebContents = { send: vi.fn() }
  const mockWindow = { isDestroyed: () => false, webContents: mockWebContents }

  return {
    BrowserWindow: {
      getAllWindows: vi.fn(() => [mockWindow])
    },
    shell: {
      openPath: vi.fn(() => Promise.resolve('')),
      showItemInFolder: vi.fn()
    }
  }
})

// Mock embedding updates (external AI service)
// Note reads load the task reconciler lazily; left real, that load races this
// file's own dynamic imports of the notes modules it shares a graph with.
vi.mock('../tasks/reconcile-markdown-tasks', () => ({
  reconcileTaskCheckboxesFromMarkdown: vi.fn(async () => 0)
}))
vi.mock('../inbox/suggestions', () => ({
  updateNoteEmbedding: vi.fn(() => Promise.resolve())
}))

// The move path has to hand the rewritten body to the note's Y.Doc, and there is
// no doc open in these tests, so the call is only observable as a call. It is
// load-bearing rather than bookkeeping: the doc is keyed by note id and survives
// the move holding the pre-move body, so without this the next write-back
// serializes the stale refs straight back over the file the move just corrected
// — and persists them.
const crdtMocks = vi.hoisted(() => ({
  feedExternalEditToCrdt: vi.fn(async () => false)
}))
vi.mock('../sync/crdt-external-feed', () => ({
  feedExternalEditToCrdt: crdtMocks.feedExternalEditToCrdt
}))

// ============================================================================
// Test Suite
// ============================================================================

/** These tests sync nothing: the delete's step runs, and queues no tombstone. */
const withoutSync: SyncNoteDelete = async (inStep) => inStep?.(() => {})

describe('notes operations', () => {
  let tempVault: TestVaultResult
  let dataDb: TestDatabaseResult
  let testDb: TestDatabaseResult

  // Import modules after mocks are set up
  let vaultIndex: typeof IndexModule
  let database: typeof DatabaseModule
  let notes: typeof NotesModule
  let flushProjectionEventsSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    // Create fresh test fixtures
    tempVault = createTestVault('notes-test')
    dataDb = createTestDataDb()
    testDb = createTestIndexDb()

    // Use fake timers for deterministic timestamps
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'))

    // Import modules
    vaultIndex = await import('./status')
    database = await import('../database')
    flushProjectionEventsSpy = vi.spyOn(projections, 'flushProjectionEvents')
    notes = await import('./notes')

    // Type-safe spy for getStatus - return type must match VaultStatus
    vi.spyOn(vaultIndex, 'getStatus').mockReturnValue({
      isOpen: true,
      path: tempVault.path,
      isIndexing: false,
      indexProgress: 100,
      error: null
    } satisfies VaultStatus)

    // Type-safe spy for getConfig - return type must match VaultConfig
    vi.spyOn(vaultIndex, 'getConfig').mockReturnValue({
      excludePatterns: ['.git', 'node_modules', '.trash'],
      defaultNoteFolder: 'notes',
      journalFolder: 'journal',
      attachmentsFolder: 'attachments'
    } satisfies VaultConfig)

    // Inject test database - spyOn ensures type compatibility
    vi.spyOn(database, 'getDatabase').mockReturnValue(dataDb.db)
    vi.spyOn(database, 'getIndexDatabase').mockReturnValue(testDb.db)

    // Use real updateFtsContent with test DB
    vi.spyOn(database, 'updateFtsContent').mockImplementation(() => {
      // Simplified: just do nothing, FTS tests are separate
    })

    startProjectionRuntime([createNoteDerivedStateProjector(() => tempVault.path)])
  })

  afterEach(async () => {
    vi.useRealTimers()
    await stopProjectionRuntime()
    vi.restoreAllMocks()
    testDb.close()
    dataDb.close()
    tempVault.cleanup()
  })

  // ==========================================================================
  // T361: createNote - file creation + cache insert
  // ==========================================================================

  describe('createNote', () => {
    it('does not flush projections inline', async () => {
      await notes.createNote({
        title: 'Async Projection Note',
        content: 'Projection work should stay asynchronous.'
      })

      expect(flushProjectionEventsSpy).not.toHaveBeenCalled()
    })

    it('T361: creates file in correct location without Memry frontmatter keys', async () => {
      const result = await notes.createNote({
        title: 'My Test Note',
        content: 'This is test content.'
      })

      // Verify note returned with correct data
      expect(result.title).toBe('My Test Note')
      expect(result.content).toBe('This is test content.')
      expect(result.id).toMatch(/^[a-z0-9]{12}$/) // 12-char lowercase alphanumeric

      // Verify file exists on disk (spaces preserved in filename)
      const filePath = path.join(tempVault.notesDir, 'My Test Note.md')
      expect(fs.existsSync(filePath)).toBe(true)

      // No Memry keys in the file — empty frontmatter means no YAML block at all
      const raw = fs.readFileSync(filePath, 'utf-8')
      expect(raw).not.toContain('---')
      expect(raw).not.toMatch(/^id:/m)
      expect(raw).not.toMatch(/^title:/m)
      expect(raw).not.toMatch(/^created:/m)
      expect(raw).not.toMatch(/^modified:/m)
      expect(raw.trim()).toBe('This is test content.')
    })

    it('T361: inserts note into cache', async () => {
      const result = await notes.createNote({
        title: 'Cached Note',
        content: 'Content for cache test.'
      })

      // Verify we can retrieve the note by ID (from cache)
      const retrieved = await notes.getNoteById(result.id)
      expect(retrieved).not.toBeNull()
      expect(retrieved!.title).toBe('Cached Note')
    })

    it('T361: sets tags in note_tags table', async () => {
      const result = await notes.createNote({
        title: 'Tagged Note',
        content: 'Content with tags.',
        tags: ['project', 'important']
      })

      expect(result.tags).toEqual(['project', 'important'])

      // Verify tags are persisted
      const retrieved = await notes.getNoteById(result.id)
      expect(retrieved!.tags).toContain('project')
      expect(retrieved!.tags).toContain('important')
    })

    it('T361: sets properties in note_properties table', async () => {
      const result = await notes.createNote({
        title: 'Note With Properties',
        content: 'Content.',
        properties: {
          status: 'draft',
          priority: 3
        }
      })

      expect(result.properties).toEqual({
        status: 'draft',
        priority: 3
      })

      const raw = fs.readFileSync(path.join(tempVault.path, result.path), 'utf8')
      expect(raw).toMatch(/^status: draft$/m)
      expect(raw).toMatch(/^priority: 3$/m)
      expect(raw).not.toMatch(/^properties:/m)
    })

    it('preserves explicit created/modified timestamps', async () => {
      const note = await notes.createNote({
        title: 'Imported',
        content: 'x',
        created: '2020-01-01T00:00:00.000Z',
        modified: '2020-02-02T00:00:00.000Z'
      })

      expect(note.created.toISOString()).toBe('2020-01-01T00:00:00.000Z')
      expect(note.modified.toISOString()).toBe('2020-02-02T00:00:00.000Z')
    })

    it('T361: creates note in subfolder', async () => {
      const result = await notes.createNote({
        title: 'Nested Note',
        content: 'In a subfolder.',
        folder: 'projects/active'
      })

      // Verify file exists in subfolder (spaces preserved in filename)
      const filePath = path.join(tempVault.path, 'projects', 'active', 'Nested Note.md')
      expect(fs.existsSync(filePath)).toBe(true)
      expect(result.path).toBe('projects/active/Nested Note.md')
    })

    it('T361: generates unique path on collision', async () => {
      // Create first note
      await notes.createNote({
        title: 'Duplicate Title',
        content: 'First note.'
      })

      // Create second note with same title
      const second = await notes.createNote({
        title: 'Duplicate Title',
        content: 'Second note.'
      })

      // Should have different path (e.g., "Duplicate Title 1.md")
      expect(second.path).not.toBe('notes/Duplicate Title.md')
      expect(second.path).toMatch(/Duplicate Title \d+\.md$/)
    })

    it('T361: emits CREATED event', async () => {
      const { BrowserWindow } = await import('electron')
      const mockSend = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { isDestroyed: () => false, webContents: { send: mockSend } } as never
      ])

      await notes.createNote({
        title: 'Event Test Note',
        content: 'Testing events.'
      })

      // Verify CREATED event was emitted
      expect(mockSend).toHaveBeenCalledWith(
        'notes:created',
        expect.objectContaining({
          note: expect.objectContaining({ title: 'Event Test Note' }),
          source: 'internal'
        })
      )
    })

    it('applies template content, tags, and properties', async () => {
      const result = await notes.createNote({
        title: 'Weekly Sync',
        template: 'meeting-notes',
        tags: ['work'],
        properties: { owner: 'Kaan' }
      })

      expect(result.content).toContain('## Attendees')
      expect(result.tags).toEqual(expect.arrayContaining(['meeting', 'work']))
      expect(result.properties).toMatchObject({
        status: 'scheduled',
        owner: 'Kaan'
      })
    })

    it('keeps the checkbox lines of the template or the given body plain when asked (#2796)', async () => {
      const fromTemplate = await notes.createNote({
        title: 'Weekly Sync',
        template: 'meeting-notes',
        plainChecklists: true
      })
      const fromBody = await notes.createNote({
        title: 'Shopping',
        content: '- [ ] Buy milk',
        template: 'meeting-notes',
        plainChecklists: true
      })
      const asIs = await notes.createNote({ title: 'Owner', template: 'meeting-notes' })

      expect(fromTemplate.content).toMatch(/^- \[ \] \{check\}$/m)
      expect(fromBody.content).toMatch(/^- \[ \] Buy milk \{check\}$/m)
      expect(asIs.content).toMatch(/^- \[ \]$/m)
    })

    it('adopts the template icon so the note is identifiable in a list', async () => {
      const result = await notes.createNote({
        title: 'Weekly Sync',
        template: 'meeting-notes'
      })

      expect(result.emoji).toBe('📝')

      const reloaded = await notes.getNoteById(result.id)
      expect(reloaded!.emoji).toBe('📝')
    })

    it('lets an explicit icon win over the template icon', async () => {
      const result = await notes.createNote({
        title: 'Custom Icon',
        template: 'meeting-notes',
        emoji: '🚀'
      })

      expect(result.emoji).toBe('🚀')
    })

    it('lets values copied from another note win over the folder default template (#2329)', async () => {
      const folders = await import('./folders')
      await folders.setFolderTemplate('Clients/A', 'meeting-notes')

      const result = await notes.createNote({
        title: 'Untitled',
        folder: 'Clients/A',
        tags: ['client-a', '2026'],
        properties: { project: ['Project X'], status: 'Active', Priority: 'High' },
        emoji: '📁'
      })

      expect(result.path).toBe('Clients/A/Untitled.md')
      expect(result.emoji).toBe('📁')
      expect(result.tags).toEqual(['meeting', 'client-a', '2026'])
      expect(result.properties).toEqual({
        date: null,
        attendees: '',
        status: 'Active',
        project: ['Project X'],
        Priority: 'High'
      })
      expect(result.content).toContain('## Attendees')

      const reloaded = await notes.getNoteById(result.id)
      expect(reloaded!.properties).toMatchObject({ project: ['Project X'], status: 'Active' })
    })

    it('leaves the icon unset when the note uses no template', async () => {
      const result = await notes.createNote({ title: 'No Template' })

      expect(result.emoji).toBeNull()
    })
  })

  // ==========================================================================
  // T362: getNoteById, getNoteByPath
  // ==========================================================================

  describe('getNoteById', () => {
    it('T362: returns note from cache + file content', async () => {
      const created = await notes.createNote({
        title: 'Get By ID Test',
        content: 'Content to retrieve.',
        tags: ['test']
      })

      const retrieved = await notes.getNoteById(created.id)

      expect(retrieved).not.toBeNull()
      expect(retrieved!.id).toBe(created.id)
      expect(retrieved!.title).toBe('Get By ID Test')
      expect(retrieved!.content).toBe('Content to retrieve.\n')
      expect(retrieved!.tags).toContain('test')
    })

    it('reconciles task checkboxes only from bytes edited outside the app', async () => {
      // #given a note the app wrote, whose task is later completed elsewhere
      // (Tasks view, a synced peer), so the file still says `[ ]`
      const reconcile = vi.mocked(reconcileTaskCheckboxesFromMarkdown)
      reconcile.mockClear()
      const created = await notes.createNote({
        title: 'Task Note',
        content: '- [ ] Ship it {task:t1}'
      })
      await projections.flushProjectionEvents()

      // #when the note is opened with the app's own bytes, then after an
      // outside edit ticks the box
      await notes.getNoteById(created.id)
      fs.writeFileSync(path.join(tempVault.path, created.path), '- [x] Ship it {task:t1}\n')
      await notes.getNoteById(created.id)

      // #then only the outside edit reaches the reconciler, measured against
      // the state the app wrote; the stale `[ ]` would have reopened the done
      // task
      await vi.waitFor(() => expect(reconcile).toHaveBeenCalled())
      expect(reconcile.mock.calls).toEqual([
        [
          {
            markdown: '- [x] Ship it {task:t1}\n',
            acknowledged: { t1: false },
            fileModifiedAt: expect.any(Date)
          }
        ]
      ])

      // #then the open acknowledges those bytes, so a later open does not apply
      // the same edit over a change made in the app since
      await notes.getNoteById(created.id)
      await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(2))
      expect(reconcile.mock.calls[1]?.[0]).toMatchObject({ acknowledged: { t1: true } })
    })

    it('T362: returns null for non-existent note', async () => {
      const result = await notes.getNoteById('nonexistent123')

      expect(result).toBeNull()
    })

    it('returns an empty note (0-byte file) instead of treating it as missing', async () => {
      // A new note with no content, tags, or properties writes a 0-byte file
      // (frontmatter diet, #697). getNoteById must treat empty content as a
      // valid note — a falsy `!fileContent` check wrongly reported it missing
      // and blanked the editor.
      const created = await notes.createNote({ title: 'Empty Note', content: '' })

      const filePath = path.join(tempVault.path, created.path)
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('')

      const retrieved = await notes.getNoteById(created.id)
      expect(retrieved).not.toBeNull()
      expect(retrieved!.id).toBe(created.id)
      expect(retrieved!.content).toBe('')
    })

    it('T362: handles external deletion (removes from cache)', async () => {
      const created = await notes.createNote({
        title: 'To Be Deleted',
        content: 'Will be deleted externally.'
      })

      // Externally delete the file
      const filePath = path.join(tempVault.path, created.path)
      fs.unlinkSync(filePath)

      // Should return null and remove from cache
      const result = await notes.getNoteById(created.id)
      expect(result).toBeNull()

      // Subsequent get should also be null (removed from cache)
      const secondGet = await notes.getNoteById(created.id)
      expect(secondGet).toBeNull()
    })

    it('writes no Memry keys to disk; rename leaves file bytes identical', async () => {
      // Duplicate file ids can no longer exist — files carry no Memry identity.
      const created = await notes.createNote({
        title: 'Duplicate A',
        content: 'Original note.',
        tags: ['dup']
      })

      const createdAbs = path.join(tempVault.path, created.path)
      const rawBefore = fs.readFileSync(createdAbs, 'utf-8')

      // User keys only (tags) — no id/title/created/modified lines
      expect(rawBefore).toMatch(/^tags:/m)
      expect(rawBefore).not.toMatch(/^id:/m)
      expect(rawBefore).not.toMatch(/^title:/m)
      expect(rawBefore).not.toMatch(/^created:/m)
      expect(rawBefore).not.toMatch(/^modified:/m)

      // Rename is a pure fs.rename — bytes identical apart from the path
      const renamed = await notes.renameNote(created.id, 'Duplicate B')
      expect(fs.existsSync(createdAbs)).toBe(false)
      const rawAfter = fs.readFileSync(path.join(tempVault.path, renamed.path), 'utf-8')
      expect(rawAfter).toBe(rawBefore)

      // getNoteById returns identity/metadata from the cache row, not the file
      const retrieved = await notes.getNoteById(created.id)
      expect(retrieved).not.toBeNull()
      expect(retrieved!.id).toBe(created.id)
      expect(retrieved!.title).toBe('Duplicate B')
    })

    describe('a note file swapped for a symlink', () => {
      let outside: string

      beforeEach(() => {
        outside = fs.mkdtempSync(path.join(path.dirname(tempVault.path), 'notes-outside-'))
      })

      afterEach(() => {
        fs.rmSync(outside, { recursive: true, force: true })
      })

      async function swapForLink(target: string): Promise<{ id: string; path: string }> {
        const created = await notes.createNote({ title: 'Swapped', content: 'Vault body.' })
        const file = path.join(tempVault.path, created.path)
        fs.unlinkSync(file)
        fs.symlinkSync(target, file)
        return created
      }

      it('refuses a link that points outside the vault and reads nothing', async () => {
        const secret = path.join(outside, 'private.md')
        fs.writeFileSync(secret, 'Outside secret.')
        const created = await swapForLink(secret)

        await expect(notes.getNoteById(created.id)).rejects.toThrow(
          `${created.path} points outside the vault. Memry reads only files inside the vault.`
        )
        await expect(notes.updateNote({ id: created.id, content: 'Overwrite' })).rejects.toThrow(
          'points outside the vault'
        )
        expect(fs.readFileSync(secret, 'utf-8')).toBe('Outside secret.')
      })

      it('refuses a link whose target is gone', async () => {
        const created = await swapForLink(path.join(outside, 'deleted.md'))

        await expect(notes.getNoteById(created.id)).rejects.toThrow('points outside the vault')
      })

      it('reads a link that stays inside the vault', async () => {
        const target = path.join(tempVault.path, 'notes', 'target.md')
        fs.writeFileSync(target, 'Inside body.\n')
        const created = await swapForLink(target)

        expect((await notes.getNoteById(created.id))?.content).toBe('Inside body.\n')
      })
    })
  })

  describe('getNoteByPath', () => {
    it('T362: returns note by relative path', async () => {
      const created = await notes.createNote({
        title: 'Get By Path Test',
        content: 'Path test content.'
      })

      const retrieved = await notes.getNoteByPath(created.path)

      expect(retrieved).not.toBeNull()
      expect(retrieved!.id).toBe(created.id)
      expect(retrieved!.title).toBe('Get By Path Test')
    })

    it('T362: returns null for non-existent path', async () => {
      const result = await notes.getNoteByPath('notes/does-not-exist.md')

      expect(result).toBeNull()
    })

    it('syncs an uncached markdown file when loaded by path', async () => {
      const externalPath = path.join(tempVault.notesDir, 'External.md')
      fs.writeFileSync(
        externalPath,
        [
          '---',
          'id: external-note-1',
          'title: External',
          'created: 2026-01-15T12:00:00.000Z',
          'modified: 2026-01-15T12:00:00.000Z',
          'tags:',
          '  - external',
          '---',
          '',
          'External content.'
        ].join('\n')
      )

      const retrieved = await notes.getNoteByPath('notes/External.md')

      expect(retrieved).not.toBeNull()
      // Legacy Memry keys in the file are plain user properties — the note
      // gets a fresh internal id and its title from the filename
      expect(retrieved!.id).not.toBe('external-note-1')
      expect(retrieved!.id).toMatch(/^[a-z0-9]{12}$/)
      expect(retrieved!.frontmatter.id).toBe('external-note-1')
      expect(retrieved!.title).toBe('External')
      expect(retrieved!.tags).toContain('external')
    })
  })

  // ==========================================================================
  // T363: updateNote - content + metadata update
  // ==========================================================================

  describe('updateNote', () => {
    it('does not flush projections inline', async () => {
      const created = await notes.createNote({
        title: 'Update Projection Note',
        content: 'Before'
      })

      flushProjectionEventsSpy.mockClear()

      await notes.updateNote({
        id: created.id,
        content: 'After'
      })

      expect(flushProjectionEventsSpy).not.toHaveBeenCalled()
    })

    // The watcher ignores Memry's own write, so the doc takes a new body before
    // the file does (D-DOC-FIRST, #2646). No `writing`: an open doc keeps its
    // own alternatives. A metadata-only edit keeps the body the doc holds.
    it("feeds a body edit, and only a body edit, to the note's CRDT doc", async () => {
      const created = await notes.createNote({ title: 'Feed Body', content: 'Before' })
      crdtMocks.feedExternalEditToCrdt.mockClear()

      await notes.updateNote({ id: created.id, tags: ['focus'] })
      await notes.updateNote({ id: created.id, content: 'new content' })

      expect(crdtMocks.feedExternalEditToCrdt.mock.calls).toEqual([[created.id, 'new content']])
    })

    it('refuses the body, with the file untouched, when the CRDT feed throws', async () => {
      const created = await notes.createNote({ title: 'Feed Throws', content: 'Before' })
      crdtMocks.feedExternalEditToCrdt.mockRejectedValueOnce(new Error('converter failed'))

      await expect(notes.updateNote({ id: created.id, content: 'After' })).rejects.toThrow(
        'converter failed'
      )

      const { content } = readTestNote(path.join(tempVault.path, created.path))
      expect(content.trim()).toBe('Before')
    })

    it('T363: updates file content', async () => {
      const created = await notes.createNote({
        title: 'Update Test',
        content: 'Original content.'
      })

      const { note: updated } = await notes.updateNote({
        id: created.id,
        content: 'Updated content here.'
      })

      expect(updated.content).toBe('Updated content here.')

      // Verify file was updated
      const filePath = path.join(tempVault.path, created.path)
      const { content } = readTestNote(filePath)
      expect(content.trim()).toBe('Updated content here.')
    })

    it('T363: updates frontmatter (title, tags, emoji)', async () => {
      const created = await notes.createNote({
        title: 'Original Title',
        content: 'Content.',
        tags: ['old-tag']
      })

      const { note: updated } = await notes.updateNote({
        id: created.id,
        title: 'New Title',
        headerTags: { remove: ['old-tag'], add: ['new-tag', 'another-tag'] },
        emoji: '📝'
      })

      expect(updated.title).toBe('New Title')
      expect(updated.headerTags).toEqual(['new-tag', 'another-tag'])
      expect(updated.emoji).toBe('📝')
    })

    it('persists iconColor as sidecar-only state and clears it when emoji is cleared', async () => {
      const created = await notes.createNote({
        title: 'Colored Note',
        content: 'Body.',
        emoji: 'icon:UserIcon',
        iconColor: 'orange'
      })

      expect(created.emoji).toBe('icon:UserIcon')
      expect(created.iconColor).toBe('orange')

      const filePath = path.join(tempVault.path, created.path)
      expect(fs.readFileSync(filePath, 'utf-8')).not.toContain('iconColor')

      const reloaded = await notes.getNoteById(created.id)
      expect(reloaded?.iconColor).toBe('orange')

      const { note: recolored } = await notes.updateNote({
        id: created.id,
        iconColor: 'cobalt'
      })
      expect(recolored.emoji).toBe('icon:UserIcon')
      expect(recolored.iconColor).toBe('cobalt')
      expect(fs.readFileSync(filePath, 'utf-8')).not.toContain('iconColor')

      const { note: cleared } = await notes.updateNote({
        id: created.id,
        emoji: null
      })
      expect(cleared.emoji).toBeNull()
      expect(cleared.iconColor).toBeNull()
    })

    it('T363: updates properties', async () => {
      const created = await notes.createNote({
        title: 'Properties Test',
        content: 'Content.',
        properties: { status: 'draft' }
      })

      const { note: updated } = await notes.updateNote({
        id: created.id,
        properties: { status: 'published', priority: 5 }
      })

      expect(updated.properties).toEqual({ status: 'published', priority: 5 })
    })

    describe('legacy id, title, created and modified keys on a properties or header tag write', () => {
      const legacyLines = [
        'id: legacy-note-1',
        'title: Legacy Title',
        'created: 2024-03-05',
        'modified: 2024-03-06T10:00:00.000Z'
      ]

      async function writeLegacyNote(): Promise<{ id: string; filePath: string }> {
        const filePath = path.join(tempVault.notesDir, 'Legacy.md')
        fs.writeFileSync(
          filePath,
          ['---', ...legacyLines, 'status: draft', '---', '', 'Legacy body.', ''].join('\n')
        )
        const note = await notes.getNoteByPath('notes/Legacy.md')
        await projections.flushProjectionEvents()
        return { id: note!.id, filePath }
      }

      it('keeps their lines byte for byte when the properties panel echoes the index record', async () => {
        const { id, filePath } = await writeLegacyNote()
        const { setEntityProperties } = await import('../notes/entity-properties')
        const { getNotePropertiesAsRecord } = await import('@main/database/queries/notes')
        const record = getNotePropertiesAsRecord(testDb.db, id)

        await setEntityProperties(id, { ...record, status: 'done' })

        const raw = fs.readFileSync(filePath, 'utf-8')
        for (const line of legacyLines) expect(raw).toContain(`\n${line}\n`)
        expect(raw).toContain('\nstatus: done\n')
      })

      it('keeps their lines byte for byte when an update echoes the note properties', async () => {
        const { id, filePath } = await writeLegacyNote()
        const before = await notes.getNoteById(id)

        await notes.updateNote({ id, properties: { ...before!.properties, status: 'done' } })

        const raw = fs.readFileSync(filePath, 'utf-8')
        for (const line of legacyLines) expect(raw).toContain(`\n${line}\n`)
        expect(raw).toContain('\nstatus: done\n')
      })

      it('keeps their lines byte for byte through header tag edits, down to no tags', async () => {
        const { id, filePath } = await writeLegacyNote()

        await notes.updateNote({ id, headerTags: { add: ['old', 'keep'] } })
        await notes.updateNote({ id, headerTags: { rename: [{ from: 'old', to: 'new' }] } })
        let raw = fs.readFileSync(filePath, 'utf-8')
        for (const line of legacyLines) expect(raw).toContain(`\n${line}\n`)
        expect(parseNote(raw).frontmatter.tags).toEqual(['new', 'keep'])

        await notes.updateNote({ id, headerTags: { remove: ['new', 'keep'] } })
        raw = fs.readFileSync(filePath, 'utf-8')
        for (const line of legacyLines) expect(raw).toContain(`\n${line}\n`)
        expect(raw).not.toContain('tags')
        expect(raw.endsWith('\nLegacy body.\n')).toBe(true)
      })

      it('writes a legacy key the call changed', async () => {
        const { id, filePath } = await writeLegacyNote()
        const before = await notes.getNoteById(id)

        await notes.updateNote({
          id,
          properties: { ...before!.properties, title: 'Renamed Title' }
        })

        const raw = fs.readFileSync(filePath, 'utf-8')
        expect(raw).toContain('\ntitle: Renamed Title\n')
        expect(raw).toContain('\ncreated: 2024-03-05\n')
      })
    })

    describe('a properties write changes only the lines of the keys it changed', () => {
      const lines = [
        '---',
        'owner: "Kaan"',
        'status: draft',
        '# review by Friday',
        'due: 2026-10-07',
        'tags:',
        '  - work',
        'rating: 3',
        "reviewer: 'Ada'",
        'started: 2026-09-01T08:30:00.000Z',
        '---',
        '',
        'Body.',
        ''
      ]

      async function writeNote(eol: '\n' | '\r\n'): Promise<{ id: string; filePath: string }> {
        const filePath = path.join(tempVault.notesDir, 'Fidelity.md')
        fs.writeFileSync(filePath, lines.join(eol))
        const note = await notes.getNoteByPath('notes/Fidelity.md')
        await projections.flushProjectionEvents()
        return { id: note!.id, filePath }
      }

      function expected(eol: '\n' | '\r\n', changes: Record<string, string>): string {
        return lines.map((line) => changes[line.slice(0, line.indexOf(':'))] ?? line).join(eol)
      }

      it('keeps key order, quoting, comments and dates when the record comes in another order', async () => {
        const { id, filePath } = await writeNote('\n')
        const { setEntityProperties } = await import('../notes/entity-properties')
        const { getNotePropertiesAsRecord } = await import('@main/database/queries/notes')
        const { owner, due, rating, reviewer, started } = getNotePropertiesAsRecord(testDb.db, id)

        await setEntityProperties(id, { started, reviewer, rating, due, status: 'done', owner })

        expect(fs.readFileSync(filePath, 'utf-8')).toBe(expected('\n', { status: 'status: done' }))
      })

      it('keeps a date the agent sends back in the form the reply showed', async () => {
        const { id, filePath } = await writeNote('\n')
        const { setEntityProperties } = await import('../notes/entity-properties')

        await setEntityProperties(id, {
          owner: 'Kaan',
          status: 'done',
          due: '2026-10-07',
          rating: 3,
          reviewer: 'Ada',
          started: '2026-09-01T08:30:00.000Z'
        })

        expect(fs.readFileSync(filePath, 'utf-8')).toBe(expected('\n', { status: 'status: done' }))
      })

      it('writes a changed plain date as a plain date', async () => {
        const { id, filePath } = await writeNote('\n')
        const before = await notes.getNoteById(id)

        await notes.updateNote({ id, properties: { ...before!.properties, due: '2026-10-09' } })

        expect(fs.readFileSync(filePath, 'utf-8')).toBe(expected('\n', { due: 'due: 2026-10-09' }))
      })

      it('indexes a date sent in timestamp form as the date the file holds', async () => {
        const { id, filePath } = await writeNote('\n')
        const { setEntityProperties } = await import('../notes/entity-properties')
        const { getNotePropertiesAsRecord } = await import('@main/database/queries/notes')
        const record = getNotePropertiesAsRecord(testDb.db, id)

        await setEntityProperties(id, { ...record, due: '2026-10-09T00:00:00.000Z' })
        await projections.flushProjectionEvents()

        expect(fs.readFileSync(filePath, 'utf-8')).toBe(expected('\n', { due: 'due: 2026-10-09' }))
        expect(getNotePropertiesAsRecord(testDb.db, id).due).toBe('2026-10-09')
      })

      it('keeps CRLF and changes one line in a CRLF note', async () => {
        const { id, filePath } = await writeNote('\r\n')
        const { setEntityProperties } = await import('../notes/entity-properties')
        const { getNotePropertiesAsRecord } = await import('@main/database/queries/notes')
        const record = getNotePropertiesAsRecord(testDb.db, id)

        await setEntityProperties(id, { ...record, rating: 4 })

        expect(fs.readFileSync(filePath, 'utf-8')).toBe(expected('\r\n', { rating: 'rating: 4' }))
      })

      it('removes the lines of a key the record leaves out and appends a new key', async () => {
        const { id, filePath } = await writeNote('\n')
        const before = await notes.getNoteById(id)
        const { reviewer: _reviewer, ...rest } = before!.properties

        await notes.updateNote({ id, properties: { ...rest, priority: 'high' } })

        const after = lines.filter((line) => !line.startsWith('reviewer:'))
        after.splice(after.lastIndexOf('---'), 0, 'priority: high')
        expect(fs.readFileSync(filePath, 'utf-8')).toBe(after.join('\n'))
      })
    })

    it('T363: updates wordCount and modifiedAt', async () => {
      const created = await notes.createNote({
        title: 'Word Count Test',
        content: 'One two three.'
      })

      // Advance time
      vi.advanceTimersByTime(60000)

      const { note: updated } = await notes.updateNote({
        id: created.id,
        content: 'One two three four five six seven eight nine ten.'
      })

      expect(updated.wordCount).toBeGreaterThan(created.wordCount)
      expect(updated.modified.getTime()).toBeGreaterThan(created.modified.getTime())
    })

    it('T363: throws NOT_FOUND for non-existent note', async () => {
      await expect(
        notes.updateNote({
          id: 'nonexistent123',
          content: 'Should fail.'
        })
      ).rejects.toThrow('Note not found')
    })

    it('T363: emits UPDATED event', async () => {
      const { BrowserWindow } = await import('electron')
      const mockSend = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { isDestroyed: () => false, webContents: { send: mockSend } } as never
      ])

      const created = await notes.createNote({
        title: 'Event Update Test',
        content: 'Original.'
      })

      mockSend.mockClear() // Clear the CREATED event

      await notes.updateNote({
        id: created.id,
        content: 'Updated.'
      })

      expect(mockSend).toHaveBeenCalledWith(
        'notes:updated',
        expect.objectContaining({
          id: created.id,
          source: 'internal'
        })
      )
    })

    describe('header tags', () => {
      const fileFrontmatter = (notePath: string): Record<string, unknown> =>
        parseNote(fs.readFileSync(path.join(tempVault.path, notePath), 'utf-8')).frontmatter
      const fileHeaderTags = (notePath: string): unknown => fileFrontmatter(notePath).tags

      const indexedTags = async (
        id: string
      ): Promise<Array<{ tag: string; in_header: number | null }>> => {
        await projections.flushProjectionEvents()
        return testDb.db.all(
          sql`SELECT tag, in_header FROM note_tags WHERE note_id = ${id} ORDER BY position`
        )
      }

      const defineTagWithFields = (name: string, schema: Record<string, unknown>): void => {
        dataDb.db.run(
          sql`INSERT INTO tag_definitions (name, color, schema) VALUES (${name}, 'blue', ${JSON.stringify({ t: 1, ...schema })})`
        )
      }

      it('adds a plain #tag typed into the body to the header', async () => {
        const created = await notes.createNote({
          title: 'Inline Typing',
          content: 'Hello world',
          tags: ['project']
        })

        await notes.updateNote({ id: created.id, content: 'Hello #design world' })

        expect(fileHeaderTags(created.path)).toEqual(['project', 'design'])
        expect(await indexedTags(created.id)).toEqual([
          { tag: 'project', in_header: 1 },
          { tag: 'design', in_header: 1 }
        ])
      })

      it('removes a plain #tag deleted from the body from the header', async () => {
        const created = await notes.createNote({
          title: 'Inline Removal',
          content: 'Hello #project world',
          tags: ['project', 'kept']
        })

        await notes.updateNote({ id: created.id, content: 'Hello world' })

        expect(fileHeaderTags(created.path)).toEqual(['kept'])
        expect(await indexedTags(created.id)).toEqual([{ tag: 'kept', in_header: 1 }])
      })

      it('keeps a #tag with fields, own or inherited, in the text alone', async () => {
        defineTagWithFields('meeting', { fields: [{ name: 'Attendees' }] })
        defineTagWithFields('standup', { extends: 'Meeting' })
        defineTagWithFields('loop-a', { extends: 'loop-b' })
        defineTagWithFields('loop-b', { extends: 'loop-a' })
        dataDb.db.run(
          sql`INSERT INTO tag_definitions (name, color, schema) VALUES ('broken', 'blue', '{oops')`
        )
        const created = await notes.createNote({ title: 'Field Tags', content: 'Agenda' })

        await notes.updateNote({
          id: created.id,
          content: 'Agenda #Meeting #standup #loop-a #broken #car'
        })

        expect(fileHeaderTags(created.path)).toEqual(['loop-a', 'broken', 'car'])
        expect(await indexedTags(created.id)).toEqual([
          { tag: 'loop-a', in_header: 1 },
          { tag: 'broken', in_header: 1 },
          { tag: 'car', in_header: 1 },
          { tag: 'Meeting', in_header: 0 },
          { tag: 'standup', in_header: 0 }
        ])
      })

      it('keeps a header tag with fields when its #tag is deleted from the body', async () => {
        defineTagWithFields('meeting', { fields: [{ name: 'Attendees' }] })
        const created = await notes.createNote({
          title: 'Field Tag Removal',
          content: 'Agenda #meeting',
          tags: ['meeting']
        })

        await notes.updateNote({ id: created.id, content: 'Agenda' })

        expect(fileHeaderTags(created.path)).toEqual(['meeting'])
      })

      it('applies the plain tags of an editor report and every tag of a user edit', async () => {
        defineTagWithFields('meeting', { fields: [{ name: 'Attendees' }] })
        const created = await notes.createNote({
          title: 'Editor Report',
          content: 'Body',
          tags: ['old']
        })

        await notes.updateNote({
          id: created.id,
          headerTags: { add: ['meeting', 'car'], remove: ['old'], source: 'inline' }
        })
        expect(fileHeaderTags(created.path)).toEqual(['car'])

        await notes.updateNote({ id: created.id, headerTags: { add: ['meeting'] } })
        expect(fileHeaderTags(created.path)).toEqual(['car', 'meeting'])
      })

      it('replaces the header with a full tags list from the agent API, never adding body #tags', async () => {
        const created = await notes.createNote({
          title: 'Agent Tags',
          content: 'Body with #idea',
          tags: ['old', 'Keep']
        })

        await notes.updateNote({ id: created.id, tags: ['keep', 'new'] })

        expect(fileHeaderTags(created.path)).toEqual(['Keep', 'new'])
      })

      it('leaves the file as it is when a note with #tags is opened', async () => {
        const created = await notes.createNote({
          title: 'Open Only',
          content: 'Body with #idea',
          tags: ['project']
        })
        const filePath = path.join(tempVault.path, created.path)
        const before = fs.readFileSync(filePath, 'utf-8')

        await notes.getNoteById(created.id)
        await notes.getNoteByPath(created.path)

        expect(fs.readFileSync(filePath, 'utf-8')).toBe(before)
      })

      it('leaves the header alone on a property write', async () => {
        const created = await notes.createNote({
          title: 'Property Write',
          content: 'Body with #idea',
          tags: ['project']
        })
        const { setEntityProperties } = await import('../notes/entity-properties')

        await setEntityProperties(created.id, { status: 'done' })

        expect(fileHeaderTags(created.path)).toEqual(['project'])
        expect(fileFrontmatter(created.path).status).toBe('done')
      })

      it('applies an add, a remove and a rename to the header alone', async () => {
        const created = await notes.createNote({
          title: 'Header Edits',
          content: 'Body with #idea',
          tags: ['alpha', 'beta']
        })

        const added = await notes.updateNote({ id: created.id, headerTags: { add: ['gamma'] } })
        expect(added.headerTagChange).toEqual({ added: ['gamma'], removed: [] })
        await notes.updateNote({ id: created.id, headerTags: { remove: ['BETA'] } })
        await notes.updateNote({
          id: created.id,
          headerTags: { rename: [{ from: 'alpha', to: 'omega' }] }
        })

        expect(fileHeaderTags(created.path)).toEqual(['omega', 'gamma'])
        expect(await indexedTags(created.id)).toEqual([
          { tag: 'omega', in_header: 1 },
          { tag: 'gamma', in_header: 1 },
          { tag: 'idea', in_header: 0 }
        ])

        const filePath = path.join(tempVault.path, created.path)
        const before = fs.readFileSync(filePath, 'utf-8')
        const again = await notes.updateNote({ id: created.id, headerTags: { add: ['Gamma'] } })
        expect(again.headerTagChange).toBeNull()
        expect(fs.readFileSync(filePath, 'utf-8')).toBe(before)
      })

      it('edits a journal entry header and leaves its date and body alone', async () => {
        const relativePath = 'journal/2026-01-15.md'
        const absolutePath = path.join(tempVault.path, relativePath)
        const raw = '---\ndate: 2026-01-15\ntags:\n  - old\n---\n\nDay with #mood\n'
        fs.writeFileSync(absolutePath, raw)
        const entry = await notes.getNoteByPath(relativePath)
        await projections.flushProjectionEvents()

        await notes.updateNote({
          id: entry!.id,
          headerTags: { rename: [{ from: 'old', to: 'new' }] }
        })

        expect(fs.readFileSync(absolutePath, 'utf-8')).toBe(raw.replace('  - old', '  - new'))
        expect(await indexedTags(entry!.id)).toEqual([
          { tag: 'new', in_header: 1 },
          { tag: 'mood', in_header: 0 }
        ])
      })

      it('applies concurrent writes to one note one after another, losing none', async () => {
        const created = await notes.createNote({ title: 'Concurrent Edits', content: 'Body.' })

        await Promise.all([
          notes.updateNote({ id: created.id, headerTags: { add: ['first'] } }),
          notes.updateNote({ id: created.id, headerTags: { add: ['second'] } }),
          notes.updateNote({ id: created.id, properties: { status: 'draft' } })
        ])

        expect(fileHeaderTags(created.path)).toEqual(['first', 'second'])
        expect(fileFrontmatter(created.path).status).toBe('draft')
      })
    })

    it('skips snapshot work when content is unchanged', async () => {
      const created = await notes.createNote({
        title: 'Unchanged Content',
        content: 'Same content.'
      })

      const { note: updated } = await notes.updateNote({
        id: created.id,
        content: 'Same content.'
      })

      expect(updated.content).toBe('Same content.')
    })

    it('deletes a frontmatter key whose patch value is null, leaving siblings alone', async () => {
      // `null` is the delete sentinel: a spread merge can add and overwrite but
      // never remove, so `{ cover: undefined }` would be a silent no-op and the
      // `cover:` line would survive every "Remove cover" click.
      const created = await notes.createNote({ title: 'Cover Note', content: 'Body text.' })
      const coverRef = `../attachments/${created.id}/abc123-photo.jpg`

      await notes.updateNote({
        id: created.id,
        frontmatter: { cover: coverRef, status: 'reading' }
      })
      const filePath = path.join(tempVault.path, created.path)
      expect(fs.readFileSync(filePath, 'utf-8')).toContain(coverRef)

      const { note: cleared } = await notes.updateNote({
        id: created.id,
        frontmatter: { cover: null }
      })

      expect(cleared.frontmatter.cover).toBeUndefined()
      expect(cleared.frontmatter.status).toBe('reading')

      const raw = fs.readFileSync(filePath, 'utf-8')
      expect(raw).not.toContain('cover:')
      expect(raw).not.toContain(coverRef)
      expect(raw).toContain('status: reading')
      expect(raw).toContain('Body text.')
    })
  })

  // ==========================================================================
  // T364: renameNote - file rename + cache update
  // ==========================================================================

  describe('renameNote', () => {
    it('does not flush projections inline', async () => {
      const created = await notes.createNote({
        title: 'Rename Projection Note',
        content: 'Rename me'
      })

      flushProjectionEventsSpy.mockClear()

      await notes.renameNote(created.id, 'Renamed Projection Note')

      expect(flushProjectionEventsSpy).not.toHaveBeenCalled()
    })

    it('T364: renames file on disk', async () => {
      const created = await notes.createNote({
        title: 'Original Name',
        content: 'Content.'
      })

      const oldPath = path.join(tempVault.path, created.path)
      expect(fs.existsSync(oldPath)).toBe(true)

      const renamed = await notes.renameNote(created.id, 'New Name')

      // Old file should not exist
      expect(fs.existsSync(oldPath)).toBe(false)

      // New file should exist
      const newPath = path.join(tempVault.path, renamed.path)
      expect(fs.existsSync(newPath)).toBe(true)
      expect(renamed.title).toBe('New Name')
    })

    it('T364: updates cache path', async () => {
      const created = await notes.createNote({
        title: 'Rename Cache Test',
        content: 'Content.'
      })

      await notes.renameNote(created.id, 'Renamed Title')

      // Should be retrievable by same ID
      const retrieved = await notes.getNoteById(created.id)
      expect(retrieved).not.toBeNull()
      expect(retrieved!.title).toBe('Renamed Title')
      expect(retrieved!.path).toContain('Renamed Title')
    })

    it('rewrites inbound wiki-links vault-wide (#1711)', async () => {
      const target = await notes.createNote({
        title: 'Link Target',
        content: 'Target body.'
      })
      const source = await notes.createNote({
        title: 'Link Source',
        content:
          'Plain [[Link Target]], heading [[Link Target#Notes]], alias [[Link Target|the label]], other [[Unrelated]].'
      })
      const selfLinker = await notes.createNote({
        title: 'Self Rename',
        content: 'I mention [[Self Rename]] and [[Link Target]].'
      })

      // The rewrite finds sources through note_links; settle the projector
      // the way a live vault has long since settled it before a rename.
      await projections.flushProjectionEvents()
      flushProjectionEventsSpy.mockClear()

      await notes.renameNote(target.id, 'Renamed Target')

      const sourceNote = await notes.getNoteById(source.id)
      expect(sourceNote!.content.trimEnd()).toBe(
        'Plain [[Renamed Target]], heading [[Renamed Target#Notes]], alias [[Renamed Target|the label]], other [[Unrelated]].'
      )

      // A note that links to itself is rewritten from its post-rename path.
      await projections.flushProjectionEvents()
      flushProjectionEventsSpy.mockClear()
      await notes.renameNote(selfLinker.id, 'Self Renamed')
      const selfNote = await notes.getNoteById(selfLinker.id)
      expect(selfNote!.content.trimEnd()).toBe('I mention [[Self Renamed]] and [[Renamed Target]].')
    })

    it('tells an open journal its header tags alone when a rename rewrites its links', async () => {
      const target = await notes.createNote({ title: 'Journal Link Target', content: 'Body.' })
      const journalPath = path.join(tempVault.journalDir, '2026-01-15.md')
      fs.writeFileSync(
        journalPath,
        '---\ndate: 2026-01-15\ntags:\n  - daily\n---\n\nSaw [[Journal Link Target]] #mood\n'
      )
      await notes.getNoteByPath('journal/2026-01-15.md')
      await projections.flushProjectionEvents()
      const { BrowserWindow } = await import('electron')
      const mockSend = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { isDestroyed: () => false, webContents: { send: mockSend } } as never
      ])

      await notes.renameNote(target.id, 'Journal Link Renamed')

      expect(fs.readFileSync(journalPath, 'utf-8')).toContain('[[Journal Link Renamed]]')
      expect(mockSend).toHaveBeenCalledWith(
        JournalChannels.events.ENTRY_UPDATED,
        expect.objectContaining({ entry: expect.objectContaining({ tags: ['daily'] }) })
      )
    })

    it('leaves a link inside an HTML block file as written when its target is renamed', async () => {
      const target = await notes.createNote({ title: 'Block Target', content: 'Target body.' })
      const source = await notes.createNote({ title: 'Block Source', content: 'Placeholder' })
      const blockRef = `attachments/${source.id}/chart.html`
      const blockHtml = '<p>Chart of [[Block Target]]</p>\n'
      const blockPath = path.join(tempVault.path, blockRef)
      fs.mkdirSync(path.dirname(blockPath), { recursive: true })
      fs.writeFileSync(blockPath, blockHtml)
      await notes.updateNote({ id: source.id, content: `![chart](${blockRef})` })
      const sourceFile = path.join(tempVault.path, source.path)
      const sourceRaw = fs.readFileSync(sourceFile, 'utf-8')
      const { saveExtractedPart } = await import('@main/database/queries/extracted-text')
      saveExtractedPart(
        testDb.db,
        { noteId: source.id, source: 'chart.html' },
        1,
        'html',
        'Chart of [[Block Target]]'
      )
      await projections.flushProjectionEvents()
      flushProjectionEventsSpy.mockClear()

      await notes.renameNote(target.id, 'Renamed Block Target')

      expect(fs.readFileSync(blockPath, 'utf-8')).toBe(blockHtml)
      expect(fs.readFileSync(sourceFile, 'utf-8')).toBe(sourceRaw)
    })

    it('T364: generates unique path on collision', async () => {
      await notes.createNote({
        title: 'Existing Name',
        content: 'First note.'
      })

      const second = await notes.createNote({
        title: 'Will Be Renamed',
        content: 'Second note.'
      })

      const renamed = await notes.renameNote(second.id, 'Existing Name')

      // Should have unique path
      expect(renamed.path).not.toBe('notes/Existing-Name.md')
    })

    it('T364: emits RENAMED event', async () => {
      const { BrowserWindow } = await import('electron')
      const mockSend = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { isDestroyed: () => false, webContents: { send: mockSend } } as never
      ])

      const created = await notes.createNote({
        title: 'Rename Event Test',
        content: 'Content.'
      })

      mockSend.mockClear()

      await notes.renameNote(created.id, 'Renamed Event Test')

      expect(mockSend).toHaveBeenCalledWith(
        'notes:renamed',
        expect.objectContaining({
          id: created.id,
          oldTitle: 'Rename Event Test',
          newTitle: 'Renamed Event Test'
        })
      )
    })

    it('preserves binary file extension on rename', async () => {
      // #given — a PNG file in the vault with 'image' fileType in cache
      const binaryContent = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const binaryPath = path.join(tempVault.notesDir, 'photo.png')
      fs.writeFileSync(binaryPath, binaryContent)

      const { insertNoteCache } = await import('@main/database/queries/notes')
      insertNoteCache(testDb.db, {
        id: 'binary-rename-1',
        path: 'notes/photo.png',
        title: 'photo',
        fileType: 'image',
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      })

      // #when
      const renamed = await notes.renameNote('binary-rename-1', 'vacation')

      // #then — extension stays .png, not replaced with .md
      expect(renamed.path).toMatch(/vacation.*\.png$/)
      expect(renamed.path).not.toMatch(/\.md/)

      const newAbsPath = path.join(tempVault.path, renamed.path)
      expect(fs.existsSync(newAbsPath)).toBe(true)
      expect(fs.existsSync(binaryPath)).toBe(false)
      expect(Buffer.compare(fs.readFileSync(newAbsPath), binaryContent)).toBe(0)
    })

    it('binary rename coexists with same-name .md file', async () => {
      // #given — an existing .md note "photo" + a .png file with different name
      await notes.createNote({ title: 'photo', content: 'A note about photos.' })

      const binaryContent = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
      const binaryPath = path.join(tempVault.notesDir, 'camera-shot.png')
      fs.writeFileSync(binaryPath, binaryContent)

      const { insertNoteCache } = await import('@main/database/queries/notes')
      insertNoteCache(testDb.db, {
        id: 'binary-rename-2',
        path: 'notes/camera-shot.png',
        title: 'camera-shot',
        fileType: 'image',
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      })

      // #when — rename .png to "photo" (same base as .md but different ext = no collision)
      const renamed = await notes.renameNote('binary-rename-2', 'photo')

      // #then — photo.md and photo.png coexist, no dedup suffix needed
      expect(renamed.path).toBe('notes/photo.png')
    })
  })

  // ==========================================================================
  // T365: moveNote - folder move + cache update
  // ==========================================================================

  describe('moveNote', () => {
    it('does not flush projections inline', async () => {
      const created = await notes.createNote({
        title: 'Move Projection Note',
        content: 'Move me'
      })

      flushProjectionEventsSpy.mockClear()

      await notes.moveNote(created.id, 'archive')

      expect(flushProjectionEventsSpy).not.toHaveBeenCalled()
    })

    it('T365: moves file to new folder', async () => {
      const created = await notes.createNote({
        title: 'Move Test',
        content: 'Content to move.'
      })

      const oldPath = path.join(tempVault.path, created.path)
      expect(fs.existsSync(oldPath)).toBe(true)

      const moved = await notes.moveNote(created.id, 'archive')

      // Old file should not exist
      expect(fs.existsSync(oldPath)).toBe(false)

      // New file should exist in archive folder
      const newPath = path.join(tempVault.path, moved.path)
      expect(fs.existsSync(newPath)).toBe(true)
      expect(moved.path).toContain('archive/')
    })

    it('T365: creates target folder if needed', async () => {
      const created = await notes.createNote({
        title: 'Nested Move Test',
        content: 'Content.'
      })

      const targetFolder = path.join(tempVault.path, 'deep', 'nested', 'folder')
      expect(fs.existsSync(targetFolder)).toBe(false)

      await notes.moveNote(created.id, 'deep/nested/folder')

      expect(fs.existsSync(targetFolder)).toBe(true)
    })

    it('T365: handles filename collision in target folder', async () => {
      // Create note in target folder first
      await notes.createNote({
        title: 'Same Name',
        content: 'In target folder.',
        folder: 'target'
      })

      // Create note to move
      const toMove = await notes.createNote({
        title: 'Same Name',
        content: 'In root folder.'
      })

      const moved = await notes.moveNote(toMove.id, 'target')

      // Should have unique path in target
      expect(moved.path).not.toBe('notes/target/Same-Name.md')
    })

    it('T365: emits MOVED event', async () => {
      const { BrowserWindow } = await import('electron')
      const mockSend = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { isDestroyed: () => false, webContents: { send: mockSend } } as never
      ])

      const created = await notes.createNote({
        title: 'Move Event Test',
        content: 'Content.'
      })

      mockSend.mockClear()

      await notes.moveNote(created.id, 'moved-folder')

      expect(mockSend).toHaveBeenCalledWith(
        'notes:moved',
        expect.objectContaining({
          id: created.id,
          oldPath: created.path
        })
      )
    })

    it('re-points the refs the body carries so embeds survive the move', async () => {
      const created = await notes.createNote({
        title: 'Embed Move Test',
        content: '![shot](../attachments/n1/shot.png)'
      })

      // `newFolder` is vault-relative: notes/Embed-Move-Test.md →
      // notes/archive/2026/Embed-Move-Test.md, two folders deeper.
      const moved = await notes.moveNote(created.id, 'notes/archive/2026')

      const onDisk = fs.readFileSync(path.join(tempVault.path, moved.path), 'utf8')
      expect(onDisk).toContain('![shot](../../../attachments/n1/shot.png)')
    })

    it('writes nothing when the move leaves every ref resolving', async () => {
      const created = await notes.createNote({
        title: 'Same Depth Move',
        content: '![shot](../attachments/n1/shot.png)'
      })

      const before = fs.readFileSync(path.join(tempVault.path, created.path), 'utf8')

      // notes/Same-Depth-Move.md → sibling/Same-Depth-Move.md: same depth, so
      // `../attachments/...` is still correct and the file must not be rewritten.
      const moved = await notes.moveNote(created.id, 'sibling')

      expect(fs.readFileSync(path.join(tempVault.path, moved.path), 'utf8')).toBe(before)
    })

    it('hands the rewritten body to the note Y.Doc, not just to the file', async () => {
      crdtMocks.feedExternalEditToCrdt.mockClear()
      const created = await notes.createNote({
        title: 'Crdt Push On Move',
        content: '![shot](../attachments/n1/shot.png)'
      })

      await notes.moveNote(created.id, 'notes/archive/2026')

      expect(crdtMocks.feedExternalEditToCrdt).toHaveBeenCalledTimes(1)
      const [noteId, body] = crdtMocks.feedExternalEditToCrdt.mock.calls[0]
      expect(noteId).toBe(created.id)
      // The corrected ref, not the one that was on disk before the move.
      expect(body).toContain('../../../attachments/n1/shot.png')
    })

    it('leaves the Y.Doc alone when the move rewrote nothing', async () => {
      crdtMocks.feedExternalEditToCrdt.mockClear()
      const created = await notes.createNote({
        title: 'No Crdt Push On Move',
        content: '![shot](../attachments/n1/shot.png)'
      })

      await notes.moveNote(created.id, 'sibling')

      expect(crdtMocks.feedExternalEditToCrdt).not.toHaveBeenCalled()
    })

    it('preserves binary content on move (no frontmatter injection)', async () => {
      // #given — a binary file in the vault
      const binaryContent = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const binaryPath = path.join(tempVault.notesDir, 'image.png')
      fs.writeFileSync(binaryPath, binaryContent)

      const { insertNoteCache } = await import('@main/database/queries/notes')
      insertNoteCache(testDb.db, {
        id: 'binary-move-1',
        path: 'notes/image.png',
        title: 'image',
        fileType: 'image',
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      })

      // #when
      const moved = await notes.moveNote('binary-move-1', 'archive')

      // #then — binary content preserved, not serialized with frontmatter
      expect(moved.path).toContain('archive/')
      expect(moved.path).toMatch(/\.png$/)

      const newAbsPath = path.join(tempVault.path, moved.path)
      expect(fs.existsSync(newAbsPath)).toBe(true)
      expect(fs.existsSync(binaryPath)).toBe(false)
      expect(Buffer.compare(fs.readFileSync(newAbsPath), binaryContent)).toBe(0)
    })
  })

  // ==========================================================================
  // T366: deleteNote - file + cache deletion
  // ==========================================================================

  describe('deleteNote', () => {
    it('does not flush projections inline', async () => {
      const created = await notes.createNote({
        title: 'Delete Projection Note',
        content: 'Delete me'
      })

      flushProjectionEventsSpy.mockClear()

      await notes.deleteNote(created.id, withoutSync)

      expect(flushProjectionEventsSpy).not.toHaveBeenCalled()
    })

    it('T366: deletes file from disk', async () => {
      const created = await notes.createNote({
        title: 'Delete Test',
        content: 'Content to delete.'
      })

      const filePath = path.join(tempVault.path, created.path)
      expect(fs.existsSync(filePath)).toBe(true)

      await notes.deleteNote(created.id, withoutSync)

      expect(fs.existsSync(filePath)).toBe(false)
    })

    it('T366: removes from cache', async () => {
      const created = await notes.createNote({
        title: 'Cache Delete Test',
        content: 'Content.'
      })

      await notes.deleteNote(created.id, withoutSync)

      const retrieved = await notes.getNoteById(created.id)
      expect(retrieved).toBeNull()
    })

    it('T366: throws NOT_FOUND for non-existent note', async () => {
      await expect(notes.deleteNote('nonexistent123', withoutSync)).rejects.toThrow(
        'Note not found'
      )
    })

    it('T366: emits DELETED event', async () => {
      const { BrowserWindow } = await import('electron')
      const mockSend = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { isDestroyed: () => false, webContents: { send: mockSend } } as never
      ])

      const created = await notes.createNote({
        title: 'Delete Event Test',
        content: 'Content.'
      })

      mockSend.mockClear()

      await notes.deleteNote(created.id, withoutSync)

      expect(mockSend).toHaveBeenCalledWith(
        'notes:deleted',
        expect.objectContaining({
          id: created.id,
          path: created.path,
          source: 'internal'
        })
      )
    })
  })

  // ==========================================================================
  // T367: listNotes - pagination and filters
  // ==========================================================================

  describe('listNotes', () => {
    beforeEach(async () => {
      // Create several notes for list tests
      await notes.createNote({ title: 'Note A', content: 'Content A.', tags: ['alpha'] })
      vi.advanceTimersByTime(1000)
      await notes.createNote({ title: 'Note B', content: 'Content B.', tags: ['beta'] })
      vi.advanceTimersByTime(1000)
      await notes.createNote({
        title: 'Note C',
        content: 'Content C.',
        tags: ['alpha'],
        folder: 'subfolder'
      })
    })

    it('T367: returns notes with pagination', async () => {
      const result = notes.listNotes({ limit: 2 })

      expect(result.notes.length).toBe(2)
      expect(result.total).toBe(3)
      expect(result.hasMore).toBe(true)
    })

    it('T367: supports offset for pagination', async () => {
      const page1 = notes.listNotes({ limit: 2, offset: 0 })
      const page2 = notes.listNotes({ limit: 2, offset: 2 })

      expect(page1.notes.length).toBe(2)
      expect(page2.notes.length).toBe(1)
      expect(page2.hasMore).toBe(false)
    })

    it('T367: filters by folder', async () => {
      // Folder filter uses path prefix, so we need the full relative path
      const result = notes.listNotes({ folder: 'subfolder' })

      expect(result.notes.length).toBe(1)
      expect(result.notes[0].title).toBe('Note C')
    })

    it('T367: filters by tags', async () => {
      const result = notes.listNotes({ tags: ['alpha'] })

      expect(result.notes.length).toBe(2)
      expect(result.notes.every((n) => n.tags.includes('alpha'))).toBe(true)
    })

    it('T367: sorts by modified descending (default)', async () => {
      const result = notes.listNotes({})

      // Most recently created should be first
      expect(result.notes[0].title).toBe('Note C')
    })

    // ------------------------------------------------------------------
    // #445: sidebar-shaped rows
    // ------------------------------------------------------------------

    it('#445: omitting fields keeps the full row byte-identical (back-compat)', async () => {
      const legacy = notes.listNotes({})
      const explicitFull = notes.listNotes({ fields: 'full' })

      expect(explicitFull).toEqual(legacy)
      expect(legacy.notes.every((n) => typeof n.snippet === 'string')).toBe(true)
      expect(legacy.notes.every((n) => 'mimeType' in n && 'fileSize' in n)).toBe(true)
    })

    it("#445: fields: 'tree' drops snippet and file metadata but keeps every field the sidebar renders", async () => {
      const full = notes.listNotes({})
      const tree = notes.listNotes({ fields: 'tree' })

      expect(tree.notes).toHaveLength(full.notes.length)
      expect(tree.total).toBe(full.total)
      expect(tree.hasMore).toBe(full.hasMore)

      for (const note of tree.notes) {
        expect('snippet' in note).toBe(false)
        expect('mimeType' in note).toBe(false)
        expect('fileSize' in note).toBe(false)
      }

      // buildTreeFromNotes / noteMap / the row renderer read exactly these.
      const sidebarView = (list: typeof full.notes) =>
        list.map((n) => ({
          id: n.id,
          path: n.path,
          title: n.title,
          modified: n.modified,
          tags: n.tags,
          emoji: n.emoji,
          localOnly: n.localOnly,
          fileType: n.fileType
        }))

      expect(sidebarView(tree.notes)).toEqual(sidebarView(full.notes))
    })

    it('#445: cuts the whole-vault sidebar payload for a large vault', async () => {
      const { insertNoteCache } = await import('@main/database/queries/notes')

      // A realistic markdown vault row: ~200-char snippet, mime/size present.
      const snippet = 'x'.repeat(200)
      for (let i = 0; i < 500; i++) {
        insertNoteCache(testDb.db, {
          id: `bulk-${i}`,
          path: `notes/bulk-${i}.md`,
          title: `Bulk note ${i}`,
          contentHash: `hash-${i}`,
          fileType: 'markdown',
          mimeType: 'text/markdown',
          fileSize: 4096,
          wordCount: 320,
          snippet,
          createdAt: '2026-01-15T12:00:00.000Z',
          modifiedAt: '2026-01-15T12:00:00.000Z',
          indexedAt: '2026-01-15T12:00:00.000Z'
        })
      }

      const fullBytes = JSON.stringify(notes.listNotes({ limit: 10000 })).length
      const treeBytes = JSON.stringify(notes.listNotes({ limit: 10000, fields: 'tree' })).length

      // Same rows either way — this is a payload cut, not a row cut.
      expect(notes.listNotes({ limit: 10000, fields: 'tree' }).notes).toHaveLength(503)
      expect(treeBytes).toBeLessThan(fullBytes * 0.5)
    })
  })

  // ==========================================================================
  // T368: getTagsWithCounts - tag aggregation
  // ==========================================================================

  describe('getTagsWithCounts', () => {
    it('T368: returns tags sorted by count descending', async () => {
      await notes.createNote({ title: 'Note 1', content: 'C.', tags: ['common', 'rare'] })
      await notes.createNote({ title: 'Note 2', content: 'C.', tags: ['common'] })
      await notes.createNote({ title: 'Note 3', content: 'C.', tags: ['common'] })

      const tags = notes.getTagsWithCounts()

      // 'common' should be first (3 uses), 'rare' second (1 use)
      expect(tags[0].tag).toBe('common')
      expect(tags[0].count).toBe(3)
      expect(tags[1].tag).toBe('rare')
      expect(tags[1].count).toBe(1)
    })
  })

  // ==========================================================================
  // T369: getNoteLinks - outgoing + incoming
  // ==========================================================================

  describe('getNoteLinks', () => {
    it('T369: returns outgoing links (wiki links in content)', async () => {
      // Create target note first
      const target = await notes.createNote({
        title: 'Target Note',
        content: 'I am the target.'
      })

      // Create source note with wiki link
      const source = await notes.createNote({
        title: 'Source Note',
        content: 'This links to [[Target Note]].'
      })

      const links = await notes.getNoteLinks(source.id)

      expect(links.outgoing.length).toBe(1)
      expect(links.outgoing[0].targetTitle).toBe('Target Note')
      expect(links.outgoing[0].targetId).toBe(target.id)
    })

    it('T369: returns incoming links (backlinks)', async () => {
      const target = await notes.createNote({
        title: 'Linked To',
        content: 'I have backlinks.'
      })

      await notes.createNote({
        title: 'Linker 1',
        content: 'Links to [[Linked To]].'
      })

      await notes.createNote({
        title: 'Linker 2',
        content: 'Also links to [[Linked To]].'
      })

      const links = await notes.getNoteLinks(target.id)

      expect(links.incoming.length).toBe(2)
    })

    it('T369: handles unresolved links (targetId: null)', async () => {
      const source = await notes.createNote({
        title: 'Broken Link Note',
        content: 'Links to [[Non Existent Page]].'
      })

      const links = await notes.getNoteLinks(source.id)

      expect(links.outgoing.length).toBe(1)
      expect(links.outgoing[0].targetTitle).toBe('Non Existent Page')
      expect(links.outgoing[0].targetId).toBeNull()
    })

    it('keeps a link to a deleted note as unresolved, and resolves it again on re-create', async () => {
      const target = await notes.createNote({ title: 'Doomed Target', content: 'Soon gone.' })
      const source = await notes.createNote({
        title: 'Survivor',
        content: 'Points at [[Doomed Target]].'
      })

      await notes.deleteNote(target.id, withoutSync)

      expect((await notes.getNoteLinks(source.id)).outgoing).toEqual([
        { sourceId: source.id, targetId: null, targetTitle: 'Doomed Target' }
      ])

      const recreated = await notes.createNote({ title: 'Doomed Target', content: 'Back.' })

      expect((await notes.getNoteLinks(source.id)).outgoing).toEqual([
        { sourceId: source.id, targetId: recreated.id, targetTitle: 'Doomed Target' }
      ])
      expect((await notes.getNoteLinks(recreated.id)).incoming.map((bl) => bl.sourceId)).toEqual([
        source.id
      ])
    })

    it('lists a canvas arrow as an outgoing link on its source and a backlink on its target', async () => {
      const from = await notes.createNote({ title: 'Arrow From', content: 'No links.' })
      const to = await notes.createNote({ title: 'Arrow To', content: 'No links.' })
      const bystander = await notes.createNote({ title: 'Bystander', content: 'No links.' })
      const insertCanvas = dataDb.sqlite.prepare(
        "INSERT INTO canvases (id, vault_id, title, snapshot_ciphertext, vector_clock, created_at, updated_at, deleted_at) VALUES (?, 'v1', ?, '', '{}', 1, 1, ?)"
      )
      insertCanvas.run('c-live', 'Map', null)
      insertCanvas.run('c-dead', 'Gone', 5)
      const insertEdge = dataDb.sqlite.prepare(
        "INSERT INTO canvas_entity_edges (canvas_id, arrow_id, source_type, source_id, target_type, target_id) VALUES (?, ?, 'note', ?, 'note', ?)"
      )
      insertEdge.run('c-live', 'a1', from.id, to.id)
      insertEdge.run('c-live', 'a2', from.id, to.id)
      insertEdge.run('c-dead', 'a1', bystander.id, to.id)
      const via = { kind: 'canvas', canvasId: 'c-live', canvasTitle: 'Map' }

      expect((await notes.getNoteLinks(from.id)).outgoing).toEqual([
        { sourceId: from.id, targetId: to.id, targetTitle: 'Arrow To', via }
      ])
      expect((await notes.getNoteLinks(to.id)).incoming).toEqual([
        expect.objectContaining({ sourceId: from.id, sourceTitle: 'Arrow From', contexts: [], via })
      ])
      expect((await notes.getNoteLinks(bystander.id)).outgoing).toEqual([])
    })

    it('includes property-relation backlinks labeled with the property name', async () => {
      const { setPropertyRefs } = await import('@main/database/queries/notes')

      const target = await notes.createNote({
        title: 'Relation Target',
        content: 'I am referenced through a relation property.'
      })
      const source = await notes.createNote({
        title: 'Relation Source',
        content: 'No wiki link here, only a property.'
      })

      setPropertyRefs(testDb.db, source.id, { father: [`memry://note/${target.id}`] })

      const links = await notes.getNoteLinks(target.id)

      expect(links.incoming).toContainEqual(
        expect.objectContaining({
          sourceId: source.id,
          sourceTitle: 'Relation Source',
          via: { kind: 'property', propertyName: 'father' }
        })
      )
    })

    it('does not give a property-relation backlink the wiki link its source also has', async () => {
      const { setPropertyRefs } = await import('@main/database/queries/notes')

      const target = await notes.createNote({
        title: 'Dual Referenced',
        content: 'Referenced two ways from one source.'
      })
      const source = await notes.createNote({
        title: 'Dual Source',
        content: 'Mentions [[Dual Referenced]] once in prose.'
      })

      setPropertyRefs(testDb.db, source.id, { father: [`memry://note/${target.id}`] })

      const links = await notes.getNoteLinks(target.id)
      const wikiEntry = links.incoming.find((bl) => bl.sourceId === source.id && !bl.via)
      const propertyEntry = links.incoming.find((bl) => bl.sourceId === source.id && bl.via)

      expect(wikiEntry?.contexts.length).toBe(1)
      // The snippets belong to the `[[Dual Referenced]]` occurrence. Repeating
      // them under the "father" card would show the same excerpt twice and give
      // that card a mention count it did not earn.
      expect(propertyEntry?.contexts).toEqual([])
    })

    it('keeps a backlink from a comment but shows no comment text in its excerpts', async () => {
      const target = await notes.createNote({ title: 'Hidden Target', content: 'Target.' })
      const mixed = await notes.createNote({
        title: 'Mixed Source',
        content:
          'Seen [[Hidden Target]] here %% [[Hidden Target]] secret %% <!-- [[Hidden Target]] note --> end.'
      })
      const hidden = await notes.createNote({
        title: 'Hidden Source',
        content: 'Before.\n\n%%\nblock [[Hidden Target]] secret\n%%\n\nAfter.'
      })

      const incoming = (await notes.getNoteLinks(target.id)).incoming

      expect(incoming.find((bl) => bl.sourceId === mixed.id)?.contexts).toEqual([
        { snippet: 'Seen [[Hidden Target]] here   end.', linkStart: 5, linkEnd: 22 }
      ])
      expect(incoming.find((bl) => bl.sourceId === hidden.id)?.contexts).toEqual([])
    })

    it('excludes a property-relation backlink whose source note was deleted', async () => {
      const { setPropertyRefs } = await import('@main/database/queries/notes')

      const target = await notes.createNote({
        title: 'Relation Target 2',
        content: 'Target of a dangling relation.'
      })
      const ghost = await notes.createNote({
        title: 'Ghost Source',
        content: 'About to be deleted.'
      })

      setPropertyRefs(testDb.db, ghost.id, { father: [`memry://note/${target.id}`] })
      await notes.deleteNote(ghost.id, withoutSync)

      const links = await notes.getNoteLinks(target.id)

      expect(links.incoming.some((bl) => bl.sourceId === ghost.id)).toBe(false)
    })
  })

  // ==========================================================================
  // T370: Folder operations
  // ==========================================================================

  describe('folder operations', () => {
    describe('getFolders', () => {
      it('T370: lists all folders in notes directory', async () => {
        // Create some notes in folders
        await notes.createNote({ title: 'A', content: 'C.', folder: 'folder1' })
        await notes.createNote({ title: 'B', content: 'C.', folder: 'folder2' })
        await notes.createNote({ title: 'C', content: 'C.', folder: 'folder1/nested' })

        const folders = await notes.getFolders()
        const folderPaths = folders.map((f) => f.path)

        expect(folderPaths).toContain('folder1')
        expect(folderPaths).toContain('folder2')
        expect(folderPaths).toContain('folder1/nested')
      })

      it('hides the canvases folder — canvases have their own sidebar section', async () => {
        // #given — the canvas store creates `<vault>/canvases` the first time a
        // canvas is saved, plus a subfolder for a foldered canvas.
        await notes.createFolder('canvases/work')

        const folderPaths = (await notes.getFolders()).map((f) => f.path)

        expect(folderPaths).not.toContain('canvases')
        expect(folderPaths).not.toContain('canvases/work')
      })

      it('hides the journal folder as an exact subtree, and shows it when asked', async () => {
        const config = {
          excludePatterns: [],
          defaultNoteFolder: 'notes',
          journalFolder: 'Life/Daily',
          journalDateFormat: 'YYYY/MM/YYYY-MM-DD',
          attachmentsFolder: 'attachments'
        } satisfies VaultConfig
        vi.mocked(vaultIndex.getConfig).mockReturnValue(config)
        await notes.createFolder('Life/Daily/2026/10')
        await notes.createFolder('Life/Projects')

        // Only the journal subtree goes; the rest of `Life` stays.
        const hidden = (await notes.getFolders()).map((f) => f.path)
        expect(hidden).toContain('Life')
        expect(hidden).toContain('Life/Projects')
        expect(hidden).not.toContain('Life/Daily')
        expect(hidden).not.toContain('Life/Daily/2026/10')

        vi.mocked(vaultIndex.getConfig).mockReturnValue({ ...config, journalShowInSidebar: true })
        const shown = (await notes.getFolders()).map((f) => f.path)
        expect(shown).toContain('Life/Daily')
        expect(shown).toContain('Life/Daily/2026/10')
      })

      it('includes folder icons from database config rows', async () => {
        const { folderConfigs } = await import('@memry/db-schema/schema/folder-configs')
        await notes.createFolder('configured')
        dataDb.db
          .insert(folderConfigs)
          .values({
            path: 'configured',
            icon: '📁',
            clock: {},
            createdAt: '2026-01-15T12:00:00.000Z',
            modifiedAt: '2026-01-15T12:00:00.000Z'
          })
          .run()

        const folders = await notes.getFolders()

        expect(folders.find((folder) => folder.path === 'configured')?.icon).toBe('📁')
      })
    })

    describe('createFolder', () => {
      it('T370: creates nested directories', async () => {
        await notes.createFolder('new/nested/folder')

        const folderPath = path.join(tempVault.path, 'new', 'nested', 'folder')
        expect(fs.existsSync(folderPath)).toBe(true)
      })
    })

    describe('renameFolder', () => {
      it('T370: renames folder atomically', async () => {
        await notes.createFolder('old-name')
        await notes.createNote({ title: 'Inside', content: 'C.', folder: 'old-name' })

        await notes.renameFolder('old-name', 'new-name')

        expect(fs.existsSync(path.join(tempVault.path, 'old-name'))).toBe(false)
        expect(fs.existsSync(path.join(tempVault.path, 'new-name'))).toBe(true)
        // Note should still exist in renamed folder
        expect(fs.existsSync(path.join(tempVault.path, 'new-name', 'Inside.md'))).toBe(true)
      })

      it('takes the journal setting along when the journal folder or a parent moves', async () => {
        const base = vi.mocked(vaultIndex.getConfig).getMockImplementation()?.()
        vi.mocked(vaultIndex.getConfig).mockReturnValue({ ...base!, journalFolder: 'Life/Daily' })
        await notes.createFolder('Life/Daily')
        await notes.createFolder('Elsewhere')
        await notes.createFolder('Archive')

        const journalSetting = () => readVaultConfig(tempVault.path).journalFolder

        await notes.renameFolder('Elsewhere', 'Moved')
        expect(journalSetting()).not.toBe('Moved')

        await notes.renameFolder('Life', 'Archive/Life')
        expect(journalSetting()).toBe('Archive/Life/Daily')
      })

      it('moves the index rows of nested notes and files without the watcher (#2513)', async () => {
        // #given a folder with a subfolder, notes at both levels, and an image
        const top = await notes.createNote({ title: 'Top', content: 'T.', folder: 'Work' })
        const deep = await notes.createNote({ title: 'Deep', content: 'D.', folder: 'Work/Sub' })
        const outside = await notes.createNote({ title: 'Out', content: 'O.', folder: 'Other' })
        await notes.createFolder('Archive')
        fs.writeFileSync(path.join(tempVault.path, 'Work', 'pic.png'), Buffer.from([0x89, 0x50]))
        const { insertNoteCache, listNoteCacheUnderFolder } =
          await import('@main/database/queries/notes')
        insertNoteCache(testDb.db, {
          id: 'image-in-work',
          path: 'Work/pic.png',
          title: 'pic',
          fileType: 'image',
          createdAt: '2026-01-15T12:00:00.000Z',
          modifiedAt: '2026-01-15T12:00:00.000Z'
        })

        // #when the folder is moved under another one, with no watcher running
        await notes.renameFolder('Work', 'Archive/Work')

        // #then every row points at the new path, ids kept, none left behind
        expect(listNoteCacheUnderFolder(testDb.db, 'Work')).toEqual([])
        expect(
          listNoteCacheUnderFolder(testDb.db, 'Archive/Work').toSorted((a, b) =>
            a.path.localeCompare(b.path)
          )
        ).toEqual(
          [
            { id: top.id, path: 'Archive/Work/Top.md' },
            { id: deep.id, path: 'Archive/Work/Sub/Deep.md' },
            { id: 'image-in-work', path: 'Archive/Work/pic.png' }
          ].toSorted((a, b) => a.path.localeCompare(b.path))
        )
        expect(listNoteCacheUnderFolder(testDb.db, 'Other')).toEqual([
          { id: outside.id, path: outside.path }
        ])
      })
    })

    describe('deleteFolder', () => {
      it('T370: deletes folder recursively', async () => {
        await notes.createNote({ title: 'To Delete', content: 'C.', folder: 'delete-me' })

        const folderPath = path.join(tempVault.path, 'delete-me')
        expect(fs.existsSync(folderPath)).toBe(true)

        await notes.deleteFolder('delete-me')

        expect(fs.existsSync(folderPath)).toBe(false)
      })

      // Windows reads a peer's `Work.` as `Work`, so the delete is refused, with
      // copy the user can act on rather than an untranslated sentence.
      it('refuses on Windows a folder whose name ends in a dot or space, and deletes nothing', async () => {
        const platform = process.platform
        Object.defineProperty(process, 'platform', { value: 'win32' })
        const folderPath = path.join(tempVault.path, 'Work.')
        fs.mkdirSync(folderPath)
        try {
          await expect(notes.deleteFolder('Work.')).rejects.toThrow(
            'errors:folder.deleteWindowsName'
          )
          expect(fs.existsSync(folderPath)).toBe(true)
        } finally {
          Object.defineProperty(process, 'platform', { value: platform })
        }
      })
    })
  })

  // ==========================================================================
  // T371: noteExists - by title and path
  // ==========================================================================

  describe('noteExists', () => {
    it('T371: returns true for existing path', async () => {
      const created = await notes.createNote({
        title: 'Exists Test',
        content: 'Content.'
      })

      const exists = notes.noteExists(created.path)
      expect(exists).toBe(true)
    })

    it('T371: returns true for existing title', async () => {
      await notes.createNote({
        title: 'Title Exists',
        content: 'Content.'
      })

      const exists = notes.noteExists('Title Exists')
      expect(exists).toBe(true)
    })

    it('T371: returns false for non-existent', async () => {
      const exists = notes.noteExists('Does Not Exist')
      expect(exists).toBe(false)
    })
  })

  describe('file metadata and external utilities', () => {
    it('returns file metadata for cached non-markdown files and clears missing files', async () => {
      const { insertNoteCache } = await import('@main/database/queries/notes')
      const imagePath = path.join(tempVault.notesDir, 'photo.png')
      fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      insertNoteCache(testDb.db, {
        id: 'image-file-1',
        path: 'notes/photo.png',
        title: 'photo',
        fileType: 'image',
        mimeType: 'image/png',
        fileSize: 4,
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      })

      const file = await notes.getFileById('image-file-1')
      expect(file).toMatchObject({
        id: 'image-file-1',
        fileType: 'image',
        mimeType: 'image/png',
        fileSize: 4
      })

      fs.unlinkSync(imagePath)
      await expect(notes.getFileById('image-file-1')).resolves.toBeNull()
      await expect(notes.getFileById('missing-file')).resolves.toBeNull()

      const markdown = await notes.createNote({ title: 'Markdown File', content: 'C.' })
      await expect(notes.getFileById(markdown.id)).resolves.toBeNull()
    })

    it('keeps a synced file whose bytes have not downloaded yet (#5616)', async () => {
      const { getNoteMetadataById, upsertNoteMetadata } = await import('@memry/storage-data')
      const row = {
        id: 'synced-pdf',
        path: 'notes/report.pdf',
        title: 'report',
        fileType: 'pdf' as const,
        mimeType: 'application/pdf',
        fileSize: 10,
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      }
      // As a pull leaves it: the attachment id on the canonical row only.
      upsertNoteMetadata(dataDb.db, { ...row, attachmentId: 'att-report' })
      const { insertNoteCache } = await import('@main/database/queries/notes')
      insertNoteCache(testDb.db, row)

      await expect(notes.getFileById('synced-pdf')).resolves.toMatchObject({
        id: 'synced-pdf',
        path: 'notes/report.pdf',
        fileType: 'pdf'
      })
      expect(getNoteMetadataById(dataDb.db, 'synced-pdf')?.attachmentId).toBe('att-report')
    })

    it('returns the filed voice transcript with audio file metadata', async () => {
      const { insertNoteCache } = await import('@main/database/queries/notes')
      const { inboxItems } = await import('@memry/db-schema/schema/inbox')
      const audioPath = path.join(tempVault.notesDir, 'standup.webm')
      fs.writeFileSync(audioPath, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      insertNoteCache(testDb.db, {
        id: 'voice-file-1',
        path: 'notes/standup.webm',
        title: 'standup',
        fileType: 'audio',
        mimeType: 'audio/webm',
        fileSize: 4,
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      })
      dataDb.db
        .insert(inboxItems)
        .values({
          id: 'inbox-voice-1',
          type: 'voice',
          title: 'standup',
          createdAt: '2026-01-15T12:00:00.000Z',
          modifiedAt: '2026-01-15T12:00:00.000Z',
          filedAt: '2026-01-15T12:01:00.000Z',
          filedTo: 'notes/standup.webm',
          filedAction: 'folder',
          transcription: 'We covered launch risks and pricing.',
          transcriptionStatus: 'complete',
          processingStatus: 'complete'
        })
        .run()

      await expect(notes.getFileById('voice-file-1')).resolves.toMatchObject({
        transcription: 'We covered launch risks and pricing.',
        transcriptionStatus: 'complete'
      })
    })

    it('opens and reveals cached files, and rejects missing IDs', async () => {
      const { shell } = await import('electron')
      const created = await notes.createNote({
        title: 'External Open',
        content: 'Open me.'
      })
      const absolutePath = path.join(tempVault.path, created.path)

      await notes.openExternal(created.id)
      expect(shell.openPath).toHaveBeenCalledWith(absolutePath)

      notes.revealInFinder(created.id)
      expect(shell.showItemInFolder).toHaveBeenCalledWith(absolutePath)

      await expect(notes.openExternal('missing-note')).rejects.toThrow('Note not found')
      expect(() => notes.revealInFinder('missing-note')).toThrow('Note not found')
    })

    it('reveals a folder itself, not its parent (#2205)', async () => {
      const { shell } = await import('electron')
      await notes.createFolder('Projects/Alpha')

      notes.revealFolderInFinder('Projects/Alpha')

      expect(shell.showItemInFolder).toHaveBeenCalledWith(
        path.join(tempVault.path, 'Projects/Alpha')
      )
    })
  })

  describe('importFiles', () => {
    it('imports files with unique names and reports per-file failures', async () => {
      const targetDir = path.join(tempVault.notesDir, 'imports')
      fs.mkdirSync(targetDir, { recursive: true })
      fs.writeFileSync(path.join(targetDir, 'capture.png'), Buffer.from([0x00]))

      const sourcePath = path.join(tempVault.path, 'capture.png')
      const missingPath = path.join(tempVault.path, 'missing.png')
      fs.writeFileSync(sourcePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

      const result = await notes.importFiles({
        sourcePaths: [sourcePath, missingPath],
        targetFolder: 'notes/imports'
      })

      expect(result.success).toBe(false)
      expect(result.imported).toBe(1)
      expect(result.failed).toBe(1)
      expect(path.basename(result.importedFiles[0].destPath)).toBe('capture (1).png')
      expect(result.importedFiles[0]).toMatchObject({
        filename: 'capture.png',
        fileType: 'image'
      })
      expect(result.errors[0]).toContain('missing.png')
    })

    it('lands a file in the vault-relative folder it was given, inventing no segment', async () => {
      // #given — a real top-level folder, the shape `getFolders()` hands the sidebar
      const projectsDir = path.join(tempVault.path, 'projects')
      fs.mkdirSync(projectsDir, { recursive: true })

      const sourcePath = path.join(tempVault.path, 'sample.pdf')
      fs.writeFileSync(sourcePath, Buffer.from([0x25, 0x50, 0x44, 0x46]))

      // #when
      const result = await notes.importFiles({
        sourcePaths: [sourcePath],
        targetFolder: 'projects'
      })

      // #then — no `notes/` prefix invented on top of a path that is already whole
      expect(result.imported).toBe(1)
      expect(result.importedFiles[0].destPath).toBe(path.join(projectsDir, 'sample.pdf'))
      expect(fs.existsSync(path.join(tempVault.path, 'notes', 'projects'))).toBe(false)
    })

    it('does not nest one level deeper when the target folder came from a prior import', async () => {
      // #given — the folder a dropped file already lives in, vault-relative
      const nestedDir = path.join(tempVault.path, 'notes', 'projects')
      fs.mkdirSync(nestedDir, { recursive: true })

      const sourcePath = path.join(tempVault.path, 'second.pdf')
      fs.writeFileSync(sourcePath, Buffer.from([0x25, 0x50, 0x44, 0x46]))

      // #when — the sidebar hands back that same vault-relative folder
      const result = await notes.importFiles({
        sourcePaths: [sourcePath],
        targetFolder: 'notes/projects'
      })

      // #then — it stays put instead of growing another `notes/`
      expect(result.importedFiles[0].destPath).toBe(path.join(nestedDir, 'second.pdf'))
      expect(fs.existsSync(path.join(tempVault.path, 'notes', 'notes'))).toBe(false)
    })

    it('falls back to the default note folder when no target folder is given', async () => {
      const sourcePath = path.join(tempVault.path, 'loose.pdf')
      fs.writeFileSync(sourcePath, Buffer.from([0x25, 0x50, 0x44, 0x46]))

      const result = await notes.importFiles({ sourcePaths: [sourcePath] })

      // Fixture config sets `defaultNoteFolder: 'notes'`; an empty vault-relative
      // target means "wherever a folderless new note would go", not "vault/notes".
      expect(result.importedFiles[0].destPath).toBe(path.join(tempVault.path, 'notes', 'loose.pdf'))
    })

    it('keeps the checkbox lines of imported markdown plain when asked (#2759)', async () => {
      const listPath = path.join(tempVault.path, 'list.md')
      const proseBytes = Buffer.from('# Prose\r\n\r\nNo boxes here.\r\n', 'utf8')
      const prosePath = path.join(tempVault.path, 'prose.md')
      const latin1Bytes = Buffer.from('- [ ] Caf\xe9\n', 'latin1')
      const latin1Path = path.join(tempVault.path, 'latin1.md')
      fs.writeFileSync(listPath, '---\ntags: [shop]\n---\n- [ ] Buy milk\r\n- [x] Call Ana\r\n')
      fs.writeFileSync(prosePath, proseBytes)
      fs.writeFileSync(latin1Path, latin1Bytes)

      const result = await notes.importFiles({
        sourcePaths: [listPath, prosePath, latin1Path],
        targetFolder: 'notes',
        options: { plainChecklists: true }
      })

      const [list, prose, latin1] = result.importedFiles.map((file) =>
        fs.readFileSync(file.destPath)
      )
      expect(list.toString('utf8')).toBe(
        '---\ntags: [shop]\n---\n- [ ] Buy milk {check}\r\n- [x] Call Ana {check}\r\n'
      )
      expect(prose.equals(proseBytes)).toBe(true)
      expect(latin1.equals(latin1Bytes)).toBe(true)
    })

    it('copies imported markdown byte for byte without the option', async () => {
      const listPath = path.join(tempVault.path, 'list.md')
      fs.writeFileSync(listPath, '- [ ] Buy milk\n')

      const result = await notes.importFiles({ sourcePaths: [listPath], targetFolder: 'notes' })

      expect(fs.readFileSync(result.importedFiles[0].destPath, 'utf8')).toBe('- [ ] Buy milk\n')
    })

    it('resolves an imported file to its indexed id from the absolute destPath (#1998)', async () => {
      // #given — a PDF imported and then indexed the way the watcher keys it: vault-relative
      const sourcePath = path.join(tempVault.path, 'brief.pdf')
      fs.writeFileSync(sourcePath, Buffer.from([0x25, 0x50, 0x44, 0x46]))
      const result = await notes.importFiles({ sourcePaths: [sourcePath] })
      const { destPath } = result.importedFiles[0]
      expect(path.isAbsolute(destPath)).toBe(true)

      expect(notes.getIndexedIdByImportedPath(destPath)).toBeNull()

      const { insertNoteCache } = await import('@main/database/queries/notes')
      insertNoteCache(testDb.db, {
        id: 'imported-pdf-1',
        path: 'notes/brief.pdf',
        title: 'brief',
        fileType: 'pdf',
        createdAt: '2026-01-15T12:00:00.000Z',
        modifiedAt: '2026-01-15T12:00:00.000Z'
      })

      // #then — the absolute path the import returned finds the vault-relative row
      expect(notes.getIndexedIdByImportedPath(destPath)).toBe('imported-pdf-1')
    })

    it('refuses an import into a locked folder and copies nothing (#2606)', async () => {
      const lockedDir = path.join(tempVault.path, 'locked', 'inner')
      fs.mkdirSync(lockedDir, { recursive: true })
      const sourcePath = path.join(tempVault.path, 'drop.md')
      fs.writeFileSync(sourcePath, '# dropped\n')
      installVaultLockSource({
        dataDb: () => dataDb.db,
        notePathOf: () => null,
        noteIdAtPath: () => null
      })
      writeLockRow(dataDb.db, 'folder', 'locked', true)
      invalidateVaultLocks()

      try {
        await expect(
          notes.importFiles({ sourcePaths: [sourcePath], targetFolder: 'locked/inner' })
        ).rejects.toThrow(VAULT_LOCKED_FOLDER_MESSAGE)
        expect(fs.readdirSync(lockedDir)).toEqual([])
      } finally {
        installVaultLockSource({
          dataDb: () => null,
          notePathOf: () => null,
          noteIdAtPath: () => null
        })
      }
    })

    it('rejects imports when no vault is open', async () => {
      vi.spyOn(vaultIndex, 'getStatus').mockReturnValueOnce({
        isOpen: false,
        path: null,
        isIndexing: false,
        indexProgress: 0,
        error: null
      } satisfies VaultStatus)

      await expect(notes.importFiles({ sourcePaths: [] })).rejects.toThrow('No vault is open')
    })
  })

  // ==========================================================================
  // T372: Snapshot operations
  // ==========================================================================

  describe('snapshot operations', () => {
    describe('createSnapshot', () => {
      it('T372: creates snapshot with deduplication', async () => {
        const created = await notes.createNote({
          title: 'Snapshot Test',
          content: 'Original content.'
        })

        const filePath = path.join(tempVault.path, created.path)
        const fileContent = fs.readFileSync(filePath, 'utf-8')

        // Create first snapshot
        const snapshot1 = notes.createSnapshot(created.id, fileContent, created.title, 'manual')
        expect(snapshot1).not.toBeNull()

        // Try to create duplicate - should be skipped
        const snapshot2 = notes.createSnapshot(created.id, fileContent, created.title, 'manual')
        expect(snapshot2).toBeNull()
      })
    })

    describe('getVersionHistory', () => {
      it('T372: returns snapshots sorted by date', async () => {
        const created = await notes.createNote({
          title: 'History Test',
          content: 'Version 1.'
        })

        const filePath = path.join(tempVault.path, created.path)

        // Create snapshots at different times
        const content1 = fs.readFileSync(filePath, 'utf-8')
        notes.createSnapshot(created.id, content1, created.title, 'manual')

        vi.advanceTimersByTime(60000)

        await notes.updateNote({ id: created.id, content: 'Version 2.' })
        const content2 = fs.readFileSync(filePath, 'utf-8')
        notes.createSnapshot(created.id, content2, created.title, 'manual', true)

        const history = notes.getVersionHistory(created.id)

        expect(history.length).toBeGreaterThanOrEqual(1)
        // Most recent should be first
        expect(new Date(history[0].createdAt).getTime()).toBeGreaterThanOrEqual(
          new Date(history[history.length - 1].createdAt).getTime()
        )
      })
    })

    describe('getVersion', () => {
      it('T372: returns full content for snapshot', async () => {
        const created = await notes.createNote({
          title: 'Get Version Test',
          content: 'Original content here.'
        })

        const filePath = path.join(tempVault.path, created.path)
        const fileContent = fs.readFileSync(filePath, 'utf-8')

        const snapshot = notes.createSnapshot(created.id, fileContent, created.title, 'manual')

        const version = notes.getVersion(snapshot!.id)

        expect(version).not.toBeNull()
        expect(version!.fileContent).toBe(fileContent)
        expect(version!.title).toBe('Get Version Test')
      })

      it('T372: returns null for non-existent snapshot', async () => {
        const version = notes.getVersion('nonexistent-snapshot-id')
        expect(version).toBeNull()
      })
    })

    describe('restoreVersion', () => {
      it('T372: restores file content and creates backup', async () => {
        const created = await notes.createNote({
          title: 'Restore Test',
          content: 'Original content.'
        })

        const filePath = path.join(tempVault.path, created.path)
        const originalContent = fs.readFileSync(filePath, 'utf-8')

        // Create snapshot of original
        const snapshot = notes.createSnapshot(created.id, originalContent, created.title, 'manual')

        // Update note
        await notes.updateNote({ id: created.id, content: 'Modified content.' })

        // Restore to original
        const restored = await notes.restoreVersion(snapshot!.id)

        expect(restored.content).toBe('Original content.\n')

        // Should have created backup snapshot before restore
        const history = notes.getVersionHistory(created.id)
        expect(history.length).toBeGreaterThanOrEqual(2)
      })

      /**
       * `syncNoteToCache` refreshes the index row's content hash before the
       * watcher reaches the restored file, so the watcher dedupes and never
       * feeds the CRDT. Without the explicit feed, restoring a version of a
       * note that is open shows nothing and the next write-back puts the
       * unrestored body back on disk.
       */
      it('hands the restored body to the note Y.Doc, not just to the file', async () => {
        crdtMocks.feedExternalEditToCrdt.mockClear()
        const created = await notes.createNote({
          title: 'Restore Crdt Push',
          content: 'Original content.'
        })
        const filePath = path.join(tempVault.path, created.path)
        const snapshot = notes.createSnapshot(
          created.id,
          fs.readFileSync(filePath, 'utf-8'),
          created.title,
          'manual'
        )

        await notes.updateNote({ id: created.id, content: 'Modified content.' })
        await notes.restoreVersion(snapshot!.id)

        expect(crdtMocks.feedExternalEditToCrdt).toHaveBeenCalledWith(
          created.id,
          'Original content.\n',
          { alternatives: {}, overflow: [] }
        )
      })
    })
  })
})
