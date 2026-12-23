/**
 * Notes IPC handlers.
 * Handles all note-related IPC communication from renderer.
 *
 * @module ipc/notes-handlers
 */

import { ipcMain, dialog, BrowserWindow, app, net } from 'electron'
import * as fs from 'fs/promises'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { z } from 'zod'
import {
  NotesChannels,
  NoteCreateSchema,
  NoteUpdateSchema,
  NoteRenameSchema,
  NoteMoveSchema,
  NoteListSchema,
  NoteReorderSchema,
  NoteGetPositionsSchema,
  SetLocalOnlySchema,
  ApplyTemplateSchema,
  UndoTagTemplateSchema,
  NoteAliasEditSchema,
  NoteLinkMentionSchema,
  NoteAppendBlocksSchema,
  NoteAppendBlocksToJournalSchema,
  NoteCarriedTasksSchema,
  NoteSimilarRequestSchema,
  NoteClusterRequestSchema,
  LargeFileReadLinesSchema,
  LargeFileSearchSchema,
  AttachmentActionSchema,
  AttachmentRenameSchema,
  InsertExistingAttachmentSchema,
  AdoptPastedAttachmentSchema,
  DownloadAttachmentFromUrlSchema,
  CreatePropertyDefinitionSchema,
  ExportNoteSchema,
  UpdatePropertyDefinitionSchema,
  EnsurePropertyDefinitionSchema,
  AddPropertyOptionSchema,
  AddStatusOptionSchema,
  RemovePropertyOptionSchema,
  RenamePropertyOptionSchema,
  UpdateOptionColorSchema,
  DeletePropertyDefinitionSchema,
  SetCalendarPropertyVisibilitySchema,
  ImportFilesSchema
} from '@memry/contracts/notes-api'
import { ListNotesWithPropertySchema } from '@memry/contracts/properties-api'
import {
  resolveAttachment,
  revealAttachmentInFinder,
  openAttachmentExternal
} from '../vault/attachment-actions'
import { revealFolderInFinder } from '../vault/folder-actions'
import { clusterNotes, getSimilarNotes, getTagSuggestions } from '../similarity'
import { renameAttachment } from '../vault/attachment-rename'
import {
  buildExistingAttachmentReference,
  listVaultAttachments
} from '../vault/attachment-references'
import {
  openLargeFileSession,
  readLargeFileLines,
  searchLargeFileSession,
  closeLargeFileSession,
  closeAllLargeFileSessions
} from '../vault/large-file-session'
import { RenameFolderSchema } from '@memry/contracts/tasks-api'
import {
  createValidatedHandler,
  createHandler,
  createStringHandler,
  withErrorHandler
} from './validate'
import { registerCommand } from './lib/register-command'
import { DeleteAttachmentSchema, UploadAttachmentSchema } from './notes-schemas'
import type { Note } from '../vault/notes'
import { cleanCachedSnippet } from '../vault/frontmatter'
import { readNoteBodyPreview } from '../vault/note-body-preview'
import {
  getNoteById,
  getNoteByPath,
  getFileById,
  listNotes,
  getTagsWithCounts,
  getNoteLinks,
  getFolders,
  createFolder,
  checkFolderDelete,
  noteExists,
  openExternal,
  revealInFinder,
  // Version history (T114)
  getVersionHistory,
  getVersion,
  restoreVersion,
  // File import
  importFiles
} from '../vault/notes'
import {
  createNoteCommand,
  updateNoteWithTagTemplateCommand,
  undoTagTemplateCommand,
  renameNoteCommand,
  moveNoteCommand,
  renameFolderCommand,
  deleteFolderCommand,
  deleteNoteCommand,
  setNoteLocalOnlyCommand
} from '../notes/domain'
import { applyTemplateToNote } from '../notes/apply-template'
import { editNoteAliasesCommand } from '../notes/note-aliases'
import { getUnlinkedMentions, linkUnlinkedMentionInSource } from '../vault/unlinked-mentions'
import { appendBlocksToNote } from '../vault/append-blocks'
import { appendBlocksToJournalDay } from '../journal/append-blocks'
import { getCarriedTaskIds } from '../tasks/note-carried-tasks'
import { getAllSupportedExtensions } from '@memry/shared/file-types'
import { saveAttachment, deleteAttachment, listNoteAttachments } from '../vault/attachments'
import { downloadAttachmentFromUrl } from '../vault/remote-attachment'
import { adoptPastedAttachment } from '../vault/pasted-attachment'
import { getStatus as getVaultStatus } from '../vault/index'
import { inlineExportImages } from '../lib/export-image-inliner'
import { readFolderConfig, writeFolderConfig, getFolderTemplate } from '../vault/folders'
import { syncFolderConfigCreate, syncFolderConfigSet } from '../notes/folder-config-effects'
import { renderNoteAsHtml, sanitizeFilename, type ExportLibraryIcon } from '../lib/export-utils'
import { getCustomIcon } from '../icons/store'
import { getMainI18n } from '../lib/main-i18n'
import { SetFolderConfigSchema } from '@memry/contracts/templates-api'
import {
  deleteNoteSnapshot,
  resolveLinkTarget,
  resolveLinkTargets,
  getNoteTags,
  getNoteProperties,
  getAllTagDefinitions,
  listPropertyUsage,
  listNotesWithProperty,
  getNotesInFolder,
  reorderNotesInFolder,
  getAllNotePositions
} from '../notes/store'
import { getIndexDatabase, getDatabase } from '../database'
import { resolveWikiTarget } from '@memry/shared/wiki-target'
import {
  countLocalOnlyNoteMetadata,
  getPropertyDefinition,
  listPropertyDefinitions
} from '@memry/storage-data'
import { emitNoteAttachmentSaved } from '../notes/runtime-effects'
import { deletePropertyDefinitionRecord } from '../vault/property-definition-store'
import { trackMainEvent } from '../telemetry/track'
import { trackMainError } from '../telemetry/diagnostics'
import { shouldEmitThrottled } from '../telemetry/throttle'
import { createLogger } from '../lib/logger'

const logger = createLogger('NotesHandlers')

const folderConfigWrites = new Map<string, Promise<unknown>>()

const SetFolderConfigPatchSchema = SetFolderConfigSchema.extend({
  config: SetFolderConfigSchema.shape.config.extend({
    inherit: z.boolean().optional()
  })
})

function normalizeFolderConfigKey(folderPath: string): string {
  const normalized = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return normalized === '.' ? '' : normalized
}

function writeFolderConfigInOrder<T>(folderPath: string, write: () => Promise<T>): Promise<T> {
  const key = normalizeFolderConfigKey(folderPath)
  const run = (folderConfigWrites.get(key) ?? Promise.resolve()).then(write)
  const settled = run.catch(() => {})
  folderConfigWrites.set(key, settled)
  void settled.then(() => {
    if (folderConfigWrites.get(key) === settled) folderConfigWrites.delete(key)
  })
  return run
}

function stringifyDefaultValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  if (typeof value === 'symbol') return value.description ?? value.toString()
  if (value instanceof Date) return value.toISOString()
  return JSON.stringify(value) ?? ''
}

/**
 * Render a note for export with its images carried inside the document.
 *
 * Both export paths go through here so the two stay in step. The PDF path has
 * no base URL to resolve a relative `<img src>` against, and an exported
 * `.html` only kept its images while it sat next to the attachments (#1935).
 */
async function renderNoteForExport(
  note: Note,
  { includeMetadata, includeTaskMarkers }: { includeMetadata: boolean; includeTaskMarkers: boolean }
): Promise<string> {
  // Loaded on demand: the full HugeIcons set is several MB, and only an
  // export of a note with a library icon (`icon:<Name>`) needs it.
  const libraryIcons: Record<string, ExportLibraryIcon | undefined> | undefined =
    note.emoji?.startsWith('icon:') ? await import('@hugeicons/core-free-icons') : undefined
  const html = renderNoteAsHtml(
    {
      id: note.id,
      title: note.title,
      content: note.content,
      emoji: note.emoji,
      iconColor: note.iconColor,
      tags: note.tags,
      created: note.created,
      modified: note.modified
    },
    {
      includeMetadata,
      includeTaskMarkers,
      findCustomIcon: (id) => getCustomIcon(getDatabase(), id),
      findLibraryIcon: (name) => libraryIcons?.[name]
    }
  )
  return inlineExportImages(html, {
    noteId: note.id,
    notePath: note.path,
    vaultPath: getVaultStatus().path
  })
}

/**
 * Register all note-related IPC handlers.
 * Call this once during app initialization.
 */
export function registerNotesHandlers(): void {
  // notes:create - Create a new note
  registerCommand(
    NotesChannels.invoke.CREATE,
    NoteCreateSchema,
    async (input) => {
      const note = await createNoteCommand(input)
      trackMainEvent('note_created', {
        surface: 'notes',
        action: 'created',
        objectType: 'note',
        result: 'success'
      })
      return { success: true as const, note }
    },
    'errors:note.createFailed'
  )

  // notes:get - Get a note by ID
  ipcMain.handle(
    NotesChannels.invoke.GET,
    createStringHandler(async (id) => {
      const note = await getNoteById(id)
      if (note) {
        trackMainEvent('note_opened', {
          surface: 'notes',
          action: 'opened',
          objectType: 'note',
          result: 'success'
        })
      }
      return note
    })
  )

  // notes:get-by-path - Get a note by path
  ipcMain.handle(
    NotesChannels.invoke.GET_BY_PATH,
    createStringHandler(async (notePath) => {
      return getNoteByPath(notePath)
    })
  )

  // notes:get-file - Get file metadata by ID (for non-markdown files)
  ipcMain.handle(
    NotesChannels.invoke.GET_FILE,
    createStringHandler(async (id) => {
      return getFileById(id)
    })
  )

  // notes:resolve-by-title - Resolve a WikiLink target by title
  // Returns note/file metadata for format-aware WikiLink handling
  ipcMain.handle(
    NotesChannels.invoke.RESOLVE_BY_TITLE,
    createStringHandler((title) => {
      const db = getIndexDatabase()
      const result = resolveLinkTarget(db, title)?.note
      if (!result) {
        return null
      }
      // Return the essential fields for WikiLink resolution
      return {
        id: result.id,
        path: result.path,
        title: result.title,
        fileType: result.fileType ?? 'markdown',
        ...(result.date ? { journalDate: result.date } : {})
      }
    })
  )

  // notes:resolve-titles - Resolve a batch of WikiLink titles in one call.
  // An editor mount dedupes its document's wiki targets and asks once, so
  // broken-link detection costs one IPC round trip, not one per link.
  ipcMain.handle(
    NotesChannels.invoke.RESOLVE_TITLES,
    createValidatedHandler(z.array(z.string()), (titles) => {
      const db = getIndexDatabase()
      const resolved = resolveLinkTargets(db, titles)
      return Object.fromEntries(
        [...resolved].map(([title, match]) => [
          title,
          match && { id: match.noteId, path: match.path }
        ])
      )
    })
  )

  // notes:resolve-wiki-target - Resolve a WikiLink target, heading half and all
  // `resolveByTitle` is heading-blind by contract, so `[[Meeting#Decisions]]`
  // misses it; this reads the note half first and falls back to the raw string,
  // which is what an agent following a link needs (#1557).
  ipcMain.handle(
    NotesChannels.invoke.RESOLVE_WIKI_TARGET,
    createStringHandler(async (target) => {
      const db = getIndexDatabase()
      const resolved = await resolveWikiTarget(
        target,
        (title) => resolveLinkTarget(db, title)?.note
      )
      if (!resolved) return null
      return {
        id: resolved.match.id,
        path: resolved.match.path,
        title: resolved.match.title,
        fileType: resolved.match.fileType ?? 'markdown',
        heading: resolved.heading
      }
    })
  )

  // notes:preview-by-title - Get hover preview data for a WikiLink target
  ipcMain.handle(
    NotesChannels.invoke.PREVIEW_BY_TITLE,
    createStringHandler(async (title) => {
      const indexDb = getIndexDatabase()
      const resolved = resolveLinkTarget(indexDb, title)
      const result = resolved?.note
      if (!resolved || result?.fileType !== 'markdown') return null

      const tags = getNoteTags(indexDb, result.id)
      const dataDb = getDatabase()
      const definitions = getAllTagDefinitions(dataDb)
      const colorMap = new Map(definitions.map((d) => [d.name, d.color]))
      // The user's own `description` property, shown by a link card in place of
      // the first lines of the body (#2845). Anything but text reads as none.
      const description = getNoteProperties(indexDb, result.id).find(
        (property) => property.name === 'description'
      )?.value
      const descriptionText =
        typeof description === 'string' && description.trim() ? description : null
      // The card draws the opening of the note as the editor shows it, so it reads
      // the file; the cached `snippet` is raw markdown on one line. Only a card
      // with no description needs it.
      const bodyText = descriptionText ? null : await readNoteBodyPreview(result.id)

      return {
        id: result.id,
        title: result.title,
        emoji: result.emoji ?? null,
        iconColor: result.iconColor ?? null,
        snippet: result.snippet ? cleanCachedSnippet(result.snippet) : null,
        tags: tags.map((t) => ({ name: t, color: colorMap.get(t) ?? 'stone' })),
        createdAt: result.createdAt,
        matchedName: resolved.matchedBy === 'alias' ? title.trim() : null,
        path: result.path,
        cover: result.cover ?? null,
        description: descriptionText,
        bodyText
      }
    })
  )

  // notes:update - Update note content/metadata
  registerCommand(
    NotesChannels.invoke.UPDATE,
    NoteUpdateSchema,
    async (input) => {
      const { note, tagTemplate } = await updateNoteWithTagTemplateCommand(input)
      if (shouldEmitThrottled(`note_updated:${note.id}`)) {
        trackMainEvent('note_updated', {
          surface: 'notes',
          action: 'updated',
          objectType: 'note',
          result: 'success'
        })
      }
      return { success: true as const, note, ...(tagTemplate && { tagTemplate }) }
    },
    'errors:note.updateFailed'
  )

  registerCommand(
    NotesChannels.invoke.UNDO_TAG_TEMPLATE,
    UndoTagTemplateSchema,
    (input) => undoTagTemplateCommand(input),
    'errors:note.updateFailed'
  )

  ipcMain.handle(
    NotesChannels.invoke.GET_UNLINKED_MENTIONS,
    createStringHandler((id) => getUnlinkedMentions(id))
  )

  registerCommand(
    NotesChannels.invoke.LINK_MENTION,
    NoteLinkMentionSchema,
    async (input) => ({ linked: await linkUnlinkedMentionInSource(input) }),
    'errors:note.updateFailed'
  )

  registerCommand(
    NotesChannels.invoke.EDIT_ALIASES,
    NoteAliasEditSchema,
    (input) => editNoteAliasesCommand(input),
    'errors:note.updateFailed'
  )

  // notes:apply-template - Apply a template to an existing note
  registerCommand(
    NotesChannels.invoke.APPLY_TEMPLATE,
    ApplyTemplateSchema,
    async (input) => {
      const note = await applyTemplateToNote(input)
      trackMainEvent('note_updated', {
        surface: 'notes',
        action: 'template_applied',
        objectType: 'note',
        result: 'success'
      })
      return { success: true as const, note }
    },
    'errors:note.applyTemplateFailed'
  )

  // notes:append-blocks - Append markdown to the end of another note's body.
  // The target half of the block side menu's "Move to"; the renderer removes
  // the block from the source editor only after this resolves.
  registerCommand(
    NotesChannels.invoke.APPEND_BLOCKS,
    NoteAppendBlocksSchema,
    async (input) => {
      const result = await appendBlocksToNote(input)
      trackMainEvent('note_updated', {
        surface: 'notes',
        action: 'blocks_appended',
        objectType: 'note',
        result: 'success'
      })
      return { success: true as const, ...result }
    },
    'errors:note.appendBlocksFailed'
  )

  // notes:append-blocks-to-journal - Append markdown to the end of a journal
  // day, creating the day. The target half of "Move to journal day"; the
  // renderer removes the block from the source editor only after this resolves.
  registerCommand(
    NotesChannels.invoke.APPEND_BLOCKS_TO_JOURNAL,
    NoteAppendBlocksToJournalSchema,
    async (input) => {
      const result = await appendBlocksToJournalDay(input)
      trackMainEvent('note_updated', {
        surface: 'journal',
        action: 'blocks_appended',
        objectType: 'journal',
        result: 'success'
      })
      return { success: true as const, ...result }
    },
    'errors:note.appendToJournalFailed'
  )

  // notes:rename - Rename a note
  registerCommand(
    NotesChannels.invoke.RENAME,
    NoteRenameSchema,
    async (input) => {
      const note = await renameNoteCommand(input.id, input.newTitle)
      return { success: true as const, note }
    },
    'errors:note.renameFailed'
  )

  // notes:move - Move note to different folder
  registerCommand(
    NotesChannels.invoke.MOVE,
    NoteMoveSchema,
    async (input) => {
      const note = await moveNoteCommand(input.id, input.newFolder)
      return { success: true as const, note }
    },
    'errors:note.moveFailed'
  )

  // notes:delete - Delete a note
  ipcMain.handle(
    NotesChannels.invoke.DELETE,
    createStringHandler(
      withErrorHandler(async (id) => {
        await deleteNoteCommand(id)
        trackMainEvent('note_deleted', {
          surface: 'notes',
          action: 'deleted',
          objectType: 'note',
          result: 'success'
        })
        return { success: true }
      }, 'errors:note.deleteFailed')
    )
  )

  // notes:get-carried-tasks - Tasks a pending note/folder delete would orphan.
  // Read-only; the renderer deletes them itself once the notes are gone.
  ipcMain.handle(
    NotesChannels.invoke.GET_CARRIED_TASKS,
    createValidatedHandler(NoteCarriedTasksSchema, async (input) => ({
      taskIds: await getCarriedTaskIds(input)
    }))
  )

  // notes:list - List notes with filtering
  ipcMain.handle(
    NotesChannels.invoke.LIST,
    createValidatedHandler(NoteListSchema, async (input) => {
      return listNotes(input)
    })
  )

  // notes:get-tags - Get all tags with counts
  ipcMain.handle(
    NotesChannels.invoke.GET_TAGS,
    createHandler(() => {
      return getTagsWithCounts()
    })
  )

  // notes:get-links - Get note links (outgoing and incoming)
  ipcMain.handle(
    NotesChannels.invoke.GET_LINKS,
    createStringHandler(async (id) => {
      return getNoteLinks(id)
    })
  )

  // notes:get-similar - Nearest notes by local embedding (read-only, on-device)
  ipcMain.handle(
    NotesChannels.invoke.GET_SIMILAR,
    createValidatedHandler(NoteSimilarRequestSchema, (input) =>
      getSimilarNotes(input.noteId, input.limit)
    )
  )

  // notes:get-tag-suggestions - Tags shared by a note's nearest neighbours
  ipcMain.handle(
    NotesChannels.invoke.GET_TAG_SUGGESTIONS,
    createStringHandler((id) => getTagSuggestions(id))
  )

  // notes:cluster - Proposed groups for a set of notes
  ipcMain.handle(
    NotesChannels.invoke.CLUSTER,
    createValidatedHandler(NoteClusterRequestSchema, (input) => clusterNotes(input.noteIds))
  )

  // notes:get-folders - Get folder structure
  ipcMain.handle(
    NotesChannels.invoke.GET_FOLDERS,
    createHandler(async () => {
      return getFolders()
    })
  )

  // notes:create-folder - Create a new folder
  ipcMain.handle(
    NotesChannels.invoke.CREATE_FOLDER,
    createStringHandler(
      withErrorHandler(async (folderPath) => {
        await createFolder(folderPath)
        syncFolderConfigCreate(folderPath)
        return { success: true }
      }, 'errors:folder.createFailed')
    )
  )

  // notes:rename-folder - Rename a folder
  registerCommand(
    NotesChannels.invoke.RENAME_FOLDER,
    RenameFolderSchema,
    async (input) => {
      await renameFolderCommand(input.oldPath, input.newPath)
      return { success: true as const }
    },
    'errors:folder.renameFailed'
  )

  // notes:check-folder-delete - The refusal a folder delete would meet, before
  // the dialog deletes the notes that go with the folder
  ipcMain.handle(
    NotesChannels.invoke.CHECK_FOLDER_DELETE,
    createStringHandler(
      withErrorHandler((folderPath) => {
        checkFolderDelete(folderPath)
        return { success: true }
      }, 'errors:folder.deleteFailed')
    )
  )

  // notes:delete-folder - Delete a folder and all its contents
  ipcMain.handle(
    NotesChannels.invoke.DELETE_FOLDER,
    createStringHandler(
      withErrorHandler(async (folderPath) => {
        await deleteFolderCommand(folderPath)
        return { success: true }
      }, 'errors:folder.deleteFailed')
    )
  )

  // notes:exists - Check if note exists
  ipcMain.handle(
    NotesChannels.invoke.EXISTS,
    createStringHandler(async (titleOrPath) => {
      return noteExists(titleOrPath)
    })
  )

  // notes:open-external - Open note in external editor
  ipcMain.handle(
    NotesChannels.invoke.OPEN_EXTERNAL,
    createStringHandler(async (id) => {
      await openExternal(id)
    })
  )

  // notes:reveal-in-finder - Reveal note in file explorer
  ipcMain.handle(
    NotesChannels.invoke.REVEAL_IN_FINDER,
    createStringHandler(async (id) => {
      revealInFinder(id)
    })
  )

  // notes:reveal-folder-in-finder - Reveal a folder itself (not its parent) in
  // the OS file manager (#2205)
  ipcMain.handle(
    NotesChannels.invoke.REVEAL_FOLDER_IN_FINDER,
    createStringHandler(async (folderPath) => {
      revealFolderInFinder(folderPath)
    })
  )

  // notes:attachment-resolve - Resolve an attachment block url to disk path + stored name
  ipcMain.handle(
    NotesChannels.invoke.ATTACHMENT_RESOLVE,
    createValidatedHandler(AttachmentActionSchema, (input) =>
      resolveAttachment(input.noteId, input.url)
    )
  )

  // notes:attachment-reveal-in-finder - Reveal an attachment in the OS file manager
  ipcMain.handle(
    NotesChannels.invoke.ATTACHMENT_REVEAL_IN_FINDER,
    createValidatedHandler(AttachmentActionSchema, (input) => {
      revealAttachmentInFinder(input.noteId, input.url)
    })
  )

  // notes:attachment-open-external - Open an attachment with the OS default app
  ipcMain.handle(
    NotesChannels.invoke.ATTACHMENT_OPEN_EXTERNAL,
    createValidatedHandler(AttachmentActionSchema, async (input) => {
      await openAttachmentExternal(input.noteId, input.url)
    })
  )

  // notes:attachment-rename - Rename an attachment on disk (#1714). The block's
  // url/name are rewritten by the caller; the body change is what reaches peers.
  ipcMain.handle(
    NotesChannels.invoke.ATTACHMENT_RENAME,
    createValidatedHandler(AttachmentRenameSchema, (input) =>
      renameAttachment(input.noteId, input.url, input.newName)
    )
  )

  // =========================================================================
  // T017-T018: Property Definitions IPC Handlers
  // Note: T015-T016 (get/set properties) moved to properties-handlers.ts
  // =========================================================================

  // T017: notes:get-property-definitions - Get all property definitions
  ipcMain.handle(
    NotesChannels.invoke.GET_PROPERTY_DEFINITIONS,
    createHandler(() => {
      const db = getDatabase()
      return listPropertyDefinitions(db)
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.GET_PROPERTY_USAGE,
    createHandler(() => listPropertyUsage(getIndexDatabase()))
  )

  ipcMain.handle(
    NotesChannels.invoke.LIST_NOTES_WITH_PROPERTY,
    createValidatedHandler(ListNotesWithPropertySchema, (input) =>
      listNotesWithProperty(getIndexDatabase(), input.name)
    )
  )

  // T018: notes:create-property-definition - Create a new property definition
  registerCommand(
    NotesChannels.invoke.CREATE_PROPERTY_DEFINITION,
    CreatePropertyDefinitionSchema,
    async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      // A create on an existing name keeps the fields it omits; only color
      // survives a type change.
      const existing = service.find(input.name)
      const sameType = existing?.type === input.type ? existing : undefined
      await service.upsert({
        ...sameType,
        name: input.name,
        type: input.type,
        options: input.type !== 'status' ? (input.options ?? sameType?.options) : undefined,
        defaultValue:
          input.defaultValue != null
            ? stringifyDefaultValue(input.defaultValue)
            : sameType?.defaultValue,
        color: input.color ?? existing?.color
      })
      return {
        success: true as const,
        definition: getPropertyDefinition(getDatabase(), input.name) ?? null
      }
    },
    'errors:property.createDefinitionFailed'
  )

  // notes:update-property-definition - Update a property definition
  registerCommand(
    NotesChannels.invoke.UPDATE_PROPERTY_DEFINITION,
    UpdatePropertyDefinitionSchema,
    async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      const existing = service.find(input.name)
      if (!existing)
        return {
          success: false as const,
          definition: null,
          error: getMainI18n().t('system:error.definitionNotFound')
        }

      await service.upsert({
        ...existing,
        type: input.type ?? existing.type,
        options: input.options ?? existing.options,
        defaultValue:
          input.defaultValue != null
            ? stringifyDefaultValue(input.defaultValue)
            : existing.defaultValue,
        color: input.color ?? existing.color
      })
      return {
        success: true as const,
        definition: getPropertyDefinition(getDatabase(), input.name) ?? null
      }
    },
    'errors:property.updateDefinitionFailed'
  )

  // notes:set-calendar-property-visibility - Toggle a date property's calendar visibility
  registerCommand(
    NotesChannels.invoke.SET_CALENDAR_PROPERTY_VISIBILITY,
    SetCalendarPropertyVisibilitySchema,
    async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      await PropertyDefinitionsService.get().setShowOnCalendar(input.name, input.showOnCalendar)
      return { success: true as const }
    },
    'errors:property.setCalendarVisibilityFailed'
  )

  // notes:get-calendar-property-names - List property names enabled to show on the calendar
  ipcMain.handle(
    NotesChannels.invoke.GET_CALENDAR_PROPERTY_NAMES,
    createHandler(async () => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      return PropertyDefinitionsService.get().listCalendarEnabledNames()
    })
  )

  // =========================================================================
  // Property Option Mutations (select/multiselect/status)
  // =========================================================================

  ipcMain.handle(
    NotesChannels.invoke.ENSURE_PROPERTY_DEFINITION,
    createValidatedHandler(EnsurePropertyDefinitionSchema, async (input) => {
      const { PropertyDefinitionsService, DEFAULT_STATUS_DEFINITION } =
        await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      // Adding a property names its type, so an existing name takes that type;
      // the service re-types every indexed row that uses it.
      const existing = service.find(input.name)
      if (existing?.type === input.type) return { success: true }

      if (input.type === 'status') {
        await service.upsert({
          ...DEFAULT_STATUS_DEFINITION,
          name: input.name,
          color: existing?.color
        })
      } else {
        await service.upsert({
          name: input.name,
          type: input.type,
          options: existing?.options ?? [],
          color: existing?.color
        })
      }
      return { success: true }
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.ADD_PROPERTY_OPTION,
    createValidatedHandler(AddPropertyOptionSchema, async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      const existing = service.get(input.propertyName)
      if (!existing) {
        await service.upsert({
          name: input.propertyName,
          type: 'select',
          options: [input.option]
        })
      } else {
        await service.addOption(input.propertyName, input.option)
      }
      return { success: true }
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.ADD_STATUS_OPTION,
    createValidatedHandler(AddStatusOptionSchema, async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      // The service materializes a missing status definition itself, so the
      // pre-upsert this used to do only cost a second write of the same file.
      await service.addStatusOption(input.propertyName, input.categoryKey, input.option)
      return { success: true }
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.REMOVE_PROPERTY_OPTION,
    createValidatedHandler(RemovePropertyOptionSchema, async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      await service.removeOption(input.propertyName, input.optionValue)
      return { success: true }
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.RENAME_PROPERTY_OPTION,
    createValidatedHandler(RenamePropertyOptionSchema, async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      await service.renameOption(input.propertyName, input.oldValue, input.newValue)
      return { success: true }
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.UPDATE_OPTION_COLOR,
    createValidatedHandler(UpdateOptionColorSchema, async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      await service.updateOptionColor(input.propertyName, input.optionValue, input.newColor)
      return { success: true }
    })
  )

  ipcMain.handle(
    NotesChannels.invoke.DELETE_PROPERTY_DEFINITION,
    createValidatedHandler(DeletePropertyDefinitionSchema, async (input) => {
      const { PropertyDefinitionsService } = await import('../vault/property-definitions')
      const service = PropertyDefinitionsService.get()
      await service.remove(input.name)
      deletePropertyDefinitionRecord(input.name)
      return { success: true }
    })
  )

  // =========================================================================
  // T070: Attachment IPC Handlers
  // =========================================================================

  // notes:upload-attachment - Upload an attachment to a note
  ipcMain.handle(
    NotesChannels.invoke.UPLOAD_ATTACHMENT,
    createValidatedHandler(UploadAttachmentSchema, async (input) => {
      const data = Array.isArray(input.data)
        ? Buffer.from(input.data)
        : Buffer.from(new Uint8Array(input.data))
      const result = await saveAttachment(input.noteId, data, input.filename)
      if (result.success && result.diskPath) {
        try {
          // `result.diskPath`, never `result.path`: the latter is a note-relative
          // ref, and running it back through `fromMemryFileUrl` threw on every
          // save, so this emit never fired and no attachment written from the
          // editor reached another device.
          emitNoteAttachmentSaved(input.noteId, result.diskPath)
        } catch (error) {
          // Don't block local save if sync event fails — but a swallowed emit
          // means the attachment silently never syncs to other devices.
          logger.warn('Attachment sync emit failed after local save', {
            noteId: input.noteId,
            error
          })
          trackMainError('notes', 'attachment_sync_emit', error)
        }
      }
      return result
    })
  )

  // notes:list-attachments - List attachments for a note
  ipcMain.handle(
    NotesChannels.invoke.LIST_ATTACHMENTS,
    createStringHandler(async (noteId) => {
      return listNoteAttachments(noteId)
    })
  )

  // notes:delete-attachment - Detach an attachment from this note, deleting the
  // bytes only when no other note still references them (#2077).
  registerCommand(
    NotesChannels.invoke.DELETE_ATTACHMENT,
    DeleteAttachmentSchema,
    async (input) => {
      const outcome = await deleteAttachment(input.noteId, input.filename)
      return { success: true as const, ...outcome }
    },
    'errors:attachment.deleteFailed'
  )

  // notes:list-vault-attachments - Everything the vault already stores, for the
  // "insert existing attachment" picker (#2077).
  ipcMain.handle(
    NotesChannels.invoke.LIST_VAULT_ATTACHMENTS,
    createHandler(() => listVaultAttachments())
  )

  // notes:insert-existing-attachment - Block props that point a second note at
  // an attachment another note already stores. Nothing is copied or uploaded.
  ipcMain.handle(
    NotesChannels.invoke.INSERT_EXISTING_ATTACHMENT,
    createValidatedHandler(InsertExistingAttachmentSchema, (input) =>
      buildExistingAttachmentReference(input.noteId, input.ownerNoteId, input.filename)
    )
  )

  // notes:download-attachment-from-url - Copy an image at a public URL into the
  // note's own attachments folder. The renderer's CSP lets it show a remote
  // image but never read one, so the fetch belongs here.
  ipcMain.handle(
    NotesChannels.invoke.DOWNLOAD_ATTACHMENT_FROM_URL,
    createValidatedHandler(DownloadAttachmentFromUrlSchema, (input) =>
      // `net.fetch` rather than global fetch: it honours the system proxy and
      // the app's session, like every other outbound call in main.
      downloadAttachmentFromUrl(input, { fetch: (url) => net.fetch(url) })
    )
  )

  // notes:adopt-pasted-attachment - Make a pasted block's attachment ref resolve
  // in the receiving note, copying the file when it comes from another vault.
  ipcMain.handle(
    NotesChannels.invoke.ADOPT_PASTED_ATTACHMENT,
    createValidatedHandler(AdoptPastedAttachmentSchema, adoptPastedAttachment)
  )

  // =========================================================================
  // Folder Config IPC Handlers (T096.5)
  // =========================================================================

  // notes:get-folder-config - Get folder config
  ipcMain.handle(
    NotesChannels.invoke.GET_FOLDER_CONFIG,
    createStringHandler(async (folderPath) => {
      return readFolderConfig(folderPath)
    })
  )

  // notes:set-folder-config - Set folder config
  registerCommand(
    NotesChannels.invoke.SET_FOLDER_CONFIG,
    SetFolderConfigPatchSchema,
    async (input) =>
      writeFolderConfigInOrder(input.folderPath, async () => {
        // FolderConfigSchema only carries icon/iconColor/template/inherit, but
        // .folder.md also stores view configuration (views/formulas/properties/summaries).
        // Serialize per folder path and merge omitted fields against the latest
        // on-disk config so concurrent icon/color writes never clobber each other
        // or wipe saved views/templates. Explicit `icon: null` clears icon + color;
        // explicit `inherit` without `template` preserves the clear-template contract.
        const current = (await readFolderConfig(input.folderPath)) ?? {}
        const icon = input.config.icon !== undefined ? input.config.icon : (current.icon ?? null)
        const iconColor =
          input.config.iconColor !== undefined
            ? input.config.iconColor
            : input.config.icon === null
              ? null
              : (current.iconColor ?? null)
        const inherit =
          input.config.inherit !== undefined ? input.config.inherit : (current.inherit ?? true)
        const template =
          input.config.template !== undefined
            ? input.config.template
            : input.config.inherit !== undefined
              ? undefined
              : current.template
        await writeFolderConfig(input.folderPath, {
          icon,
          iconColor,
          template,
          inherit,
          views: current.views,
          formulas: current.formulas,
          properties: current.properties,
          summaries: current.summaries
        })
        syncFolderConfigSet(input.folderPath, icon, iconColor)
        return { success: true as const }
      }),
    'errors:folder.setConfigFailed'
  )

  // notes:get-folder-template - Get resolved folder template (with inheritance)
  ipcMain.handle(
    NotesChannels.invoke.GET_FOLDER_TEMPLATE,
    createStringHandler(async (folderPath) => {
      return getFolderTemplate(folderPath)
    })
  )

  // =========================================================================
  // T106: PDF Export Handler
  // =========================================================================

  registerCommand(
    NotesChannels.invoke.EXPORT_PDF,
    ExportNoteSchema,
    async (input) => {
      const t = getMainI18n().getFixedT(null, 'system')
      const note = await getNoteById(input.noteId)
      if (!note) {
        return { success: false as const, error: t('error.noteNotFound') }
      }

      const result = await dialog.showSaveDialog({
        title: t('dialog.exportPdf.title'),
        defaultPath: `${sanitizeFilename(note.title)}.pdf`,
        filters: [{ name: t('dialog.exportPdf.filterName'), extensions: ['pdf'] }]
      })
      if (result.canceled || !result.filePath) {
        return { success: false as const, error: t('dialog.exportCancelled') }
      }
      const targetPath = result.filePath

      const html = await renderNoteForExport(note, input)

      const win = new BrowserWindow({
        show: false,
        width: 800,
        height: 600,
        webPreferences: {
          javascript: false
        }
      })

      // A `data:` URL would be simpler, but Chromium rejects one past its URL
      // length ceiling with ERR_INVALID_URL, and a note holding one phone
      // photograph clears that ceiling once its images are inlined. A real file
      // has no such limit.
      const stagedHtmlPath = path.join(app.getPath('temp'), `memry-export-${randomUUID()}.html`)

      let pdfData: Buffer
      try {
        await fs.writeFile(stagedHtmlPath, html, 'utf-8')
        await win.loadFile(stagedHtmlPath)
        await new Promise((resolve) => setTimeout(resolve, 100))

        const pageSizeMap: Record<string, Electron.PrintToPDFOptions['pageSize']> = {
          A4: 'A4',
          Letter: 'Letter',
          Legal: 'Legal'
        }

        pdfData = await win.webContents.printToPDF({
          printBackground: true,
          pageSize: pageSizeMap[input.pageSize] || 'A4',
          margins: {
            top: 0.5,
            bottom: 0.5,
            left: 0.5,
            right: 0.5
          }
        })
      } finally {
        if (!win.isDestroyed()) win.destroy()
        await fs.rm(stagedHtmlPath, { force: true }).catch((error: unknown) => {
          logger.warn('Failed to remove the staged export HTML', { stagedHtmlPath, error })
        })
      }

      await fs.writeFile(targetPath, pdfData)

      trackMainEvent('note_exported', {
        surface: 'notes',
        action: 'pdf',
        objectType: 'note',
        result: 'success'
      })
      return { success: true as const, path: targetPath }
    },
    'errors:note.exportPdfFailed'
  )

  // =========================================================================
  // T108: HTML Export Handler
  // =========================================================================

  registerCommand(
    NotesChannels.invoke.EXPORT_HTML,
    ExportNoteSchema,
    async (input) => {
      const t = getMainI18n().getFixedT(null, 'system')
      const note = await getNoteById(input.noteId)
      if (!note) {
        return { success: false as const, error: t('error.noteNotFound') }
      }

      const result = await dialog.showSaveDialog({
        title: t('dialog.exportHtml.title'),
        defaultPath: `${sanitizeFilename(note.title)}.html`,
        filters: [{ name: t('dialog.exportHtml.filterName'), extensions: ['html', 'htm'] }]
      })
      if (result.canceled || !result.filePath) {
        return { success: false as const, error: t('dialog.exportCancelled') }
      }
      const targetPath = result.filePath

      const html = await renderNoteForExport(note, input)

      await fs.writeFile(targetPath, html, 'utf-8')

      trackMainEvent('note_exported', {
        surface: 'notes',
        action: 'html',
        objectType: 'note',
        result: 'success'
      })
      return { success: true as const, path: targetPath }
    },
    'errors:note.exportHtmlFailed'
  )

  // =========================================================================
  // T114: Version History IPC Handlers
  // =========================================================================

  // notes:get-versions - Get version history for a note
  ipcMain.handle(
    NotesChannels.invoke.GET_VERSIONS,
    createStringHandler((noteId) => {
      return getVersionHistory(noteId)
    })
  )

  // notes:get-version - Get a specific version with content
  ipcMain.handle(
    NotesChannels.invoke.GET_VERSION,
    createStringHandler((snapshotId) => {
      return getVersion(snapshotId)
    })
  )

  // notes:restore-version - Restore note from a previous version
  ipcMain.handle(
    NotesChannels.invoke.RESTORE_VERSION,
    createStringHandler(
      withErrorHandler(async (snapshotId) => {
        const note = await restoreVersion(snapshotId)
        trackMainEvent('note_updated', {
          surface: 'notes',
          action: 'version_restored',
          objectType: 'note',
          result: 'success'
        })
        return { success: true, note }
      }, 'errors:note.restoreVersionFailed')
    )
  )

  // notes:delete-version - Delete a specific version
  ipcMain.handle(
    NotesChannels.invoke.DELETE_VERSION,
    createStringHandler(
      withErrorHandler((snapshotId) => {
        const db = getIndexDatabase()
        deleteNoteSnapshot(db, snapshotId)
        return { success: true }
      }, 'errors:note.deleteVersionFailed')
    )
  )

  registerCommand(
    NotesChannels.invoke.GET_POSITIONS,
    NoteGetPositionsSchema,
    (input) => {
      const db = getDatabase()
      const positions = getNotesInFolder(db, input.folderPath)
      return { success: true as const, positions }
    },
    'Failed to get positions'
  )

  ipcMain.handle(
    NotesChannels.invoke.GET_ALL_POSITIONS,
    createHandler(
      withErrorHandler(() => {
        const db = getDatabase()
        const positions = getAllNotePositions(db)
        const positionMap: Record<string, number> = {}
        for (const p of positions) {
          positionMap[p.path] = p.position
        }
        return { success: true, positions: positionMap }
      }, 'Failed to get all positions')
    )
  )

  registerCommand(
    NotesChannels.invoke.REORDER,
    NoteReorderSchema,
    (input) => {
      const db = getDatabase()
      reorderNotesInFolder(db, input.folderPath, input.notePaths)
      return { success: true as const }
    },
    'errors:note.reorderFailed'
  )

  // notes:import-files - Import files from external paths into the vault
  registerCommand(
    NotesChannels.invoke.IMPORT_FILES,
    ImportFilesSchema,
    async (input) => {
      const result = await importFiles(input)
      trackMainEvent('note_imported', {
        surface: 'notes',
        action: 'imported',
        objectType: 'note',
        result: result.failed === 0 ? 'success' : 'failed',
        metrics: { itemCount: result.imported }
      })
      for (const file of result.importedFiles) {
        if (file.fileType !== 'markdown') {
          emitNoteAttachmentSaved('vault-import', file.destPath)
        }
      }
      return result
    },
    'errors:note.importFilesFailed'
  )

  // notes:show-import-dialog - Open a file dialog to select files for import
  ipcMain.handle(
    NotesChannels.invoke.SHOW_IMPORT_DIALOG,
    createHandler(async () => {
      const t = getMainI18n().getFixedT(null, 'system')
      const extensions = getAllSupportedExtensions()
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: t('dialog.import.filterSupported'), extensions },
          { name: t('dialog.import.filterAll'), extensions: ['*'] }
        ]
      })

      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, filePaths: [] }
      }

      return { canceled: false, filePaths: result.filePaths }
    })
  )

  // notes:set-local-only — Toggle local-only flag (excludes from sync)
  registerCommand(
    NotesChannels.invoke.SET_LOCAL_ONLY,
    SetLocalOnlySchema,
    async (input) => {
      const note = await setNoteLocalOnlyCommand(input)
      return { success: true as const, note }
    },
    'errors:note.setLocalOnlyFailed'
  )

  // notes:get-local-only-count — Count of local-only notes
  ipcMain.handle(
    NotesChannels.invoke.GET_LOCAL_ONLY_COUNT,
    createHandler(() => {
      return { count: countLocalOnlyNoteMetadata(getDatabase()) }
    })
  )

  // notes:large-file-open — Prepare a large-file-class file for the read-only
  // viewer. Returns as soon as the handle is open; the line-offset scan runs
  // behind it and reports on NotesChannels.events.LARGE_FILE_INDEX.
  ipcMain.handle(
    NotesChannels.invoke.LARGE_FILE_OPEN,
    createStringHandler((noteId) => openLargeFileSession(noteId))
  )

  // notes:large-file-read-lines — One window of lines from an open session
  ipcMain.handle(
    NotesChannels.invoke.LARGE_FILE_READ_LINES,
    createValidatedHandler(LargeFileReadLinesSchema, (input) => readLargeFileLines(input))
  )

  // notes:large-file-close — Release the session and its file handle
  ipcMain.handle(
    NotesChannels.invoke.LARGE_FILE_CLOSE,
    createStringHandler((sessionId) => closeLargeFileSession(sessionId))
  )

  // notes:large-file-search — Find a literal query inside an open session.
  // Large files never enter FTS, so this is the only search that can see them.
  ipcMain.handle(
    NotesChannels.invoke.LARGE_FILE_SEARCH,
    createValidatedHandler(LargeFileSearchSchema, (input) => searchLargeFileSession(input))
  )
}

/**
 * Unregister all note-related IPC handlers.
 * Useful for cleanup or testing.
 */
export function unregisterNotesHandlers(): void {
  Object.values(NotesChannels.invoke).forEach((channel) => {
    ipcMain.removeHandler(channel)
  })
  // Handlers go away when the vault closes, and an open large-file session
  // pins an OS file handle to a file in the vault that is being left.
  void closeAllLargeFileSessions()
}
