import type {
  CaptureSource,
  InboxCaptureResponse,
  InboxFilingAction,
  InboxItem,
  InboxItemType,
  InboxProcessingStatus,
  LinkPreviewData
} from '@/lib/inbox-client'
import type {
  CaptureResponse,
  InboxActionResponse,
  InboxItemView,
  LinkPreviewView,
  SnoozedItemView,
  Value
} from '../../../generated/bindings'

export const ITEM_TYPES: readonly InboxItemType[] = [
  'link',
  'note',
  'image',
  'voice',
  'video',
  'clip',
  'pdf',
  'social',
  'reminder'
]
export const STATUSES: readonly InboxProcessingStatus[] = [
  'pending',
  'processing',
  'complete',
  'failed'
]
export const FILING_ACTIONS: readonly InboxFilingAction[] = [
  'folder',
  'note',
  'linked',
  'task',
  'event',
  'reminder'
]
export const SOURCES: readonly CaptureSource[] = [
  'quick-capture',
  'inline',
  'browser-extension',
  'api',
  'reminder'
]

export function oneOf<T extends string>(values: readonly T[], value: string | null): T | null {
  return values.find((known) => known === value) ?? null
}

export function isRecord(value: Value | null): value is { [key in string]: Value } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const date = (iso: string | null): Date | null => (iso === null ? null : new Date(iso))

/** A capture as `toInboxItem` answered it over Electron's IPC: dates as `Date`. */
export function toInboxItem(view: InboxItemView): InboxItem {
  return {
    id: view.id,
    type: oneOf(ITEM_TYPES, view.type) ?? 'note',
    title: view.title,
    content: view.content,
    createdAt: new Date(view.createdAt),
    modifiedAt: new Date(view.modifiedAt),
    filedAt: date(view.filedAt),
    filedTo: view.filedTo,
    filedAction: oneOf(FILING_ACTIONS, view.filedAction),
    snoozedUntil: date(view.snoozedUntil),
    snoozeReason: view.snoozeReason,
    viewedAt: date(view.viewedAt),
    processingStatus: oneOf(STATUSES, view.processingStatus) ?? 'complete',
    processingError: view.processingError,
    metadata: isRecord(view.metadata) ? view.metadata : null,
    attachmentPath: view.attachmentPath,
    attachmentUrl: view.attachmentUrl,
    thumbnailPath: view.thumbnailPath,
    thumbnailUrl: view.thumbnailUrl,
    transcription: view.transcription,
    transcriptionStatus: oneOf(STATUSES, view.transcriptionStatus),
    sourceUrl: view.sourceUrl,
    sourceTitle: view.sourceTitle,
    captureSource: oneOf(SOURCES, view.captureSource),
    tags: view.tags,
    isStale: view.isStale
  }
}

/** `CaptureResponse` as Electron answered it: absent fields stay absent. */
export function toCaptureResponse(view: CaptureResponse): InboxCaptureResponse {
  return {
    success: view.success,
    item: view.item ? toInboxItem(view.item) : null,
    ...(view.error != null && { error: view.error }),
    ...(view.duplicate != null && { duplicate: view.duplicate }),
    ...(view.existingItem != null && { existingItem: view.existingItem })
  }
}

/**
 * A row of `getSnoozedItems` as Electron answered it (`SnoozedItem` in `inbox/snooze.ts`), dates
 * as `Date`. The contract types the answer as `InboxItem[]`; Electron sends only these fields.
 */
export function toSnoozedItem(view: SnoozedItemView): InboxItem {
  const item = {
    id: view.id,
    type: oneOf(ITEM_TYPES, view.type) ?? 'note',
    title: view.title,
    content: view.content,
    createdAt: new Date(view.createdAt),
    snoozedUntil: new Date(view.snoozedUntil),
    snoozeReason: view.snoozeReason,
    thumbnailUrl: view.thumbnailUrl,
    sourceUrl: view.sourceUrl,
    tags: view.tags
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Electron's `SnoozedItem` under the contract's `InboxItem`, as its IPC answered
  return item as InboxItem
}

export function toActionResponse(view: InboxActionResponse): { success: boolean; error?: string } {
  return view.error != null
    ? { success: view.success, error: view.error }
    : { success: view.success }
}

export function toLinkPreview(view: LinkPreviewView): LinkPreviewData {
  return {
    title: view.title,
    domain: view.domain,
    ...(view.favicon != null && { favicon: view.favicon }),
    ...(view.image != null && { image: view.image }),
    ...(view.description != null && { description: view.description }),
    ...(view.siteName != null && { siteName: view.siteName })
  }
}
