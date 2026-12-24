import type {
  AttachmentMaterializedEvent,
  DownloadProgressEvent,
  UploadProgressEvent
} from '@memry/contracts/ipc-events'
import { events, type SyncAttachmentUploadFailedEvent } from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'

/**
 * `sync:attachment-materialized`: a download of the note's attachment landed, so an open note
 * resolves its attachments again.
 */
export function onAttachmentMaterialized(
  callback: (event: AttachmentMaterializedEvent) => void
): () => void {
  return subscribeToEvent(events.syncAttachmentMaterializedEvent, callback)
}

/**
 * `sync:attachment-upload-failed`: an attachment of the note failed to download or will not
 * upload, as `direction` says. Rust sends `errorCategory` only for a file over the plan
 * (`file_too_large`).
 */
export function onAttachmentUploadFailed(
  callback: (event: SyncAttachmentUploadFailedEvent) => void
): () => void {
  return subscribeToEvent(events.syncAttachmentUploadFailedEvent, callback)
}

/**
 * `sync:upload-progress`: an attachment upload moved on, once per phase and whole percent of its
 * chunks, then `completed` or `failed`.
 */
export function onUploadProgress(callback: (event: UploadProgressEvent) => void): () => void {
  return subscribeToEvent(events.syncUploadProgressEvent, callback)
}

/** `sync:download-progress`: a download a user waits on moved on, as `onUploadProgress`. */
export function onDownloadProgress(callback: (event: DownloadProgressEvent) => void): () => void {
  return subscribeToEvent(events.syncDownloadProgressEvent, callback)
}
