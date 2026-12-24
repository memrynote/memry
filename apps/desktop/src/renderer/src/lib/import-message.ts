import { getI18n } from 'react-i18next'
import type { ImportPreviewMessage } from '@memry/contracts/import-channels'
const IMPORT_KEYS: Record<string, string | undefined> = {
  readFileFailed: 'import.messages.readFileFailed',

  'appleNotes.lockedNote': 'import.messages.appleNotes.lockedNote',
  'appleNotes.lockedWrongPassword': 'import.messages.appleNotes.lockedWrongPassword',
  'appleNotes.lockedUnreadable': 'import.messages.appleNotes.lockedUnreadable',
  'appleNotes.lockedAttachment': 'import.messages.appleNotes.lockedAttachment',

  'csv.noHeaders': 'import.messages.csv.noHeaders',
  'csv.emptyTitle': 'import.messages.csv.emptyTitle',
  'csv.columns': 'import.messages.csv.columns',
  'csv.titleColumn': 'import.messages.csv.titleColumn',

  'raindrop.csvEmpty': 'import.messages.raindrop.csvEmpty',
  'raindrop.headerNotFound': 'import.messages.raindrop.headerNotFound',
  'raindrop.rowNoUrl': 'import.messages.raindrop.rowNoUrl',

  'ticktick.headerNotFound': 'import.messages.ticktick.headerNotFound',
  'ticktick.foldersDropped': 'import.messages.ticktick.foldersDropped',
  'ticktick.subtaskParentMissing': 'import.messages.ticktick.subtaskParentMissing',
  'ticktick.unknownPriority': 'import.messages.ticktick.unknownPriority',
  'ticktick.unsupportedRepeat': 'import.messages.ticktick.unsupportedRepeat',
  'ticktick.reminderNoAnchor': 'import.messages.ticktick.reminderNoAnchor',

  'todoist.headerNotFound': 'import.messages.todoist.headerNotFound',
  'todoist.sectionFlattened': 'import.messages.todoist.sectionFlattened',
  'todoist.orphanComment': 'import.messages.todoist.orphanComment',
  'todoist.emptyTitle': 'import.messages.todoist.emptyTitle',
  'todoist.unknownPriority': 'import.messages.todoist.unknownPriority',
  'todoist.unparsedDate': 'import.messages.todoist.unparsedDate',
  'todoist.subtaskNoParent': 'import.messages.todoist.subtaskNoParent',

  'readwise.tokenMissing': 'import.messages.readwise.tokenMissing',
  'readwise.tokenInvalid': 'import.messages.readwise.tokenInvalid',
  'readwise.unreachable': 'import.messages.readwise.unreachable',
  'readwise.categoryOff': 'import.messages.readwise.categoryOff',
  'readwise.unchanged': 'import.messages.readwise.unchanged',
  'readwise.sourceDeleted': 'import.messages.readwise.sourceDeleted',
  'readwise.noteDeleted': 'import.messages.readwise.noteDeleted',
  'readwise.busy': 'import.messages.readwise.busy',

  'status.scanningFiles': 'import.status.scanningFiles',
  'status.scanningExport': 'import.status.scanningExport',
  'status.importingItem': 'import.status.importingItem',

  'status.appleNotes.copyingDatabase': 'import.status.appleNotes.copyingDatabase',
  'status.bear.scanning': 'import.status.bear.scanning',
  'status.csv.importing': 'import.status.csv.importing',
  'status.evernote.scanning': 'import.status.evernote.scanning',
  'status.html.scanning': 'import.status.html.scanning',
  'status.noteplan.scanning': 'import.status.noteplan.scanning',
  'status.onenote.loadingNotebooks': 'import.status.onenote.loadingNotebooks',
  'status.onenote.rateLimited': 'import.status.onenote.rateLimited',
  'status.onenote.downloadingAttachment': 'import.status.onenote.downloadingAttachment',
  'status.raindrop.importing': 'import.status.raindrop.importing',
  'status.roam.reading': 'import.status.roam.reading',
  'status.ticktick.importing': 'import.status.ticktick.importing',
  'status.todoist.importing': 'import.status.todoist.importing',
  'status.readwise.fetching': 'import.status.readwise.fetching'
}

/** Resolve an importer warning/error to display text in the active locale. */
export function formatImportMessage(message: ImportPreviewMessage): string {
  if (typeof message === 'string') return message

  // `code` crosses IPC as a plain string, so a code this build does not know
  // about must resolve to `undefined` rather than throw.
  const key = message.code ? IMPORT_KEYS[message.code] : undefined
  if (!key) return message.message

  const translated = getI18n().getFixedT(null, 'settings')(key, message.params ?? {})
  return typeof translated === 'string' && translated.length > 0 && translated !== key
    ? translated
    : message.message
}

/**
 * One line of the summary's "why items were skipped" list.
 *
 * A coded reason owns its whole sentence and gets `count` as an interpolation
 * value ("3 locked notes were not imported; …"). A reason that is only text —
 * a plain string, or a code this build cannot translate — is wrapped in the
 * generic "{count} items: {reason}" line so the count never goes missing.
 */
export function formatSkippedReason(reason: ImportPreviewMessage, count: number): string {
  const message = typeof reason === 'string' ? { message: reason } : reason
  const translated = message.code
    ? formatImportMessage({ ...message, params: { count, ...message.params } })
    : null
  if (translated !== null && translated !== message.message) return translated

  return getI18n().getFixedT(null, 'settings')('import.dialog.summary.skippedReason', {
    reason: message.message,
    count
  })
}
