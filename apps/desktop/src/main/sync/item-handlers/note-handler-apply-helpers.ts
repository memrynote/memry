import fs from 'fs'
import path from 'path'
import { attachmentEvents } from '@memry/sync-client/attachment-events'
import {
  markDownloadRequested,
  releaseDownloadAttempt,
  shouldAttemptDownload
} from '@memry/sync-client/attachment-download-state'
import type { DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { getNoteAttachmentsDir } from '../../vault/attachments'
import { getStatus as getVaultStatus } from '../../vault/status'
import { reconcileNoteLinks } from '../../projections/projectors/note-project-links-projector'
import { createLogger } from '../../lib/logger'

const log = createLogger('NoteHandler')

export async function removeEmptyParents(dir: string, stopAt: string): Promise<void> {
  let current = dir
  while (current !== stopAt && current.startsWith(stopAt)) {
    try {
      const entries = await fs.promises.readdir(current)
      const meaningful = entries.filter((e) => e !== '.DS_Store' && !e.startsWith('._'))
      if (meaningful.length > 0) break

      for (const junk of entries) {
        await fs.promises.unlink(path.join(current, junk)).catch(() => {})
      }
      await fs.promises.rmdir(current)
      log.debug('Removed empty folder', { dir: current })
      current = path.dirname(current)
    } catch {
      break
    }
  }
}

export function mergeAttachmentReferences(
  local: string[] | null | undefined,
  remote: string[] | null | undefined
): string[] | undefined {
  if (!remote?.length) return undefined
  const merged = [...(local ?? [])]
  for (const id of remote) {
    if (!merged.includes(id)) merged.push(id)
  }
  return merged
}

/**
 * Fetch server-side attachment blobs this note embeds. The note's markdown
 * references files under `attachments/<noteId>/…` which only exist on the
 * device that inserted them — every other device must materialize them from
 * the encrypted blob store into its own vault.
 */
export function requestEmbeddedAttachmentDownloads(
  db: DrizzleDb,
  itemId: string,
  refs: string[] | null | undefined,
  noteModifiedAt?: string | null
): void {
  if (!refs?.length) return
  const vaultPath = getVaultStatus().path
  if (!vaultPath) return
  const attachmentsDir = getNoteAttachmentsDir(vaultPath, itemId)
  // Priority hint for the download queue's hybrid ordering: attachments of
  // recently-edited notes download ahead of colder backlog.
  const recencyMs = noteModifiedAt ? Date.parse(noteModifiedAt) : NaN
  for (const attachmentId of refs) {
    // Skips what is already in flight, what already downloaded this session,
    // and what the server has answered 404 for — that last one persisted, so a
    // sync stop/start or a relaunch no longer replays the dead request.
    const claim = shouldAttemptDownload(db, itemId, attachmentId)
      ? markDownloadRequested(itemId, attachmentId)
      : null
    if (!claim) continue
    const delivered = attachmentEvents.emitDownloadNeeded({
      noteId: itemId,
      attachmentId,
      diskPath: attachmentsDir,
      intoDir: true,
      ...(Number.isFinite(recencyMs) ? { recencyHint: recencyMs } : {}),
      claim
    })
    // `unregisterAttachmentHandlers()` removes every 'download-needed' listener
    // on sync-runtime restart, sign-out/in and token churn, so a dropped emit
    // has no downloader to report an outcome. Release the claim immediately or
    // the attachment is never asked for again for the life of the process.
    if (!delivered) releaseDownloadAttempt(claim)
  }
}

/**
 * Frontmatter is the source of truth for a markdown note's project membership,
 * so a synced note derives its `project_links` rows here. Everything else about
 * the note applied; a failed reconcile must not turn the pull into a retry.
 */
export function deriveRemoteProjectLinks(
  itemId: string,
  properties: Record<string, unknown>
): void {
  try {
    reconcileNoteLinks(itemId, properties, 'remote')
  } catch (err) {
    log.error('Failed to reconcile project links for a synced note', { itemId, error: err })
  }
}

/**
 * A body edit moves `modifiedAt` without a clock bump, so a record at an equal
 * or later clock can carry an older edit time than this row. Taking it moved
 * modified times back to creation times (AF-002). Compared as instants, because
 * peers write ISO strings in different shapes; the later side keeps its string.
 */
export function laterModifiedAt(local: string, remote: string): string {
  const localMs = Date.parse(local)
  const remoteMs = Date.parse(remote)
  if (!Number.isFinite(localMs)) return remote
  return Number.isFinite(remoteMs) && remoteMs > localMs ? remote : local
}
