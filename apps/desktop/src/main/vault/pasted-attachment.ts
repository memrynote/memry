/**
 * Attachment refs in blocks pasted from another note or another vault (#7195).
 *
 * A copied image, file, PDF, audio or video block carries its `url` prop as the
 * source note wrote it: `../attachments/<sourceNoteId>/k3f9x2-photo.png`,
 * relative to the source note. Pasted unchanged, the ref resolves against the
 * receiving note's folder and vault, and names nothing.
 *
 * - Same vault: the ref is rewritten relative to the receiving note and keeps
 *   pointing at the source note's file. Nothing is copied, the way inserting an
 *   existing attachment works (`attachment-references.ts`).
 * - Another vault: the file is copied into the receiving note's own
 *   attachments folder and queued for sync, the way an upload is.
 *
 * @module vault/pasted-attachment
 */

import path from 'path'
import type {
  AdoptPastedAttachmentInput,
  AdoptPastedAttachmentResult
} from '@memry/contracts/notes-api'
import { getNoteCacheById } from '@main/database/queries/notes'
import { getIndexDatabase } from '../database'
import { isPathInsideDirs, resolveMemryFilePath } from '../lib/external-url'
import { createLogger } from '../lib/logger'
import { noteRelativeRef, openVaultFile } from '../lib/paths'
import { emitNoteAttachmentSaved } from '../notes/runtime-effects'
import { getVaults } from '../store'
import { resolveVaultRef } from './attachment-ref'
import { displayNameForStoredFilename } from './attachment-references'
import { MAX_FILE_SIZE, saveAttachment } from './attachments'
import { getVaultRoot } from './notes-io'

const logger = createLogger('PastedAttachment')

const MEMRY_FILE_URL = /^memry-file:/i

/** The absolute file a copied ref names in its source vault, or null when it names none there. */
function sourceFile(input: AdoptPastedAttachmentInput): string | null {
  const { source, ref } = input
  if (MEMRY_FILE_URL.test(ref)) {
    const file = resolveMemryFilePath(ref)
    return file && isPathInsideDirs(file, [path.resolve(source.vaultPath)]) ? file : null
  }
  return resolveVaultRef(source.vaultPath, source.notePath, source.noteId, ref)
}

export async function adoptPastedAttachment(
  input: AdoptPastedAttachmentInput
): Promise<AdoptPastedAttachmentResult> {
  const vaultPath = path.resolve(getVaultRoot())
  const sourceVault = path.resolve(input.source.vaultPath)
  const notePath = getNoteCacheById(getIndexDatabase(), input.noteId)?.path
  if (!notePath) {
    logger.warn('Pasted attachment kept as copied: receiving note is not indexed', {
      noteId: input.noteId
    })
    return { ok: false, reason: 'failed' }
  }

  if (sourceVault === vaultPath) {
    // An absolute `memry-file://` URL into this vault already loads here.
    if (MEMRY_FILE_URL.test(input.ref)) return { ok: true, ref: input.ref }
    const file = sourceFile(input)
    if (!file) return { ok: false, reason: 'source-missing' }
    // Not checked on disk: the file can still be on its way down from sync,
    // and a ref that resolves once it lands beats dropping the block.
    const target = path.relative(vaultPath, file).split(path.sep).join('/')
    return { ok: true, ref: noteRelativeRef(notePath, target) }
  }

  // Only a vault the user opened in Memry, so a crafted source cannot make
  // main read any file on disk into this vault.
  if (!getVaults().some((vault) => path.resolve(vault.path) === sourceVault)) {
    logger.warn('Pasted attachment from an unknown vault', { noteId: input.noteId })
    return { ok: false, reason: 'source-missing' }
  }
  const file = sourceFile(input)
  if (!file) return { ok: false, reason: 'source-missing' }

  let data: Buffer
  try {
    const handle = await openVaultFile(sourceVault, path.relative(sourceVault, file))
    if (!handle) return { ok: false, reason: 'source-missing' }
    try {
      if ((await handle.stat()).size > MAX_FILE_SIZE) return { ok: false, reason: 'failed' }
      data = await handle.readFile()
    } finally {
      await handle.close()
    }
  } catch (error) {
    logger.error('Reading a pasted attachment from its source vault failed', { error })
    return { ok: false, reason: 'failed' }
  }

  const saved = await saveAttachment(
    input.noteId,
    data,
    displayNameForStoredFilename(path.basename(file)),
    { notePath }
  )
  if (!saved.success || !saved.path || !saved.diskPath) {
    logger.error('Copying a pasted attachment into the vault failed', {
      noteId: input.noteId,
      error: saved.error
    })
    return { ok: false, reason: 'failed' }
  }
  try {
    emitNoteAttachmentSaved(input.noteId, saved.diskPath)
  } catch (error) {
    // The file is in the note and loads here; only the upload to other devices failed.
    logger.warn('Pasted attachment sync emit failed after local save', {
      noteId: input.noteId,
      error
    })
  }
  return { ok: true, ref: saved.path }
}
