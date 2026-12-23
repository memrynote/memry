import { describe, expect, it, vi } from 'vitest'
import { events } from '../../../generated/bindings'
import {
  onAttachmentMaterialized,
  onAttachmentUploadFailed,
  onDownloadProgress,
  onUploadProgress
} from './attachment-events'

describe('attachment events', () => {
  it('delivers materialization and failure to their own subscribers', () => {
    const materialized = vi.fn()
    const failed = vi.fn()
    const stopMaterialized = onAttachmentMaterialized(materialized)
    const stopFailed = onAttachmentUploadFailed(failed)
    const [[arrive]] = vi.mocked(events.syncAttachmentMaterializedEvent.listen).mock.calls
    const [[fail]] = vi.mocked(events.syncAttachmentUploadFailedEvent.listen).mock.calls

    arrive({ event: 'sync-attachment-materialized-event', id: 1, payload: { noteId: 'n1' } })
    const failure = {
      noteId: 'n1',
      diskPath: '/v/attachments/n1',
      error: 'not found',
      direction: 'download'
    } as const
    fail({ event: 'sync-attachment-upload-failed-event', id: 2, payload: failure })
    stopMaterialized()
    stopFailed()

    expect(materialized).toHaveBeenCalledWith({ noteId: 'n1' })
    expect(failed).toHaveBeenCalledWith(failure)
  })

  it('delivers upload and download progress to their own subscribers', () => {
    const uploaded = vi.fn()
    const downloaded = vi.fn()
    const stopUpload = onUploadProgress(uploaded)
    const stopDownload = onDownloadProgress(downloaded)
    const [[upload]] = vi.mocked(events.syncUploadProgressEvent.listen).mock.calls
    const [[download]] = vi.mocked(events.syncDownloadProgressEvent.listen).mock.calls

    const sent = { attachmentId: 'a1', sessionId: '', progress: 33, status: 'encrypting' } as const
    const received = { attachmentId: 'a2', progress: 100, status: 'completed' } as const
    upload({ event: 'sync-upload-progress-event', id: 3, payload: sent })
    download({ event: 'sync-download-progress-event', id: 4, payload: received })
    stopUpload()
    stopDownload()

    expect(uploaded).toHaveBeenCalledWith(sent)
    expect(downloaded).toHaveBeenCalledWith(received)
  })
})
