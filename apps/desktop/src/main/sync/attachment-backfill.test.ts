import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import sodium from 'libsodium-wrappers-sumo'
import { upsertNoteMetadata } from '@memry/storage-data'
import { runMigrations } from '../database/migrate'
import { attachmentEvents } from '@memry/sync-client/attachment-events'
import { backfillUnsyncedAttachmentsWith, queueEmbeddedVaultFilesWith } from './attachment-backfill'
import {
  clearUpload,
  drainOutboxWith,
  enqueueUpload,
  listPendingUploads,
  markUploadFailed
} from './attachment-outbox'
import { noteRevived, settleRevivedNotes } from './note-attachment-revival'
import { AttachmentSyncService } from './attachments'
import { generateFileKey } from '../crypto/keys'
import { recordAttachmentFile, recordedFileOf, referencedVaultFiles } from './attachment-files'
import type { DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { eq } from 'drizzle-orm'
import { syncState } from '@memry/db-schema/schema/sync-state'
import { SYNC_STATE_KEYS } from './engine/sync-context'

describe('attachment backfill', () => {
  let tempDir: string
  let vaultPath: string
  let dbPath: string
  let sqlite: Database.Database
  let db: DrizzleDb

  const addNote = (
    id: string,
    overrides: { localOnly?: boolean; attachmentReferences?: string[] } = {}
  ): void => {
    upsertNoteMetadata(db, {
      id,
      path: `notes/${id}.md`,
      title: id,
      createdAt: '2026-08-21T00:00:00.000Z',
      modifiedAt: '2026-08-21T00:00:00.000Z',
      localOnly: overrides.localOnly ?? false,
      attachmentReferences: overrides.attachmentReferences ?? null
    })
  }

  const addFile = (noteId: string, filename: string): string => {
    const dir = path.join(vaultPath, 'attachments', noteId)
    fs.mkdirSync(dir, { recursive: true })
    const filePath = path.join(dir, filename)
    fs.writeFileSync(filePath, 'bytes')
    return filePath
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-backfill-'))
    vaultPath = path.join(tempDir, 'vault')
    fs.mkdirSync(path.join(vaultPath, 'attachments'), { recursive: true })
    dbPath = path.join(tempDir, 'data.db')
    runMigrations(dbPath)
    sqlite = new Database(dbPath)
    db = drizzle(sqlite) as unknown as DrizzleDb
  })

  afterEach(() => {
    sqlite.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('queues attachments of a note the server has never been told about', () => {
    // The exact shape of the outage: the note synced, its files did not.
    addNote('note-a')
    const image = addFile('note-a', 'nl5coy-images.jpeg')
    const pdf = addFile('note-a', 'zs0ae5-sample-local-pdf.pdf')

    const result = backfillUnsyncedAttachmentsWith({ db, vaultPath })

    expect(result).toEqual({ scanned: 1, queued: 2 })
    expect(
      listPendingUploads(db)
        .map((row) => row.diskPath)
        .toSorted()
    ).toEqual([image, pdf].toSorted())
  })

  it('leaves a note that already has references alone', () => {
    // Its attachment id is random, not derived from the bytes, so re-uploading
    // to be sure would duplicate in R2 whatever is already up there.
    addNote('note-b', { attachmentReferences: ['already-uploaded'] })
    addFile('note-b', 'seen.png')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath })).toEqual({ scanned: 0, queued: 0 })
    expect(listPendingUploads(db)).toHaveLength(0)
  })

  it('never queues a local-only note', () => {
    addNote('note-c', { localOnly: true })
    addFile('note-c', 'private.png')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath })).toEqual({ scanned: 0, queued: 0 })
    expect(listPendingUploads(db)).toHaveLength(0)
  })

  it('ignores folders that are not notes and dotfiles that are not attachments', () => {
    // `attachments/inbox`, `attachments/images` and .DS_Store all live here.
    fs.mkdirSync(path.join(vaultPath, 'attachments', 'inbox'), { recursive: true })
    fs.writeFileSync(path.join(vaultPath, 'attachments', 'inbox', 'stray.png'), 'bytes')
    fs.writeFileSync(path.join(vaultPath, 'attachments', '.DS_Store'), 'junk')
    addNote('note-d')
    const real = addFile('note-d', 'keep.png')
    fs.writeFileSync(path.join(vaultPath, 'attachments', 'note-d', '.DS_Store'), 'junk')

    const result = backfillUnsyncedAttachmentsWith({ db, vaultPath })

    expect(result).toEqual({ scanned: 1, queued: 1 })
    expect(listPendingUploads(db).map((row) => row.diskPath)).toEqual([real])
  })

  it('is safe to run again before the outbox has drained', () => {
    addNote('note-e')
    addFile('note-e', 'once.png')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath })).toEqual({ scanned: 1, queued: 1 })
    // The file already has a row: nothing new is queued, so nothing is logged.
    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath })).toEqual({ scanned: 0, queued: 0 })

    expect(listPendingUploads(db)).toHaveLength(1)
  })

  const writeNote = (id: string, body: string): void => {
    fs.mkdirSync(path.join(vaultPath, 'notes'), { recursive: true })
    fs.writeFileSync(path.join(vaultPath, 'notes', `${id}.md`), body)
  }

  const writeVaultFile = (relative: string): string => {
    const file = path.join(vaultPath, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'bytes')
    return file
  }

  it('queues a file the body embeds from outside the note folder', () => {
    // An imported note: its picture sits beside it, not in attachments/<id>/,
    // so the folder scan never saw it and no other device could fetch it.
    addNote('note-f')
    const picture = writeVaultFile('notes/images/photo.png')
    const pdf = writeVaultFile('docs/spec.pdf')
    writeNote(
      'note-f',
      [
        '![A photo](images/photo.png)',
        '<!-- file:{"url":"../docs/spec.pdf","name":"spec.pdf"} -->',
        '![remote](https://example.com/x.png)',
        '![missing](images/gone.png)'
      ].join('\n\n')
    )

    const result = backfillUnsyncedAttachmentsWith({ db, vaultPath })

    expect(result.queued).toBe(2)
    expect(
      listPendingUploads(db)
        .map((row) => row.diskPath)
        .toSorted()
    ).toEqual([picture, pdf].toSorted())
  })

  it('queues no embed of a note file linked outside the vault (#2936)', () => {
    addNote('note-o')
    writeVaultFile('docs/spec.pdf')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-backfill-outside-'))
    const secret = path.join(outside, 'private.md')
    fs.writeFileSync(secret, '<!-- file:{"url":"../docs/spec.pdf","name":"spec.pdf"} -->')
    fs.mkdirSync(path.join(vaultPath, 'notes'), { recursive: true })
    fs.symlinkSync(secret, path.join(vaultPath, 'notes', 'note-o.md'))

    try {
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
      expect(listPendingUploads(db)).toEqual([])
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('queues an embed added to a note that a previous pass found without one', () => {
    addNote('note-h')
    writeNote('note-h', 'plain text, nothing embedded')
    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)

    const picture = writeVaultFile('notes/images/added-later.png')
    writeNote('note-h', 'plain text, now with ![a picture](images/added-later.png)')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
    expect(listPendingUploads(db).map((row) => row.diskPath)).toEqual([picture])
  })

  it('queues an embedded file that reaches the disk after the note that embeds it', () => {
    addNote('note-i')
    writeNote('note-i', '![copied in later](images/late.png)')
    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)

    const picture = writeVaultFile('notes/images/late.png')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
    expect(listPendingUploads(db).map((row) => row.diskPath)).toEqual([picture])
  })

  // A note that already holds an attachment reference used to be skipped
  // whole, so a file added to it without a save event never left the device.
  // The record of which files went up or came down is what tells them apart.
  describe('notes that already hold attachment references (#2651)', () => {
    const queuedPaths = (): string[] =>
      listPendingUploads(db)
        .map((row) => row.diskPath)
        .toSorted()

    it('finds the file this device recorded for an attachment, wherever it lives', () => {
      addNote('note-src', { attachmentReferences: ['att-src'] })
      const outside = path.join(vaultPath, 'sources', 'x.txt')
      fs.mkdirSync(path.dirname(outside), { recursive: true })
      fs.writeFileSync(outside, 'bytes')
      recordAttachmentFile(db, vaultPath, 'note-src', outside, 'att-src')

      expect(recordedFileOf(db, vaultPath, 'note-src', 'att-src')).toBe(outside)
      expect(recordedFileOf(db, vaultPath, 'note-src', 'att-other')).toBeNull()
      fs.rmSync(outside)
      expect(recordedFileOf(db, vaultPath, 'note-src', 'att-src')).toBeNull()
    })

    it('queues only the file the record does not know', () => {
      addNote('note-k', { attachmentReferences: ['att-1'] })
      const uploaded = addFile('note-k', 'aaaaaa-first.png')
      recordAttachmentFile(db, vaultPath, 'note-k', uploaded, 'att-1')
      const added = addFile('note-k', 'bbbbbb-added.png')

      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
      expect(queuedPaths()).toEqual([added])
    })

    // A sync reset deleted every copy this device uploaded under the old key;
    // the record still says they are up, so only the key-change check offers
    // them again, and only the ones the server lost.
    it('after an account key change, queues the recorded files the server no longer has', async () => {
      addNote('note-gone', { attachmentReferences: ['att-gone'] })
      const gone = addFile('note-gone', 'cccccc-gone.png')
      recordAttachmentFile(db, vaultPath, 'note-gone', gone, 'att-gone')
      addNote('note-live', { attachmentReferences: ['att-live'] })
      const live = addFile('note-live', 'dddddd-live.png')
      recordAttachmentFile(db, vaultPath, 'note-live', live, 'att-live')
      db.insert(syncState)
        .values({
          key: SYNC_STATE_KEYS.ATTACHMENT_RECHECK_PENDING,
          value: '1',
          updatedAt: new Date()
        })
        .run()

      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
      await settleRevivedNotes({
        db,
        vaultPath,
        chunkHashesOf: async (attachmentId) => (attachmentId === 'att-gone' ? [] : ['chunk-1']),
        probe: async () => ({ status: 'ok', missing: new Set() })
      })

      expect(queuedPaths()).toEqual([gone])
      expect(
        db
          .select()
          .from(syncState)
          .where(eq(syncState.key, SYNC_STATE_KEYS.ATTACHMENT_RECHECK_PENDING))
          .get()
      ).toBeUndefined()
    })

    it('counts the files of a note from before the record and queues what comes after', () => {
      addNote('note-old', { attachmentReferences: ['att-old'] })
      addFile('note-old', 'cccccc-old.png')
      writeVaultFile('notes/images/old-embed.png')
      writeNote('note-old', '![old](images/old-embed.png)')

      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)

      const added = addFile('note-old', 'dddddd-new.png')
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
      expect(queuedPaths()).toEqual([added])
    })

    it('counts a note from before the record even when it had no file on disk yet', () => {
      addNote('note-empty', { attachmentReferences: ['att-remote'] })
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)

      const added = addFile('note-empty', 'eeeeee-later.png')
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
      expect(queuedPaths()).toEqual([added])
    })

    it('counts the other files of an older note when its first new upload is recorded', () => {
      addNote('note-first', { attachmentReferences: ['att-before', 'att-new'] })
      addFile('note-first', 'ffffff-before.png')
      const fresh = addFile('note-first', 'gggggg-fresh.png')

      recordAttachmentFile(db, vaultPath, 'note-first', fresh, 'att-new')

      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
    })

    it('treats a renamed file that keeps its stored prefix as the same file', () => {
      addNote('note-rn', { attachmentReferences: ['att-rn'] })
      const original = addFile('note-rn', 'hhhhhh-draft.png')
      recordAttachmentFile(db, vaultPath, 'note-rn', original, 'att-rn')
      fs.renameSync(original, path.join(path.dirname(original), 'hhhhhh-final.png'))

      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
    })

    it('does not queue a file again once its upload is recorded', () => {
      addNote('note-up')
      const file = addFile('note-up', 'iiiiii-up.png')
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
      clearUpload(db, 'note-up', file)
      recordAttachmentFile(db, vaultPath, 'note-up', file, 'att-up')

      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
    })

    it('queues a file a written body embeds on a note with a recorded upload', () => {
      addNote('note-wb', { attachmentReferences: ['att-wb'] })
      const first = addFile('note-wb', 'jjjjjj-first.png')
      recordAttachmentFile(db, vaultPath, 'note-wb', first, 'att-wb')
      const picture = writeVaultFile('notes/images/wb.png')

      expect(
        queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-wb', '![wb](images/wb.png)')
      ).toBe(1)
      expect(queuedPaths()).toEqual([picture])
    })
  })

  // Another note's folder belongs to that note; its file is already that
  // note's attachment, and queuing it here would upload a second copy.
  it("leaves out a file from another note's attachments folder that a body embeds", () => {
    addNote('note-owner')
    const shared = addFile('note-owner', 'kkkkkk-shared.png')
    addNote('note-embedder', { attachmentReferences: ['att-e'] })
    recordAttachmentFile(
      db,
      vaultPath,
      'note-embedder',
      addFile('note-embedder', 'llllll-own.png'),
      'att-e'
    )
    writeNote('note-embedder', '![shared](../attachments/note-owner/kkkkkk-shared.png)')
    addNote('note-fresh')
    writeNote('note-fresh', '![shared](../attachments/note-owner/kkkkkk-shared.png)')

    backfillUnsyncedAttachmentsWith({ db, vaultPath })
    queueEmbeddedVaultFilesWith(
      { db, vaultPath },
      'note-embedder',
      '![shared](../attachments/note-owner/kkkkkk-shared.png)'
    )

    expect(listPendingUploads(db)).toEqual([
      { noteId: 'note-owner', diskPath: shared, attempts: 0 }
    ])
  })

  it("leaves a failed row's retry window alone when it finds the file again", () => {
    addNote('note-retry')
    const file = addFile('note-retry', 'mmmmmm-retry.png')
    markUploadFailed(db, 'note-retry', file, 'server said no')
    sqlite.prepare('UPDATE attachment_upload_queue SET updated_at = 5').run()

    backfillUnsyncedAttachmentsWith({ db, vaultPath })

    expect(
      sqlite.prepare('SELECT attempts, updated_at FROM attachment_upload_queue').all()
    ).toEqual([{ attempts: 1, updated_at: 5 }])
  })

  describe('when a body is written (#2651)', () => {
    const saved: Array<{ noteId: string; diskPath: string }> = []
    const onSaved = (event: { noteId: string; diskPath: string }): void => {
      saved.push(event)
    }

    beforeEach(() => {
      saved.length = 0
      attachmentEvents.onSaved(onSaved)
    })

    afterEach(() => {
      attachmentEvents.removeAllListeners('saved')
    })

    it('queues and announces each embedded vault file once', () => {
      addNote('note-w')
      const picture = writeVaultFile('notes/images/written.png')
      const body = '![a](images/written.png)\n\n![gone](images/gone.png)'

      expect(queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-w', body)).toBe(1)
      expect(queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-w', body)).toBe(0)

      expect(saved).toEqual([{ noteId: 'note-w', diskPath: picture }])
      expect(listPendingUploads(db).map((row) => row.diskPath)).toEqual([picture])
    })

    it("queues a file in the note's own folder that no save event announced", () => {
      addNote('note-o')
      const artifact = addFile('note-o', 'artifact.html')
      const body = '<!-- file:{"url":"attachments/note-o/artifact.html","name":"artifact.html"} -->'

      expect(queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-o', body)).toBe(1)
      expect(saved).toEqual([{ noteId: 'note-o', diskPath: artifact }])
    })

    it('leaves alone an older note with references, a local-only note and an unknown note', () => {
      addNote('note-r', { attachmentReferences: ['already-uploaded'] })
      addNote('note-l', { localOnly: true })
      writeVaultFile('notes/images/held.png')
      const body = '![a](images/held.png)'

      expect(queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-r', body)).toBe(0)
      expect(queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-l', body)).toBe(0)
      expect(queueEmbeddedVaultFilesWith({ db, vaultPath }, 'note-missing', body)).toBe(0)
      expect(saved).toEqual([])
      expect(listPendingUploads(db)).toEqual([])
    })
  })

  it('does not scan the body of a note that already has references', () => {
    addNote('note-g', { attachmentReferences: ['already-uploaded'] })
    writeVaultFile('notes/images/other.png')
    writeNote('note-g', '![x](images/other.png)')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
  })

  it('reads the root-relative attachments form and refuses a path out of the vault', () => {
    const files = referencedVaultFiles(
      '![a](attachments/n1/a%20b.png)\n\n![b](../../etc/passwd)\n\n![c](/abs.png)',
      vaultPath,
      'notes/n1.md',
      'n1'
    )
    expect(files).toEqual([path.join(path.resolve(vaultPath), 'attachments', 'n1', 'a b.png')])
  })

  describe('a shared attachments folder (#6677)', () => {
    const addNoteAt = (id: string, notePath: string, body: string): void => {
      upsertNoteMetadata(db, {
        id,
        path: notePath,
        title: id,
        createdAt: '2026-08-21T00:00:00.000Z',
        modifiedAt: '2026-08-21T00:00:00.000Z',
        localOnly: false,
        attachmentReferences: null
      })
      fs.mkdirSync(path.dirname(path.join(vaultPath, notePath)), { recursive: true })
      fs.writeFileSync(path.join(vaultPath, notePath), body)
    }

    // The demo vault's shape: one shared folder, linked the same way from the
    // vault root and from a subfolder, by every spelling desktop renders.
    const body = (prefix: string): string =>
      [
        '---',
        `cover: ${prefix}attachments/images/cover.jpg`,
        '---',
        `![photo](${prefix}attachments/images/photo.jpg)`,
        `<figure><img src="${prefix}attachments/images/figure.png" alt="f"><figcaption>c</figcaption></figure>`,
        `<!-- file:{"url":"${prefix}attachments/files/spec.pdf","name":"spec.pdf"} -->`
      ].join('\n')

    const shared = (): string[] =>
      ['images/cover.jpg', 'images/photo.jpg', 'images/figure.png', 'files/spec.pdf']
        .map((file) => writeVaultFile(`attachments/${file}`))
        .toSorted()

    const queuedFor = (noteId: string): string[] =>
      listPendingUploads(db)
        .filter((row) => row.noteId === noteId)
        .map((row) => row.diskPath)
        .toSorted()

    it('queues every shared file a root note and a nested note reference, in one pass', () => {
      const files = shared()
      addNoteAt('root-note', 'Root.md', body(''))
      addNoteAt('nested-note', 'Projects/Deep/Nested.md', body(''))
      addNoteAt('climbing-note', 'Projects/Climbing.md', body('../'))

      backfillUnsyncedAttachmentsWith({ db, vaultPath })

      expect(queuedFor('root-note')).toEqual(files)
      expect(queuedFor('nested-note')).toEqual(files)
      expect(queuedFor('climbing-note')).toEqual(files)
    })

    it('reads the shared files from the note body as desktop resolves them', () => {
      const files = shared()
      const beside = writeVaultFile('Projects/attachments/images/photo.jpg')

      const found = referencedVaultFiles(
        body(''),
        vaultPath,
        'Projects/Nested.md',
        'nested-note'
      ).toSorted()

      expect(found).toEqual(
        [beside, ...files.filter((file) => !file.endsWith('photo.jpg'))].toSorted()
      )
    })
  })

  it('queues a file note indexed at startup under its own id, once', () => {
    const fileNote = (
      id: string,
      relative: string,
      fields: { attachmentId?: string; localOnly?: boolean } = {}
    ): void => {
      upsertNoteMetadata(db, {
        id,
        path: relative,
        title: id,
        fileType: 'image',
        attachmentId: fields.attachmentId ?? null,
        localOnly: fields.localOnly ?? false,
        createdAt: '2026-08-21T00:00:00.000Z',
        modifiedAt: '2026-08-21T00:00:00.000Z'
      })
    }
    // Stored ahead of the file note, so the embed would carry it first.
    addNote('a-trip')
    writeNote('a-trip', '![p](../sources/photo.png)')
    writeVaultFile('sources/photo.png')
    writeVaultFile('sources/sent.png')
    writeVaultFile('sources/private.png')
    fileNote('photo', 'sources/photo.png')
    fileNote('sent', 'sources/sent.png', { attachmentId: 'att-sent' })
    fileNote('private', 'sources/private.png', { localOnly: true })
    fileNote('gone', 'sources/gone.png')

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
    expect(
      listPendingUploads(db).map((row) => [row.noteId, path.relative(vaultPath, row.diskPath)])
    ).toEqual([['photo', path.join('sources', 'photo.png')]])
    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(0)
  })

  it('queues no file note linked outside the vault, and still queues one inside it', () => {
    const fileNote = (id: string, relative: string): void => {
      upsertNoteMetadata(db, {
        id,
        path: relative,
        title: id,
        fileType: 'image',
        createdAt: '2026-08-21T00:00:00.000Z',
        modifiedAt: '2026-08-21T00:00:00.000Z'
      })
    }
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-backfill-outside-'))
    const secret = path.join(outside, 'private.png')
    fs.writeFileSync(secret, 'secret bytes')
    fs.mkdirSync(path.join(vaultPath, 'sources'), { recursive: true })
    fs.symlinkSync(secret, path.join(vaultPath, 'sources', 'linked.png'))
    writeVaultFile('sources/inside.png')
    fileNote('linked', 'sources/linked.png')
    fileNote('inside', 'sources/inside.png')

    try {
      expect(backfillUnsyncedAttachmentsWith({ db, vaultPath }).queued).toBe(1)
      expect(listPendingUploads(db).map((row) => row.noteId)).toEqual(['inside'])
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('returns empty for a vault with no attachments folder at all', () => {
    fs.rmSync(path.join(vaultPath, 'attachments'), { recursive: true, force: true })

    expect(backfillUnsyncedAttachmentsWith({ db, vaultPath })).toEqual({ scanned: 0, queued: 0 })
  })

  // #5606: the drain dropped a file the uploader refused and remembered
  // nothing, so the next re-drive's backfill queued it again, every five
  // minutes, forever. The real uploader runs here, so its own checks decide.
  describe('files the uploader refuses (#5606)', () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    let refusals: string[]

    /** Accepts every upload, as the sync server does for a valid session. */
    const acceptingServer = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      const method = init?.method ?? 'GET'
      const json = (body: unknown): Response =>
        new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
      if (method === 'POST' && target.endsWith('/upload/initiate')) {
        return json({ sessionId: 'session-1', expiresAt: Date.now() + 3600000 })
      }
      if (method === 'GET' && target.endsWith('/upload/session-1')) {
        return json({ sessionId: 'session-1', uploadedChunks: [], chunkCount: 1 })
      }
      if (method === 'PUT') return json({ success: true, uploadedChunks: 1 })
      if (method === 'POST' && target.endsWith('/complete')) return json({ success: true })
      return new Response(null, { status: 404 })
    })

    const uploader = (): AttachmentSyncService =>
      new AttachmentSyncService({
        getAccessToken: async () => 'token',
        getVaultKey: async () => generateFileKey(),
        getSigningKeys: async () => {
          const { privateKey, publicKey } = sodium.crypto_sign_keypair()
          return { secretKey: privateKey, publicKey, deviceId: 'device-1' }
        },
        getDevicePublicKey: async () => null,
        getSyncServerUrl: () => 'http://sync.invalid',
        getVaultPath: () => vaultPath,
        fetchFn: acceptingServer
      })

    /** One upload re-drive: the backfill, then the drain. */
    const redrive = async (): Promise<{ queued: number; uploaded: number; dropped: number }> => {
      const { queued } = backfillUnsyncedAttachmentsWith({ db, vaultPath })
      const service = uploader()
      const { uploaded, dropped } = await drainOutboxWith({
        db,
        vaultPath,
        upload: async (noteId, diskPath) => {
          try {
            const result = await service.uploadAttachment(noteId, diskPath)
            return { attachmentId: result.attachmentId, sha256: result.manifest.checksum }
          } catch (error) {
            refusals.push(error instanceof Error ? error.name : String(error))
            throw error
          }
        }
      })
      return { queued, uploaded, dropped }
    }

    beforeEach(async () => {
      // oxlint-disable-next-line import/no-named-as-default-member -- libsodium is a CJS default-export object and sibling crypto tests mock it as default-only
      await sodium.ready
      refusals = []
      acceptingServer.mockClear()
    })

    it('never offers an empty file, and offers it once it has bytes', async () => {
      addNote('note-paste')
      const pasted = addFile('note-paste', 'abc123-image.png')
      fs.writeFileSync(pasted, '')
      const fileNotePath = writeVaultFile('sources/scan.png')
      fs.writeFileSync(fileNotePath, '')
      upsertNoteMetadata(db, {
        id: 'file-note',
        path: 'sources/scan.png',
        title: 'scan',
        fileType: 'image',
        createdAt: '2026-08-21T00:00:00.000Z',
        modifiedAt: '2026-08-21T00:00:00.000Z'
      })

      for (let pass = 0; pass < 3; pass++) {
        expect(await redrive()).toEqual({ queued: 0, uploaded: 0, dropped: 0 })
      }
      expect(refusals).toEqual([])

      fs.writeFileSync(pasted, PNG)
      fs.writeFileSync(fileNotePath, PNG)
      expect(await redrive()).toEqual({ queued: 2, uploaded: 2, dropped: 0 })
    })

    it('offers a media file holding text once, and again only after a write', async () => {
      addNote('note-text')
      const textInPng = addFile('note-text', 'def456-photo.png')
      fs.writeFileSync(textInPng, '# a note body written over the image')

      expect(await redrive()).toEqual({ queued: 1, uploaded: 0, dropped: 1 })
      expect(await redrive()).toEqual({ queued: 0, uploaded: 0, dropped: 0 })
      // The refusal is kept in the data DB, so a restart does not forget it.
      sqlite.close()
      sqlite = new Database(dbPath)
      db = drizzle(sqlite) as unknown as DrizzleDb
      expect(await redrive()).toEqual({ queued: 0, uploaded: 0, dropped: 0 })
      // One refusal is one upload-failed toast (#5441); it is not repeated.
      expect(refusals).toEqual(['TextInMediaFileError'])

      fs.writeFileSync(textInPng, PNG)
      expect(await redrive()).toEqual({ queued: 1, uploaded: 1, dropped: 0 })
    })

    // A note revived after the server freed its attachment queues the note's
    // files again (#3054). One the uploader refused would only be refused again.
    it('a revived note does not queue a file the uploader refused and nobody wrote since', async () => {
      addNote('note-revived', { attachmentReferences: ['attachment-freed'] })
      const textInPng = addFile('note-revived', 'ghi789-photo.png')
      fs.writeFileSync(textInPng, '# a note body written over the image')
      const image = addFile('note-revived', 'jkl012-chart.png')
      fs.writeFileSync(image, PNG)
      // A save queued it, and the drain's real uploader refused it.
      enqueueUpload(db, 'note-revived', textInPng)
      const service = uploader()
      await drainOutboxWith({
        db,
        vaultPath,
        upload: async (noteId, diskPath) => {
          const result = await service.uploadAttachment(noteId, diskPath)
          return { attachmentId: result.attachmentId, sha256: result.manifest.checksum }
        }
      })
      expect(listPendingUploads(db)).toEqual([])

      noteRevived('note-revived')
      await settleRevivedNotes({
        db,
        vaultPath,
        // The server has no manifest left for the note's attachment: it is gone.
        chunkHashesOf: async () => [],
        probe: async () => ({ status: 'unsupported' })
      })

      expect(listPendingUploads(db).map((row) => row.diskPath)).toEqual([image])
    })
  })
})
