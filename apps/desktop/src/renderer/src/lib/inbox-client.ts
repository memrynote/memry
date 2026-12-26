import type { z } from 'zod'
import type * as Inbox from '@memry/contracts/inbox-api'
import type { PlainChecklistsOption } from '@memry/contracts/plain-checklists'

export type { InboxArchivedEvent, InboxFiledEvent } from '../../../generated/bindings'
export type CaptureSource = Inbox.CaptureSource
export type InboxItemType = Inbox.InboxItemType
export type InboxJob = Inbox.InboxJob
export type InboxJobStatus = Inbox.InboxJobStatus
export type InboxJobType = Inbox.InboxJobType
export type InboxJobsResponse = Inbox.InboxJobsResponse
export type InboxStats = Inbox.InboxStats
export type InboxTranscriptionCompleteEvent = Inbox.InboxTranscriptionCompleteEvent
export type TranscribeAudioResponse = Inbox.TranscribeAudioResponse
export type InboxFilingAction = Inbox.FilingAction
export type InboxProcessingStatus = Inbox.ProcessingStatus
export type InboxCapturePattern = Inbox.CapturePattern
export type InboxBulkResponse = Inbox.BulkResponse
export type InboxFileResponse = Inbox.FileResponse
export type InboxFilingHistoryEntry = Inbox.FilingHistoryEntry
export type InboxFilingHistoryResponse = Inbox.FilingHistoryResponse
export type InboxSuggestionsResponse = Inbox.SuggestionsResponse

// The renderer receives arbitrary capture metadata and no archive timestamp.
type InboxMetadata = Record<string, unknown> | Inbox.ReminderMetadata
export type InboxItem = Omit<Inbox.InboxItem, 'archivedAt' | 'captureSource' | 'metadata'> & {
  captureSource?: CaptureSource | null
  metadata: InboxMetadata | null
}
export type InboxItemListItem = Omit<Inbox.InboxItemListItem, 'metadata'> & {
  metadata?: InboxMetadata
}
export type InboxListResponse = Omit<Inbox.InboxListResponse, 'items'> & {
  items: InboxItemListItem[]
}
export type InboxCaptureResponse = Omit<Inbox.CaptureResponse, 'item'> & { item: InboxItem | null }

export type CaptureTextInput = z.input<typeof Inbox.CaptureTextSchema>
export type CaptureLinkInput = z.input<typeof Inbox.CaptureLinkSchema>
export type CaptureClipInput = z.input<typeof Inbox.CaptureClipSchema>
export type InboxListInput = z.input<typeof Inbox.InboxListSchema>
export type InboxUpdateInput = z.input<typeof Inbox.InboxUpdateSchema>
export type FileItemInput = z.input<typeof Inbox.FileItemSchema>
export type SnoozeInput = z.input<typeof Inbox.SnoozeSchema>
export type BulkFileInput = z.input<typeof Inbox.BulkFileSchema>
export type BulkArchiveInput = z.input<typeof Inbox.BulkArchiveSchema>
export type BulkTagInput = z.input<typeof Inbox.BulkTagSchema>
export type ListArchivedInput = z.input<typeof Inbox.ListArchivedSchema>
export type GetFilingHistoryInput = z.input<typeof Inbox.GetFilingHistorySchema>
export type GetJobsInput = z.input<typeof Inbox.InboxJobListSchema>
export type FilingTarget = z.input<typeof Inbox.FilingTargetSchema>
export type ImageFilingMode = NonNullable<FileItemInput['imageMode']>

export interface LinkPreviewData {
  title: string
  domain: string
  favicon?: string
  image?: string
  description?: string
  siteName?: string
}

export interface CaptureImageInput {
  data: ArrayBuffer
  filename: string
  mimeType: string
  tags?: string[]
  source?: CaptureSource
}

export interface CaptureVoiceInput {
  data: ArrayBuffer
  duration: number
  format: string
  transcribe?: boolean
  tags?: string[]
  source?: CaptureSource
  /** Recording envelope: raw RMS per bucket (0..1) */
  waveform?: number[]
}

export interface TranscribeAudioInput {
  data: ArrayBuffer
  format: 'webm' | 'mp3' | 'wav'
  duration?: number
}

export interface CapturePdfInput {
  data: ArrayBuffer
  filename: string
  extractText?: boolean
  tags?: string[]
}

export interface BulkSnoozeInput {
  itemIds: string[]
  snoozeUntil: string
  reason?: string
}

type SuccessResponse = Promise<{ success: boolean; error?: string }>

export interface InboxClientAPI {
  captureText: (input: CaptureTextInput) => Promise<InboxCaptureResponse>
  captureLink: (input: CaptureLinkInput) => Promise<InboxCaptureResponse>
  previewLink: (url: string) => Promise<LinkPreviewData>
  captureImage: (input: CaptureImageInput) => Promise<InboxCaptureResponse>
  captureVoice: (input: CaptureVoiceInput) => Promise<InboxCaptureResponse>
  captureClip: (input: CaptureClipInput) => Promise<InboxCaptureResponse>
  capturePdf: (input: CapturePdfInput) => Promise<InboxCaptureResponse>
  get: (id: string) => Promise<InboxItem | null>
  list: (options?: InboxListInput) => Promise<InboxListResponse>
  update: (input: InboxUpdateInput) => Promise<InboxCaptureResponse>
  archive: (id: string) => SuccessResponse
  file: (input: FileItemInput) => Promise<InboxFileResponse>
  getSuggestions: (itemId: string) => Promise<InboxSuggestionsResponse>
  trackSuggestion: (input: {
    itemId: string
    itemType: string
    suggestedTo: string
    actualTo: string
    confidence: number
    suggestedTags?: string[]
    actualTags?: string[]
  }) => SuccessResponse
  convertToNote: (itemId: string, options?: PlainChecklistsOption) => Promise<InboxFileResponse>
  convertToTask: (
    itemId: string,
    input?: {
      projectId?: string
      dueDate?: string | null
      dueTime?: string | null
      priority?: number
    }
  ) => Promise<{ success: boolean; taskId: string | null; error?: string }>
  convertToEvent: (
    itemId: string,
    input: {
      startAt: string
      endAt?: string | null
      isAllDay?: boolean
      location?: string | null
    }
  ) => Promise<{ success: boolean; eventId: string | null; error?: string }>
  convertToReminder: (
    itemId: string,
    input: { remindAt: string } & PlainChecklistsOption
  ) => Promise<{ success: boolean; noteId: string | null; error?: string }>
  linkToNote: (
    itemId: string,
    noteId: string,
    tags?: string[],
    options?: PlainChecklistsOption
  ) => SuccessResponse
  addTag: (itemId: string, tag: string) => SuccessResponse
  removeTag: (itemId: string, tag: string) => SuccessResponse
  getTags: () => Promise<Array<{ tag: string; count: number }>>
  snooze: (input: SnoozeInput) => SuccessResponse
  unsnooze: (itemId: string) => SuccessResponse
  getSnoozed: () => Promise<InboxItem[]>
  markViewed: (itemId: string) => SuccessResponse
  bulkFile: (input: BulkFileInput) => Promise<InboxBulkResponse>
  bulkArchive: (input: BulkArchiveInput) => Promise<InboxBulkResponse>
  bulkTag: (input: BulkTagInput) => Promise<InboxBulkResponse>
  bulkSnooze: (input: BulkSnoozeInput) => Promise<InboxBulkResponse>
  fileAllStale: () => Promise<InboxBulkResponse>
  retryTranscription: (itemId: string) => SuccessResponse
  transcribeAudio: (input: TranscribeAudioInput) => Promise<TranscribeAudioResponse>
  retryMetadata: (itemId: string) => SuccessResponse
  getStats: () => Promise<InboxStats>
  getJobs: (options?: GetJobsInput) => Promise<InboxJobsResponse>
  getPatterns: () => Promise<InboxCapturePattern>
  getStaleThreshold: () => Promise<number>
  setStaleThreshold: (days: number) => Promise<{ success: boolean }>
  listArchived: (options?: ListArchivedInput) => Promise<InboxListResponse>
  unarchive: (id: string) => SuccessResponse
  deletePermanent: (id: string) => SuccessResponse
  getFilingHistory: (options?: GetFilingHistoryInput) => Promise<InboxFilingHistoryResponse>
  undoFile: (id: string) => SuccessResponse
  undoArchive: (id: string) => SuccessResponse
}
