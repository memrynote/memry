// The reads the two-device attachment specs share (`specs/two-device/attachment-*.e2e.ts`).
// Electron repeated them in each spec over `__memryDebug.query` against its `note_metadata`
// table. Here they read `data.db` through `e2e_debug_query`: a note's row is `notes`, and its
// vault path is `note_files.path`.
import { existsSync, readFileSync } from 'node:fs'

import type { SharedSyncBootstrap } from './sync-backend'
import { invokeTest } from './invoke-test'
import type { Page } from './pw-compat/page'
import type { TauriApp } from './tauri-lifecycle'
import { invoke } from './vault-commands'

/** Playwright's `expect.poll` delays, which the Electron specs polled with. */
export const POLL_INTERVALS = [100, 250, 500, 1_000]

/**
 * A 1x1 PNG with a unique trailer, so its checksum is new to the server (the trailer of
 * Electron's spec).
 */
export const uniquePng = (): Buffer =>
  Buffer.concat([
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    ),
    Buffer.from(`memry ${Date.now()}`)
  ])

export const readOrNull = (file: string): string | null =>
  existsSync(file) ? readFileSync(file, 'utf8') : null

/** Electron's `syncOps.triggerSync()`, whose answer its specs ignored. */
export const syncNow = (page: Page): Promise<unknown> => invoke(page, 'sync_trigger')

/** One read statement against the device's `data.db`. The command takes no parameters. */
export const query = <T>(app: TauriApp, sql: string): Promise<T[]> =>
  invokeTest<T[]>(app, 'e2e_debug_query', { sql })

const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`

/** The live notes at a vault path, with the attachment each uploaded as its own file. */
export const notesAtPath = (
  app: TauriApp,
  path: string
): Promise<{ id: string; attachmentId: string | null }[]> =>
  query(
    app,
    `SELECT n.id AS id, n.attachment_id AS attachmentId
       FROM notes n JOIN note_files f ON f.note_id = n.id
      WHERE f.path = ${literal(path)} AND n.deleted_at IS NULL`
  )

/** The vault path of a note, or null before it lands. */
export async function pathOfNote(app: TauriApp, noteId: string): Promise<string | null> {
  const rows = await query<{ path: string }>(
    app,
    `SELECT path FROM note_files WHERE note_id = ${literal(noteId)}`
  )
  return rows[0]?.path ?? null
}

/** The attachment ids the note's body references (`notes.attachment_references`). */
export async function attachmentReferences(app: TauriApp, noteId: string): Promise<string[]> {
  const rows = await query<{ refs: string | null }>(
    app,
    `SELECT attachment_references AS refs FROM notes WHERE id = ${literal(noteId)}`
  )
  return rows[0]?.refs ? (JSON.parse(rows[0].refs) as string[]) : []
}

/** The notes the device's attachment outbox still holds. */
export const uploadQueue = (app: TauriApp): Promise<{ note_id: string }[]> =>
  query(app, 'SELECT note_id FROM attachment_upload_queue')

/** The attachment a device recorded for a file a note links, as `attachment_files` holds it. */
export const recordedFile = (
  app: TauriApp,
  noteId: string,
  path: string
): Promise<{ id: string | null }[]> =>
  query(
    app,
    `SELECT attachment_id AS id FROM attachment_files
      WHERE note_id = ${literal(noteId)} AND path = ${literal(path)}`
  )

/** How many blob chunks the account holds on the test server. */
export async function serverChunks(bootstrap: SharedSyncBootstrap): Promise<number> {
  const db = await bootstrap.server.getD1()
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS c FROM blob_chunks
         WHERE user_id = (SELECT id FROM users WHERE email = ?)`
    )
    .bind(bootstrap.email)
    .first<{ c: number }>()
  return row?.c ?? 0
}
