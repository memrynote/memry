import type {
  BulkArchiveInput,
  BulkFileInput,
  BulkSnoozeInput,
  BulkTagInput,
  CaptureClipInput,
  CaptureImageInput,
  CaptureLinkInput,
  CapturePdfInput,
  CaptureTextInput,
  CaptureVoiceInput,
  FileItemInput,
  GetFilingHistoryInput,
  GetJobsInput,
  InboxArchivedEvent,
  InboxBulkResponse as BulkResponse,
  InboxCapturePattern as CapturePattern,
  InboxCaptureResponse as CaptureResponse,
  InboxClientAPI,
  InboxFileResponse as FileResponse,
  InboxFiledEvent,
  InboxFilingHistoryEntry,
  InboxFilingHistoryResponse,
  InboxItem,
  InboxItemListItem,
  InboxJob,
  InboxJobsResponse as JobsResponse,
  InboxListInput,
  InboxListResponse,
  InboxStats,
  InboxSuggestionsResponse as SuggestionsResponse,
  InboxTranscriptionCompleteEvent,
  InboxUpdateInput,
  LinkPreviewData,
  ListArchivedInput,
  SnoozeInput,
  TranscribeAudioInput,
  TranscribeAudioResponse
} from '@/lib/inbox-client'
import {
  commands,
  events,
  type CaptureResponse as CaptureResponseView,
  type FileResponse as FileResponseView,
  type FilingSuggestionView,
  type InboxCapturedEvent,
  type InboxMetadataCompleteEvent,
  type InboxProcessingErrorEvent,
  type InboxSnoozeDueEvent,
  type InboxSnoozedEvent,
  type InboxUpdatedEvent,
  type TrackSuggestionInput
} from '../../../generated/bindings'
import type { PlainChecklistsOption } from '@memry/contracts/plain-checklists'
import { invokeBinary } from '../lib/ipc-binary'
import {
  toActionResponse,
  toCaptureResponse,
  toInboxItem,
  toLinkPreview,
  toSnoozedItem
} from './inbox-capture-view'
import { toFilingHistory, toJobs, toListResponse, toPattern, toStats } from './inbox-query-view'
import { subscribeToEvent } from './tauri-event'

export type {
  BulkArchiveInput,
  BulkFileInput,
  BulkResponse,
  BulkSnoozeInput,
  BulkTagInput,
  CaptureClipInput,
  CaptureImageInput,
  CaptureLinkInput,
  CapturePattern,
  CapturePdfInput,
  CaptureResponse,
  CaptureTextInput,
  CaptureVoiceInput,
  FileItemInput,
  FileResponse,
  GetFilingHistoryInput,
  GetJobsInput,
  InboxArchivedEvent,
  InboxCapturedEvent,
  InboxClientAPI,
  InboxFiledEvent,
  InboxFilingHistoryEntry,
  InboxFilingHistoryResponse,
  InboxItem,
  InboxItemListItem,
  InboxJob,
  JobsResponse,
  InboxListInput,
  InboxListResponse,
  InboxMetadataCompleteEvent,
  InboxProcessingErrorEvent,
  InboxSnoozeDueEvent,
  InboxSnoozedEvent,
  InboxStats,
  InboxTranscriptionCompleteEvent,
  InboxUpdateInput,
  InboxUpdatedEvent,
  LinkPreviewData,
  ListArchivedInput,
  SnoozeInput,
  SuggestionsResponse
}

type FilingSuggestion = SuggestionsResponse['suggestions'][number]
type DestinationType = FilingSuggestion['destination']['type']

const isDestinationType = (type: string): type is DestinationType =>
  type === 'folder' || type === 'note' || type === 'new-note'

/**
 * A suggestion as `FilingSuggestion` types it. A history suggestion's type is the synced capture's
 * `filedAction`, which Electron only ever writes as one of the three; any other is dropped.
 */
function toSuggestions(views: FilingSuggestionView[]): SuggestionsResponse {
  const suggestions: FilingSuggestion[] = []
  for (const view of views) {
    const { type, path, noteId, noteTitle } = view.destination
    if (!isDestinationType(type)) continue
    suggestions.push({
      destination: {
        type,
        path: path ?? undefined,
        noteId: noteId ?? undefined,
        noteTitle: noteTitle ?? undefined
      },
      confidence: view.confidence ?? 0,
      reason: view.reason,
      suggestedTags: view.suggestedTags,
      suggestedNote: view.suggestedNote ?? undefined
    })
  }
  return { suggestions }
}

/** A Rust answer's absent `error` arrives as `null`; Electron's answer leaves it out. */
function withError<T extends { error?: string | null }>({
  error,
  ...answer
}: T): Omit<T, 'error'> & { error?: string } {
  return error ? { ...answer, error } : answer
}

/**
 * Electron's `FileResponse`: absent `noteId` and `error` stay absent; `fellBackToLink` (an image
 * filed as a link after an embed was asked) comes through as the command answers it.
 */
/** `linkToNotes`' answer (`inbox/filing.ts:1456`): on success the notes linked into. */
type LinkToNoteResponse = {
  success: boolean
  error?: string
  linkedCount?: number
  noteIds?: string[]
}

function toFileResponse(view: FileResponseView): FileResponse {
  const { noteId, fellBackToLink, ...answer } = withError(view)
  return {
    ...answer,
    ...(noteId ? { noteId } : {}),
    ...(fellBackToLink ? { fellBackToLink } : {})
  }
}

/**
 * Electron's inbox client over Rust commands. Transcription (Step 24, #3541): dictation and a voice
 * memo capture send the recording as a raw body, a retry resolves once the memo is transcribed
 * again. Bulk file,
 * archive, tag and snooze (Step 27): each answers Electron's `BulkResponse`. Link capture,
 * preview and metadata retry (Step 27): Electron's answers, dates as `Date`; pdf and clip answer
 * Electron's "Not implemented yet" stub. Snooze, unsnooze and the snoozed list (Step 27): Electron's
 * `{ success, item?, error? }` and `SnoozedItem` rows. Convert to note, task, event and reminder
 * (Step 27): Electron's `{ success, <target>Id, error? }`. Filing suggestions and their feedback
 * (Step 27): Electron's answers, neither rejecting. Stats, patterns, stale threshold, archived
 * list, filing history and jobs (Step 27, #6100): Electron's `inbox-query-handlers.ts` answers,
 * dates as `Date`, each optional input sent as `options ?? {}`. Text capture, get, list, update,
 * archive, tags, viewed, filing and the undo calls (Step 27, #3541): Electron's
 * `inbox-crud-handlers.ts`, `inbox-query-handlers.ts` and `inbox-handlers.ts` answers. A pasted or
 * dropped file capture (#6143) sends the file as a raw body, as a voice memo does. Link to note
 * (Step 28, #3545): Electron's `linkToNotes` answer for the one note.
 */
export const inboxService: InboxClientAPI = {
  captureText: async (input: CaptureTextInput): Promise<CaptureResponse> =>
    toCaptureResponse(await commands.inboxCaptureText(input)),
  get: async (id: string): Promise<InboxItem | null> => {
    const view = await commands.inboxGet(id)
    return view ? toInboxItem(view) : null
  },
  list: async (options?: InboxListInput): Promise<InboxListResponse> =>
    toListResponse(await commands.inboxList(options ?? {})),
  update: async (input: InboxUpdateInput): Promise<CaptureResponse> =>
    toCaptureResponse(await commands.inboxUpdate(input)),
  archive: async (id: string) => toActionResponse(await commands.inboxArchive(id)),
  unarchive: async (id: string) => toActionResponse(await commands.inboxUnarchive(id)),
  deletePermanent: async (id: string) => toActionResponse(await commands.inboxDeletePermanent(id)),
  undoFile: async (id: string) => toActionResponse(await commands.inboxUndoFile(id)),
  undoArchive: async (id: string) => toActionResponse(await commands.inboxUndoArchive(id)),
  markViewed: async (itemId: string) => toActionResponse(await commands.inboxMarkViewed(itemId)),
  addTag: async (itemId: string, tag: string) =>
    toActionResponse(await commands.inboxAddTag(itemId, tag)),
  removeTag: async (itemId: string, tag: string) =>
    toActionResponse(await commands.inboxRemoveTag(itemId, tag)),
  getTags: (): Promise<Array<{ tag: string; count: number }>> => commands.inboxGetTags(),
  file: async (input: FileItemInput): Promise<FileResponse> =>
    toFileResponse(await commands.inboxFile(input)),
  fileAllStale: (): Promise<BulkResponse> => commands.inboxFileAllStale(),
  linkToNote: async (
    itemId: string,
    noteId: string,
    tags?: string[],
    options?: PlainChecklistsOption
  ): Promise<LinkToNoteResponse> => {
    const { success, error } = toFileResponse(
      await commands.inboxLinkToNote(itemId, noteId, tags ?? [], options ?? null)
    )
    return success
      ? { success, linkedCount: 1, noteIds: [noteId] }
      : { success, ...(error ? { error } : {}) }
  },
  convertToNote: async (
    itemId: string,
    options?: Parameters<InboxClientAPI['convertToNote']>[1]
  ): Promise<FileResponse> =>
    toFileResponse(await commands.inboxConvertToNote(itemId, options ?? null)),
  convertToTask: async (itemId: string, input?: Parameters<InboxClientAPI['convertToTask']>[1]) =>
    withError(await commands.inboxConvertToTask(itemId, input ?? null)),
  convertToEvent: async (itemId: string, input: Parameters<InboxClientAPI['convertToEvent']>[1]) =>
    withError(await commands.inboxConvertToEvent(itemId, input)),
  convertToReminder: async (
    itemId: string,
    input: Parameters<InboxClientAPI['convertToReminder']>[1]
  ) => withError(await commands.inboxConvertToReminder(itemId, input)),
  captureLink: async (input: CaptureLinkInput): Promise<CaptureResponse> =>
    toCaptureResponse(await commands.inboxCaptureLink(input)),
  previewLink: async (url: string): Promise<LinkPreviewData> =>
    toLinkPreview(await commands.inboxPreviewLink(url)),
  retryMetadata: async (itemId: string): Promise<{ success: boolean; error?: string }> =>
    toActionResponse(await commands.inboxRetryMetadata(itemId)),
  // Electron's stubs (ipc/inbox-handlers.ts:30-36) read no field of the input: none is sent.
  capturePdf: async (_input: CapturePdfInput): Promise<CaptureResponse> =>
    toCaptureResponse(await commands.inboxCapturePdf({})),
  captureClip: async (_input: CaptureClipInput): Promise<CaptureResponse> =>
    toCaptureResponse(await commands.inboxCaptureClip({})),
  getSuggestions: async (itemId: string): Promise<SuggestionsResponse> =>
    toSuggestions((await commands.inboxGetSuggestions(itemId)).suggestions),
  trackSuggestion: (input: TrackSuggestionInput): Promise<{ success: boolean }> =>
    commands.inboxTrackSuggestion(input),
  bulkFile: (input: BulkFileInput): Promise<BulkResponse> => commands.inboxBulkFile(input),
  bulkArchive: (input: BulkArchiveInput): Promise<BulkResponse> => commands.inboxBulkArchive(input),
  bulkTag: (input: BulkTagInput): Promise<BulkResponse> => commands.inboxBulkTag(input),
  bulkSnooze: (input: BulkSnoozeInput): Promise<BulkResponse> => commands.inboxBulkSnooze(input),
  captureImage: async ({ data, ...meta }: CaptureImageInput): Promise<CaptureResponse> =>
    toCaptureResponse(
      await invokeBinary<CaptureResponseView>('inbox_capture_image', new Uint8Array(data), meta)
    ),
  captureVoice: async ({ data, ...meta }: CaptureVoiceInput): Promise<CaptureResponse> =>
    toCaptureResponse(
      await invokeBinary<CaptureResponseView>('inbox_capture_voice', new Uint8Array(data), meta)
    ),
  snooze: async (input: SnoozeInput): Promise<{ success: boolean; error?: string }> =>
    toCaptureResponse(await commands.inboxSnooze(input)),
  unsnooze: async (itemId: string): Promise<{ success: boolean; error?: string }> =>
    toCaptureResponse(await commands.inboxUnsnooze(itemId)),
  getSnoozed: async (): Promise<InboxItem[]> =>
    (await commands.inboxGetSnoozed()).map(toSnoozedItem),
  transcribeAudio: (input: TranscribeAudioInput): Promise<TranscribeAudioResponse> =>
    invokeBinary<TranscribeAudioResponse>('inbox_transcribe_audio', new Uint8Array(input.data), {
      format: input.format,
      duration: input.duration
    }),
  retryTranscription: async (itemId: string): Promise<{ success: boolean; error?: string }> => {
    const { success, error } = await commands.inboxRetryTranscription(itemId)
    return error ? { success, error } : { success }
  },
  getStats: async (): Promise<InboxStats> => toStats(await commands.inboxGetStats()),
  getPatterns: async (): Promise<CapturePattern> => toPattern(await commands.inboxGetPatterns()),
  getStaleThreshold: (): Promise<number> => commands.inboxGetStaleThreshold(),
  setStaleThreshold: (days: number): Promise<{ success: boolean }> =>
    commands.inboxSetStaleThreshold(days),
  listArchived: async (options?: ListArchivedInput): Promise<InboxListResponse> =>
    toListResponse(await commands.inboxListArchived(options ?? {})),
  getFilingHistory: async (options?: GetFilingHistoryInput): Promise<InboxFilingHistoryResponse> =>
    toFilingHistory(await commands.inboxGetFilingHistory(options ?? {})),
  getJobs: async (options?: GetJobsInput): Promise<JobsResponse> =>
    toJobs(await commands.inboxGetJobs(options ?? {}))
}

export function onInboxCaptured(callback: (event: InboxCapturedEvent) => void): () => void {
  return subscribeToEvent(events.inboxCapturedEvent, callback)
}

/** A capture's fields changed: an edit, a bulk tag, or a job that wrote metadata. */
export function onInboxUpdated(callback: (event: InboxUpdatedEvent) => void): () => void {
  return subscribeToEvent(events.inboxUpdatedEvent, callback)
}

/** A capture was archived here, or a synced delete removed it. */
export function onInboxArchived(callback: (event: InboxArchivedEvent) => void): () => void {
  return subscribeToEvent(events.inboxArchivedEvent, callback)
}

/** A capture was filed: `filedTo` and `filedAction` say where to and how. */
export function onInboxFiled(callback: (event: InboxFiledEvent) => void): () => void {
  return subscribeToEvent(events.inboxFiledEvent, callback)
}

/** A `memry://open?item=<id>` link or a clicked inbox notification asked to show `itemId`. */
export function onInboxOpenItem(callback: (itemId: string) => void): () => void {
  return subscribeToEvent(events.inboxOpenItemEvent, (event) => callback(event.itemId))
}

/** A capture was snoozed until `snoozeUntil`, the instant as the caller sent it. */
export function onInboxSnoozed(callback: (event: InboxSnoozedEvent) => void): () => void {
  return subscribeToEvent(events.inboxSnoozedEvent, callback)
}

/** The snooze scheduler brought `items` back: refresh the list, show the banner and toast. */
export function onInboxSnoozeDue(callback: (event: InboxSnoozeDueEvent) => void): () => void {
  return subscribeToEvent(events.inboxSnoozeDueEvent, callback)
}

/** The daily review nudge fired: `count` captures to review. */
export function onInboxReviewDue(callback: (event: { count: number }) => void): () => void {
  return subscribeToEvent(events.inboxReviewDueEvent, callback)
}

/** The review notification was clicked: open the inbox. */
export function onInboxReviewOpen(callback: () => void): () => void {
  return subscribeToEvent(events.inboxReviewOpenEvent, () => callback())
}

export function onInboxTranscriptionComplete(
  callback: (event: InboxTranscriptionCompleteEvent) => void
): () => void {
  return subscribeToEvent(events.inboxTranscriptionCompleteEvent, callback)
}

export function onInboxMetadataComplete(
  callback: (event: InboxMetadataCompleteEvent) => void
): () => void {
  return subscribeToEvent(events.inboxMetadataCompleteEvent, callback)
}

export function onInboxProcessingError(
  callback: (event: InboxProcessingErrorEvent) => void
): () => void {
  return subscribeToEvent(events.inboxProcessingErrorEvent, callback)
}

export function getInboxItemIcon(type: InboxItem['type']): string {
  const icons: Record<InboxItem['type'], string> = {
    link: 'Link',
    note: 'FileText',
    image: 'Image',
    voice: 'Mic',
    video: 'Video',
    clip: 'Scissors',
    pdf: 'FileText',
    social: 'Share2',
    reminder: 'Bell'
  }
  return icons[type] || 'File'
}

export function getInboxItemColor(type: InboxItem['type']): string {
  const colors: Record<InboxItem['type'], string> = {
    link: 'text-blue-500',
    note: 'text-amber-500',
    image: 'text-purple-500',
    voice: 'text-red-500',
    video: 'text-indigo-500',
    clip: 'text-green-500',
    pdf: 'text-orange-500',
    social: 'text-cyan-500',
    reminder: 'text-amber-500'
  }
  return colors[type] || 'text-muted-foreground'
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const

export function formatCompactDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date
  const day = d.getDate()
  const month = SHORT_MONTHS[d.getMonth()]
  const isCurrentYear = d.getFullYear() === new Date().getFullYear()
  return isCurrentYear ? `${day} ${month}` : `${day} ${month} ${d.getFullYear()}`
}

export function formatTimeAgo(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date
  const ms = Date.now() - d.getTime()
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes === 1) return '1 minute ago'
  if (minutes < 60) return `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours === 1) return '1 hour ago'
  if (hours < 24) return `${hours} hours ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return formatCompactDate(d)
}

export function isItemStale(createdAt: Date | string, thresholdDays: number = 7): boolean {
  const d = typeof createdAt === 'string' ? new Date(createdAt) : createdAt
  const now = new Date()
  const diffDays = (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24)
  return diffDays > thresholdDays
}
