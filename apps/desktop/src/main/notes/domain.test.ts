import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { createTestDataDb, type TestDatabaseResult } from '@tests/utils/test-db'

const dataDb = vi.hoisted(() => ({ db: null as unknown }))
const enqueueLocalSyncDelete = vi.hoisted(() => vi.fn())

vi.mock('../vault/note-snapshots', async () => await import('../vault/notes'))
vi.mock('../vault/notes-versions', async () => await import('../vault/notes'))
vi.mock('../vault/notes-crud', async () => await import('../vault/notes'))
vi.mock('../vault/notes-io', async () => await import('../vault/notes'))
vi.mock('../vault/notes', () => ({
  createNote: vi.fn(),
  updateNote: vi.fn(),
  renameNote: vi.fn(),
  moveNote: vi.fn(),
  deleteNote: vi.fn(),
  checkFolderDelete: vi.fn(),
  deleteFolder: vi.fn(),
  getNoteById: vi.fn()
}))

// No index row: every note here is a plain note, never a journal entry.
vi.mock('../database', () => ({
  getIndexDatabase: vi.fn(() => ({})),
  getDatabase: () => dataDb.db
}))
vi.mock('../sync/local-mutations', () => ({ enqueueLocalSyncDelete }))
vi.mock('@main/database/queries/notes', () => ({
  getNoteCacheById: vi.fn(() => undefined),
  extractDateFromPath: vi.fn(() => null)
}))

vi.mock('./runtime-effects', () => ({
  syncNoteCreate: vi.fn(),
  syncNoteUpdate: vi.fn(),
  syncNoteDelete: vi.fn(),
  setNoteLocalOnlyState: vi.fn(),
  cleanupProjectLinksForDeletedNote: vi.fn(),
  unlinkTasksFromDeletedNote: vi.fn(),
  queueEmbeddedVaultFiles: vi.fn()
}))

vi.mock('../canvas/note-owned', () => ({
  markNoteCanvasesForRemoval: vi.fn(),
  removeNoteCanvases: vi.fn()
}))
vi.mock('../sync/crdt-feed', () => ({ replaceNoteTagsInCrdt: vi.fn() }))
vi.mock('../sync/note-sync-state', () => ({ recordNoteCreatedHere: vi.fn() }))

vi.mock('../vault-locks/registry', () => ({
  assertNoteWritable: vi.fn((noteId: string) => {
    if (noteId === 'locked-note') throw new Error('The owner made this note read-only.')
  })
}))

import {
  createNoteCommand,
  updateNoteCommand,
  renameNoteCommand,
  moveNoteCommand,
  deleteNoteCommand,
  deleteFolderCommand,
  setNoteLocalOnlyCommand
} from './domain'
import { isAppFolderChange } from '../vault/app-folder-changes'
import * as noteVault from '../vault/notes'
import * as runtimeEffects from './runtime-effects'
import * as noteSyncState from '../sync/note-sync-state'
import { markNoteCanvasesForRemoval, removeNoteCanvases } from '../canvas/note-owned'

/** What `updateNote` resolves to for a write that left the header list as it was. */
function outcome(note: Record<string, unknown>): Awaited<ReturnType<typeof noteVault.updateNote>> {
  return { note, headerTagChange: null } as unknown as Awaited<
    ReturnType<typeof noteVault.updateNote>
  >
}

describe('notes domain adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('dispatches sync and CRDT side effects after creating a note', async () => {
    // `tags` is what the index holds — the frontmatter tag PLUS the body's
    // `#inline`. Only the declared one may reach the CRDT tag array, which
    // write-back serializes back into the file's `tags:` block (#1454).
    const note = {
      id: 'note-1',
      title: 'Test Note',
      tags: ['focus', 'inline'],
      frontmatter: { tags: ['focus'] }
    }
    vi.mocked(noteVault.createNote).mockResolvedValue(
      note as Awaited<ReturnType<typeof noteVault.createNote>>
    )

    const result = await createNoteCommand({
      title: 'Test Note',
      content: 'Hello world #inline'
    })

    expect(result).toBe(note)
    expect(noteVault.createNote).toHaveBeenCalledWith({
      title: 'Test Note',
      content: 'Hello world #inline'
    })
    expect(runtimeEffects.syncNoteCreate).toHaveBeenCalledWith('note-1', 'Test Note', ['focus'])
    expect(noteSyncState.recordNoteCreatedHere).toHaveBeenCalledWith('note-1')
  })

  it('routes local-only changes through the notes domain adapter', async () => {
    const note = {
      id: 'note-1',
      title: 'Test Note'
    }
    vi.mocked(noteVault.getNoteById).mockResolvedValue(
      note as Awaited<ReturnType<typeof noteVault.getNoteById>>
    )

    const result = await setNoteLocalOnlyCommand({
      id: 'note-1',
      localOnly: true
    })

    expect(result).toBe(note)
    // localOnly is sidecar-only state — never written to file frontmatter
    expect(noteVault.updateNote).not.toHaveBeenCalled()
    expect(runtimeEffects.setNoteLocalOnlyState).toHaveBeenCalledWith('note-1', true)
    expect(noteVault.getNoteById).toHaveBeenCalledWith('note-1')
  })

  it.each([true, false])(
    'refuses a local-only change to a locked note (localOnly %s, #2606)',
    async (localOnly) => {
      await expect(setNoteLocalOnlyCommand({ id: 'locked-note', localOnly })).rejects.toThrow(
        'The owner made this note read-only.'
      )
      expect(runtimeEffects.setNoteLocalOnlyState).not.toHaveBeenCalled()
    }
  )

  it('keeps note mutation sync orchestration out of IPC handlers', async () => {
    const note = {
      id: 'note-1',
      title: 'Renamed Note'
    }
    vi.mocked(noteVault.renameNote).mockResolvedValue(
      note as Awaited<ReturnType<typeof noteVault.renameNote>>
    )

    const result = await renameNoteCommand('note-1', 'Renamed Note')

    expect(result).toBe(note)
    expect(noteVault.renameNote).toHaveBeenCalledWith('note-1', 'Renamed Note')
    expect(runtimeEffects.syncNoteUpdate).toHaveBeenCalledWith('note-1', 'Renamed Note')
  })

  it('preserves update behavior while dispatching sync through the adapter', async () => {
    const note = {
      id: 'note-1',
      title: 'Updated Note'
    }
    vi.mocked(noteVault.updateNote).mockResolvedValue(outcome(note))

    const result = await updateNoteCommand({
      id: 'note-1',
      title: 'Updated Note',
      content: 'Updated content'
    })

    expect(result).toBe(note)
    expect(runtimeEffects.syncNoteUpdate).toHaveBeenCalledWith('note-1', 'Updated Note')
  })

  it('dispatches sync after moving a note', async () => {
    const movedNote = {
      id: 'note-1',
      path: 'notes/archive/Test Note.md'
    }
    vi.mocked(noteVault.moveNote).mockResolvedValue(
      movedNote as Awaited<ReturnType<typeof noteVault.moveNote>>
    )

    const moved = await moveNoteCommand('note-1', 'archive')

    expect(moved).toBe(movedNote)
    expect(noteVault.moveNote).toHaveBeenCalledWith('note-1', 'archive')
    expect(runtimeEffects.syncNoteUpdate).toHaveBeenCalledWith('note-1')
  })

  // `deleteNote` queues the sync delete before it drops the cache, and runs
  // its own step (a case twin's file, #5495) in the tombstone's.
  it("hands deleteNote the note's sync delete, with deleteNote's step", async () => {
    const inStep = vi.fn()
    vi.mocked(noteVault.deleteNote).mockImplementation(async (_id, syncDelete) => {
      await syncDelete(inStep)
    })

    await deleteNoteCommand('note-1')

    expect(noteVault.deleteNote).toHaveBeenCalledWith('note-1', expect.any(Function))
    expect(runtimeEffects.syncNoteDelete).toHaveBeenCalledWith('note-1', inStep)
  })

  it('cleans up project links + home notes after deleting a note', async () => {
    vi.mocked(noteVault.deleteNote).mockResolvedValue(undefined)

    await deleteNoteCommand('note-1')

    expect(runtimeEffects.cleanupProjectLinksForDeletedNote).toHaveBeenCalledWith('note-1')
  })

  it("drops the deleted note from its tasks' links, keeping the tasks", async () => {
    vi.mocked(noteVault.deleteNote).mockResolvedValue(undefined)

    await deleteNoteCommand('note-1')

    expect(runtimeEffects.unlinkTasksFromDeletedNote).toHaveBeenCalledWith('note-1')
  })

  it("deletes the note's whiteboards with it (#6668)", async () => {
    vi.mocked(noteVault.deleteNote).mockResolvedValue(undefined)

    await deleteNoteCommand('note-1')

    expect(removeNoteCanvases).toHaveBeenCalledWith('note-1')
    // Recorded before the note goes, so vault open resumes a cascade a crash cut short (#6703).
    expect(vi.mocked(markNoteCanvasesForRemoval).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(noteVault.deleteNote).mock.invocationCallOrder[0]
    )
  })

  it('does not clean up project links when the note delete fails', async () => {
    vi.mocked(noteVault.deleteNote).mockRejectedValue(new Error('locked'))

    await expect(deleteNoteCommand('note-1')).rejects.toThrow('locked')
    expect(removeNoteCanvases).not.toHaveBeenCalled()
    expect(runtimeEffects.cleanupProjectLinksForDeletedNote).not.toHaveBeenCalled()
    expect(runtimeEffects.unlinkTasksFromDeletedNote).not.toHaveBeenCalled()
  })

  it('does not call syncNoteUpdate when only content changes', async () => {
    const note = { id: 'note-1', title: 'Title' }
    vi.mocked(noteVault.updateNote).mockResolvedValue(outcome(note))

    await updateNoteCommand({ id: 'note-1', content: 'new content' })

    expect(runtimeEffects.syncNoteUpdate).not.toHaveBeenCalled()
  })

  // A body that embeds a vault file is the moment that file needs to reach the
  // server; waiting for the next backfill pass left it on this device (#2651).
  it('offers the files a written body embeds for upload, on create and on a body edit', async () => {
    vi.mocked(noteVault.createNote).mockResolvedValue({
      id: 'note-1',
      title: 'Title',
      content: '![shot](images/shot.png)',
      frontmatter: {}
    } as unknown as Awaited<ReturnType<typeof noteVault.createNote>>)
    vi.mocked(noteVault.updateNote).mockResolvedValue(outcome({ id: 'note-1', title: 'Title' }))

    await createNoteCommand({ title: 'Title', content: '![shot](images/shot.png)' })
    await updateNoteCommand({ id: 'note-1', headerTags: { add: ['focus'] } })
    await updateNoteCommand({ id: 'note-1', content: 'now ![other](images/other.png)' })

    expect(vi.mocked(runtimeEffects.queueEmbeddedVaultFiles).mock.calls).toEqual([
      ['note-1', '![shot](images/shot.png)'],
      ['note-1', 'now ![other](images/other.png)']
    ])
  })

  it('propagates vault error from createNoteCommand without calling syncNoteCreate', async () => {
    vi.mocked(noteVault.createNote).mockRejectedValue(new Error('disk full'))

    await expect(createNoteCommand({ title: 'T', content: '' })).rejects.toThrow('disk full')
    expect(runtimeEffects.syncNoteCreate).not.toHaveBeenCalled()
  })

  // The delete-before-remove order lives in `deleteNote`, which queues the
  // sync delete itself: a delete it refuses must not reach peers.
  it('queues no sync delete of its own when deleteNote refuses the delete', async () => {
    vi.mocked(noteVault.deleteNote).mockRejectedValue(new Error('locked'))

    await expect(deleteNoteCommand('note-1')).rejects.toThrow('locked')
    expect(runtimeEffects.syncNoteDelete).not.toHaveBeenCalled()
  })
})

describe('deleteFolderCommand', () => {
  let testDb: TestDatabaseResult

  beforeEach(() => {
    vi.clearAllMocks()
    testDb = createTestDataDb()
    dataDb.db = testDb.db
  })

  afterEach(() => {
    testDb.close()
  })

  // The watcher and folder_config know the folder as rows name it, `Work`, not
  // as the caller wrote it (#5642).
  it('hands the watcher and sync the folder as rows name it, not the path as asked', async () => {
    for (const folder of ['Work', 'Work/2026', 'Workshop']) {
      testDb.db
        .insert(folderConfigs)
        .values({ path: folder, icon: null, createdAt: 'x', modifiedAt: 'x' })
        .run()
    }
    vi.mocked(noteVault.checkFolderDelete).mockReturnValue('Work')
    let leftToTheApp = false
    vi.mocked(noteVault.deleteFolder).mockImplementation(async () => {
      leftToTheApp = isAppFolderChange('Work')
    })

    await deleteFolderCommand('./Work/')

    expect({
      leftToTheApp,
      rows: testDb.db
        .select({ path: folderConfigs.path })
        .from(folderConfigs)
        .all()
        .map((row) => row.path),
      tombstoned: enqueueLocalSyncDelete.mock.calls
        .map((call) => String(call[1]))
        .toSorted((a, b) => a.localeCompare(b))
    }).toEqual({ leftToTheApp: true, rows: ['Workshop'], tombstoned: ['Work', 'Work/2026'] })
  })
})
