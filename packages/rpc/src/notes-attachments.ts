import { NotesChannels } from '../../contracts/src/ipc-channels.ts'
import type {
  AdoptPastedAttachmentInput,
  AdoptPastedAttachmentResult,
  DownloadAttachmentFromUrlResult,
  InsertExistingAttachmentResult,
  VaultAttachmentEntry
} from '../../contracts/src/notes-api.ts'
import { defineMethod } from './schema.ts'

/** The `notes` domain's attachment methods: upload, list, delete, and embed one into another note. */

export type {
  AdoptPastedAttachmentInput,
  AdoptPastedAttachmentResult,
  DownloadAttachmentFromUrlResult,
  InsertExistingAttachmentResult,
  VaultAttachmentEntry
}

export interface AttachmentResult {
  success: boolean
  path?: string
  name?: string
  size?: number
  mimeType?: string
  type?: 'image' | 'file'
  error?: string
}

export interface AttachmentInfo {
  filename: string
  path: string
  size: number
  mimeType: string
  type: 'image' | 'file'
}

export interface AttachmentUploadFile {
  name: string
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface DeleteAttachmentResponse {
  success: boolean
  error?: string
  /**
   * False when the bytes were kept because another note still embeds them
   * (#2077). Absent on responses from older main processes, so read it as
   * "deleted" only when it is explicitly `false`.
   */
  deleted?: boolean
  /** Note ids that still reference the file; empty whenever `deleted` is true. */
  referencedBy?: string[]
}

export const notesAttachmentMethods = {
  uploadAttachment: defineMethod<
    (noteId: string, file: AttachmentUploadFile) => Promise<AttachmentResult>
  >({
    channel: NotesChannels.invoke.UPLOAD_ATTACHMENT,
    params: ['noteId', 'file'],
    // The ArrayBuffer goes over IPC as-is. Expanding it into a number[] first
    // costs seconds and gigabytes of RSS on a large attachment (a 100 MB file
    // becomes a 100-million-element array to build, clone, and validate); the
    // main-side schema and handler accept both shapes.
    implementation: `async (noteId, file) =>
        invoke(${JSON.stringify(NotesChannels.invoke.UPLOAD_ATTACHMENT)}, {
          noteId,
          filename: file.name,
          data: await file.arrayBuffer()
        })`
  }),
  listAttachments: defineMethod<(noteId: string) => Promise<AttachmentInfo[]>>({
    channel: NotesChannels.invoke.LIST_ATTACHMENTS,
    params: ['noteId']
  }),
  deleteAttachment: defineMethod<
    (noteId: string, filename: string) => Promise<DeleteAttachmentResponse>
  >({
    channel: NotesChannels.invoke.DELETE_ATTACHMENT,
    params: ['noteId', 'filename'],
    invokeArgs: ['{ noteId, filename }']
  }),
  // #2077: the "insert existing attachment" pair. The picker lists what the
  // vault already stores; the insert returns block props pointing at those
  // same bytes, so two notes share one blob instead of copying it.
  listVaultAttachments: defineMethod<() => Promise<VaultAttachmentEntry[]>>({
    channel: NotesChannels.invoke.LIST_VAULT_ATTACHMENTS
  }),
  insertExistingAttachment: defineMethod<
    (
      noteId: string,
      ownerNoteId: string,
      filename: string
    ) => Promise<InsertExistingAttachmentResult>
  >({
    channel: NotesChannels.invoke.INSERT_EXISTING_ATTACHMENT,
    params: ['noteId', 'ownerNoteId', 'filename'],
    invokeArgs: ['{ noteId, ownerNoteId, filename }']
  }),
  // The renderer's CSP allows `img-src https:` but not `connect-src https:`,
  // so a linked image can only be read by main.
  downloadAttachmentFromUrl: defineMethod<
    (noteId: string, url: string) => Promise<DownloadAttachmentFromUrlResult>
  >({
    channel: NotesChannels.invoke.DOWNLOAD_ATTACHMENT_FROM_URL,
    params: ['noteId', 'url'],
    invokeArgs: ['{ noteId, url }']
  }),
  adoptPastedAttachment: defineMethod<
    (input: AdoptPastedAttachmentInput) => Promise<AdoptPastedAttachmentResult>
  >({
    channel: NotesChannels.invoke.ADOPT_PASTED_ATTACHMENT,
    params: ['input']
  })
}
