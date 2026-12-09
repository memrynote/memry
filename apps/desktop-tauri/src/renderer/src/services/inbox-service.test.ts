import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { inboxRpc } from '@memry/rpc/inbox'
import { createMockApi } from '@tests/setup-dom'

const commands = vi.hoisted(() => ({
  inboxRetryTranscription: vi.fn(),
  inboxBulkFile: vi.fn(),
  inboxBulkArchive: vi.fn(),
  inboxBulkTag: vi.fn(),
  inboxBulkSnooze: vi.fn(),
  inboxSnooze: vi.fn(),
  inboxUnsnooze: vi.fn(),
  inboxGetSnoozed: vi.fn(),
  inboxCaptureLink: vi.fn(),
  inboxPreviewLink: vi.fn(),
  inboxRetryMetadata: vi.fn(),
  inboxCapturePdf: vi.fn(),
  inboxCaptureClip: vi.fn(),
  inboxGetSuggestions: vi.fn(),
  inboxTrackSuggestion: vi.fn(),
  inboxGetStats: vi.fn(),
  inboxGetPatterns: vi.fn(),
  inboxGetStaleThreshold: vi.fn(),
  inboxSetStaleThreshold: vi.fn(),
  inboxListArchived: vi.fn(),
  inboxGetFilingHistory: vi.fn(),
  inboxGetJobs: vi.fn(),
  inboxCaptureText: vi.fn(),
  inboxGet: vi.fn(),
  inboxList: vi.fn(),
  inboxUpdate: vi.fn(),
  inboxArchive: vi.fn(),
  inboxUnarchive: vi.fn(),
  inboxDeletePermanent: vi.fn(),
  inboxUndoFile: vi.fn(),
  inboxUndoArchive: vi.fn(),
  inboxMarkViewed: vi.fn(),
  inboxAddTag: vi.fn(),
  inboxRemoveTag: vi.fn(),
  inboxGetTags: vi.fn(),
  inboxFile: vi.fn(),
  inboxFileAllStale: vi.fn(),
  inboxLinkToNote: vi.fn()
}))
const events = vi.hoisted(() => ({
  inboxUpdatedEvent: { listen: vi.fn() },
  inboxSnoozedEvent: { listen: vi.fn() },
  inboxCapturedEvent: { listen: vi.fn() },
  inboxArchivedEvent: { listen: vi.fn() },
  inboxFiledEvent: { listen: vi.fn() },
  inboxOpenItemEvent: { listen: vi.fn() },
  inboxMetadataCompleteEvent: { listen: vi.fn() },
  inboxProcessingErrorEvent: { listen: vi.fn() },
  inboxTranscriptionCompleteEvent: { listen: vi.fn() }
}))
vi.mock('../../../generated/bindings', () => ({ commands, events }))
const invokeBinary = vi.hoisted(() => vi.fn())
vi.mock('../lib/ipc-binary', () => ({ invokeBinary }))
import {
  inboxService,
  onInboxCaptured,
  onInboxUpdated,
  onInboxArchived,
  onInboxFiled,
  onInboxOpenItem,
  onInboxSnoozed,
  onInboxTranscriptionComplete,
  onInboxMetadataComplete,
  onInboxProcessingError,
  getInboxItemIcon,
  getInboxItemColor,
  formatCompactDate,
  formatTimeAgo,
  isItemStale
} from './inbox-service'

const linkView = {
  id: 'link-1',
  type: 'link',
  title: 'example.com',
  content: null,
  createdAt: '2026-05-12T12:00:00.000Z',
  modifiedAt: '2026-05-12T12:00:00.000Z',
  filedAt: null,
  filedTo: null,
  filedAction: null,
  snoozedUntil: null,
  snoozeReason: null,
  viewedAt: null,
  archivedAt: null,
  processingStatus: 'pending',
  processingError: null,
  metadata: null,
  attachmentPath: null,
  attachmentUrl: null,
  thumbnailPath: null,
  thumbnailUrl: null,
  transcription: null,
  transcriptionStatus: null,
  sourceUrl: 'https://example.com/a',
  sourceTitle: null,
  captureSource: 'quick-capture',
  tags: ['read'],
  isStale: false
}

describe('inbox-service', () => {
  let api: any

  beforeEach(() => {
    api = createMockApi()

    api.inbox.captureText = vi.fn().mockResolvedValue({ success: true })
    api.inbox.captureLink = vi.fn().mockResolvedValue({ success: true })
    api.inbox.captureImage = vi.fn().mockResolvedValue({ success: true })
    api.inbox.file = vi.fn().mockResolvedValue({ success: true })
    api.inbox.snooze = vi.fn().mockResolvedValue({ success: true })
    api.inbox.retryMetadata = vi.fn().mockResolvedValue({ success: true })
    api.inbox.bulkFile = vi.fn().mockResolvedValue({ success: true, results: [] })
    api.inbox.bulkArchive = vi.fn().mockResolvedValue({ success: true, results: [] })
    api.inbox.bulkTag = vi.fn().mockResolvedValue({ success: true, results: [] })
    api.inbox.getStats = vi.fn()
    api.inbox.getPatterns = vi.fn()
    api.inbox.getStaleThreshold = vi.fn()
    api.inbox.setStaleThreshold = vi.fn()
    api.inbox.listArchived = vi.fn()
    api.inbox.getFilingHistory = vi.fn()
    api.inbox.getJobs = vi.fn()

    api.onInboxCaptured = vi.fn().mockReturnValue(() => {})
    api.onInboxUpdated = vi.fn().mockReturnValue(() => {})
    api.onInboxArchived = vi.fn().mockReturnValue(() => {})
    api.onInboxFiled = vi.fn().mockReturnValue(() => {})
    api.onInboxOpenItem = vi.fn().mockReturnValue(() => {})
    api.onInboxSnoozed = vi.fn().mockReturnValue(() => {})
    api.onInboxSnoozeDue = vi.fn().mockReturnValue(() => {})
    api.onInboxTranscriptionComplete = vi.fn().mockReturnValue(() => {})
    api.onInboxMetadataComplete = vi.fn().mockReturnValue(() => {})
    api.onInboxProcessingError = vi.fn().mockReturnValue(() => {})
    ;(window as Window & { api: unknown }).api = api
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends dictation audio as the raw body of inbox_transcribe_audio', async () => {
    api.inbox.transcribeAudio = vi.fn()
    invokeBinary.mockResolvedValueOnce({ success: true, text: 'Call the bank.' })
    const wav = new Uint8Array([82, 73, 70, 70]).buffer

    const result = await inboxService.transcribeAudio({ data: wav, format: 'wav', duration: 2 })

    expect(result).toEqual({ success: true, text: 'Call the bank.' })
    const [command, body, meta] = invokeBinary.mock.calls[0]
    expect(command).toBe('inbox_transcribe_audio')
    expect(Array.from(body as Uint8Array)).toEqual([82, 73, 70, 70])
    expect(meta).toEqual({ format: 'wav', duration: 2 })
    expect(api.inbox.transcribeAudio).not.toHaveBeenCalled()
  })

  it('sends a voice memo as the raw body of inbox_capture_voice', async () => {
    api.inbox.captureVoice = vi.fn()
    invokeBinary.mockResolvedValueOnce({ success: false, item: null, error: 'Empty audio data' })
    const wav = new Uint8Array([82, 73, 70, 70]).buffer

    const result = await inboxService.captureVoice({
      data: wav,
      format: 'wav',
      duration: 2,
      transcribe: true,
      tags: ['call']
    })

    expect(result).toMatchObject({ success: false, item: null, error: 'Empty audio data' })
    const [command, body, meta] = invokeBinary.mock.calls[0]
    expect(command).toBe('inbox_capture_voice')
    expect(Array.from(body as Uint8Array)).toEqual([82, 73, 70, 70])
    expect(meta).toEqual({ format: 'wav', duration: 2, transcribe: true, tags: ['call'] })
    expect(api.inbox.captureVoice).not.toHaveBeenCalled()
  })

  it('retries a transcription through inbox_retry_transcription', async () => {
    api.inbox.retryTranscription = vi.fn()
    commands.inboxRetryTranscription.mockResolvedValueOnce({
      success: false,
      error: 'Item not found'
    })

    await expect(inboxService.retryTranscription('missing')).resolves.toEqual({
      success: false,
      error: 'Item not found'
    })
    expect(commands.inboxRetryTranscription).toHaveBeenCalledWith('missing')
    expect(api.inbox.retryTranscription).not.toHaveBeenCalled()
  })

  it('serves every inbox client name without reading window.api.inbox', () => {
    Object.defineProperty(api, 'inbox', {
      get: () => {
        throw new Error('window.api.inbox was read')
      }
    })

    expect(Object.keys(inboxService).toSorted()).toEqual(Object.keys(inboxRpc.methods).toSorted())
  })

  it('links a capture into one note and answers as linkToNotes does', async () => {
    commands.inboxLinkToNote.mockResolvedValue({
      success: true,
      filedTo: 'n1',
      noteId: 'n1',
      error: null
    })

    await expect(
      inboxService.linkToNote('i1', 'n1', ['money'], { plainChecklists: true })
    ).resolves.toEqual({ success: true, linkedCount: 1, noteIds: ['n1'] })
    expect(commands.inboxLinkToNote).toHaveBeenCalledWith('i1', 'n1', ['money'], {
      plainChecklists: true
    })

    commands.inboxLinkToNote.mockResolvedValue({
      success: false,
      filedTo: null,
      error: 'Item has already been filed'
    })
    await expect(inboxService.linkToNote('i1', 'n1')).resolves.toEqual({
      success: false,
      error: 'Item has already been filed'
    })
    expect(commands.inboxLinkToNote).toHaveBeenLastCalledWith('i1', 'n1', [], null)
  })

  it('sends a pasted image as the raw body of inbox_capture_image', async () => {
    const imageView = {
      ...linkView,
      id: 'image-1',
      type: 'image',
      title: 'img',
      processingStatus: 'complete',
      sourceUrl: null,
      captureSource: 'inline'
    }
    invokeBinary.mockResolvedValueOnce({ success: true, item: imageView })
    const png = new Uint8Array([137, 80, 78, 71]).buffer

    const result = await inboxService.captureImage({
      data: png,
      filename: 'img.png',
      mimeType: 'image/png',
      source: 'inline'
    })

    expect(result.success).toBe(true)
    expect(result.item).toMatchObject({ id: 'image-1', type: 'image' })
    expect(result.item?.createdAt).toEqual(new Date('2026-05-12T12:00:00.000Z'))
    const [command, body, meta] = invokeBinary.mock.calls[0]
    expect(command).toBe('inbox_capture_image')
    expect(Array.from(body as Uint8Array)).toEqual([137, 80, 78, 71])
    expect(meta).toEqual({ filename: 'img.png', mimeType: 'image/png', source: 'inline' })
    expect(api.inbox.captureImage).not.toHaveBeenCalled()
  })

  it("answers an image capture's refusal with Electron's text", async () => {
    invokeBinary.mockResolvedValueOnce({
      success: false,
      item: null,
      error: 'File too large: 51MB exceeds limit of 50MB'
    })

    await expect(
      inboxService.captureImage({
        data: new ArrayBuffer(1),
        filename: 'big.png',
        mimeType: 'image/png'
      })
    ).resolves.toMatchObject({
      success: false,
      item: null,
      error: 'File too large: 51MB exceeds limit of 50MB'
    })
  })

  it('captures text over inbox_capture_text and answers the item with dates', async () => {
    const noteView = { ...linkView, id: 'note-1', type: 'note', content: 'Hello' }
    commands.inboxCaptureText.mockResolvedValueOnce({
      success: true,
      item: noteView,
      error: null,
      duplicate: null,
      existingItem: null
    })

    const result = await inboxService.captureText({ content: 'Hello', source: 'inline' })

    expect(commands.inboxCaptureText).toHaveBeenCalledWith({ content: 'Hello', source: 'inline' })
    expect(api.inbox.captureText).not.toHaveBeenCalled()
    expect(result).toEqual({
      success: true,
      item: {
        id: 'note-1',
        type: 'note',
        title: 'example.com',
        content: 'Hello',
        createdAt: new Date('2026-05-12T12:00:00.000Z'),
        modifiedAt: new Date('2026-05-12T12:00:00.000Z'),
        filedAt: null,
        filedTo: null,
        filedAction: null,
        snoozedUntil: null,
        snoozeReason: null,
        viewedAt: null,
        processingStatus: 'pending',
        processingError: null,
        metadata: null,
        attachmentPath: null,
        attachmentUrl: null,
        thumbnailPath: null,
        thumbnailUrl: null,
        transcription: null,
        transcriptionStatus: null,
        sourceUrl: 'https://example.com/a',
        sourceTitle: null,
        captureSource: 'quick-capture',
        tags: ['read'],
        isStale: false
      }
    })
  })

  it('answers a duplicate text capture with the existing item and no error', async () => {
    const existingItem = { id: 'note-0', title: 'Hello', createdAt: '2026-05-01T08:00:00.000Z' }
    commands.inboxCaptureText.mockResolvedValueOnce({
      success: false,
      item: null,
      error: null,
      duplicate: true,
      existingItem
    })

    await expect(inboxService.captureText({ content: 'Hello' })).resolves.toEqual({
      success: false,
      item: null,
      duplicate: true,
      existingItem
    })
  })

  it('lists inbox captures over inbox_list as Electron list items with dates', async () => {
    commands.inboxList.mockResolvedValue({
      items: [
        {
          id: 'link-1',
          type: 'link',
          title: 'example.com',
          content: null,
          createdAt: '2026-05-12T12:00:00.000Z',
          thumbnailUrl: null,
          sourceUrl: 'https://example.com/a',
          tags: ['read'],
          isStale: false,
          processingStatus: 'pending',
          transcription: null,
          transcriptionStatus: null,
          captureSource: 'quick-capture'
        }
      ],
      total: 3,
      hasMore: true
    })

    await expect(
      inboxService.list({ sortBy: 'created', sortOrder: 'desc', offset: 0, limit: 1 })
    ).resolves.toEqual({
      items: [
        {
          id: 'link-1',
          type: 'link',
          title: 'example.com',
          content: null,
          createdAt: new Date('2026-05-12T12:00:00.000Z'),
          thumbnailUrl: null,
          sourceUrl: 'https://example.com/a',
          tags: ['read'],
          isStale: false,
          processingStatus: 'pending',
          transcription: null,
          transcriptionStatus: null,
          captureSource: 'quick-capture'
        }
      ],
      total: 3,
      hasMore: true
    })
    expect(commands.inboxList).toHaveBeenCalledWith({
      sortBy: 'created',
      sortOrder: 'desc',
      offset: 0,
      limit: 1
    })

    await inboxService.list()
    expect(commands.inboxList).toHaveBeenLastCalledWith({})
    expect(api.inbox.list).not.toHaveBeenCalled()
  })

  it('gets one capture over inbox_get with dates, or null', async () => {
    commands.inboxGet.mockResolvedValueOnce({
      ...linkView,
      filedAt: '2026-05-13T08:00:00.000Z',
      filedTo: 'projects',
      filedAction: 'folder'
    })
    commands.inboxGet.mockResolvedValueOnce(null)

    const item = await inboxService.get('link-1')
    expect(item?.filedAt).toEqual(new Date('2026-05-13T08:00:00.000Z'))
    expect(item?.filedAction).toBe('folder')
    expect(item?.modifiedAt).toEqual(new Date('2026-05-12T12:00:00.000Z'))
    await expect(inboxService.get('missing')).resolves.toBeNull()
    expect(commands.inboxGet).toHaveBeenCalledWith('link-1')
    expect(api.inbox.get).not.toHaveBeenCalled()
  })

  it('answers why a capture failed, as Electron inbox:get does', async () => {
    commands.inboxGet.mockResolvedValueOnce({
      ...linkView,
      type: 'voice',
      transcriptionStatus: 'failed',
      processingError: 'Transcription failed: rate limited'
    })

    const item = await inboxService.get('voice-1')
    expect(item?.transcriptionStatus).toBe('failed')
    expect(item?.processingError).toBe('Transcription failed: rate limited')
  })

  it('updates over inbox_update and answers a refusal without an item', async () => {
    commands.inboxUpdate.mockResolvedValueOnce({
      success: true,
      item: { ...linkView, title: 'Renamed' }
    })
    commands.inboxUpdate.mockResolvedValueOnce({
      success: false,
      item: null,
      error: 'Item not found'
    })

    const updated = await inboxService.update({ id: 'link-1', title: 'Renamed' })
    expect(updated.item?.title).toBe('Renamed')
    expect(updated.item?.createdAt).toEqual(new Date('2026-05-12T12:00:00.000Z'))
    expect(updated).not.toHaveProperty('error')
    await expect(inboxService.update({ id: 'gone', content: 'x' })).resolves.toEqual({
      success: false,
      item: null,
      error: 'Item not found'
    })
    expect(commands.inboxUpdate).toHaveBeenCalledWith({ id: 'link-1', title: 'Renamed' })
    expect(api.inbox.update).not.toHaveBeenCalled()
  })

  it.each([
    ['archive', 'inboxArchive'],
    ['unarchive', 'inboxUnarchive'],
    ['deletePermanent', 'inboxDeletePermanent'],
    ['undoFile', 'inboxUndoFile'],
    ['undoArchive', 'inboxUndoArchive'],
    ['markViewed', 'inboxMarkViewed']
  ] as const)('sends %s over %s with Electron { success, error? }', async (name, command) => {
    commands[command].mockResolvedValueOnce({ success: true, error: null })
    commands[command].mockResolvedValueOnce({ success: false, error: 'Item not found' })

    await expect(inboxService[name]('item-1')).resolves.toEqual({ success: true })
    await expect(inboxService[name]('gone')).resolves.toEqual({
      success: false,
      error: 'Item not found'
    })
    expect(commands[command]).toHaveBeenCalledWith('item-1')
    expect(api.inbox[name]).not.toHaveBeenCalled()
  })

  it.each([
    ['addTag', 'inboxAddTag'],
    ['removeTag', 'inboxRemoveTag']
  ] as const)('sends %s over %s with Electron { success, error? }', async (name, command) => {
    commands[command].mockResolvedValueOnce({ success: true, error: null })

    await expect(inboxService[name]('item-1', 'read')).resolves.toEqual({ success: true })
    expect(commands[command]).toHaveBeenCalledWith('item-1', 'read')
    expect(api.inbox[name]).not.toHaveBeenCalled()
  })

  it('reads tag counts over inbox_get_tags', async () => {
    commands.inboxGetTags.mockResolvedValueOnce([{ tag: 'read', count: 2 }])

    await expect(inboxService.getTags()).resolves.toEqual([{ tag: 'read', count: 2 }])
    expect(api.inbox.getTags).not.toHaveBeenCalled()
  })

  it("files over inbox_file in Electron's FileResponse shape", async () => {
    commands.inboxFile.mockResolvedValueOnce({ success: true, filedTo: 'projects', error: null })
    commands.inboxFile.mockResolvedValueOnce({
      success: true,
      filedTo: 'Roadmap.md',
      noteId: 'n-1'
    })
    commands.inboxFile.mockResolvedValueOnce({
      success: false,
      filedTo: null,
      error: 'Item not found'
    })
    commands.inboxFile.mockResolvedValueOnce({
      success: true,
      filedTo: 'n-1',
      noteId: 'n-1',
      fellBackToLink: true
    })
    const input = { itemId: 'item-1', destination: { type: 'folder' as const, path: 'projects' } }

    await expect(inboxService.file(input)).resolves.toEqual({
      success: true,
      filedTo: 'projects'
    })
    await expect(inboxService.file(input)).resolves.toEqual({
      success: true,
      filedTo: 'Roadmap.md',
      noteId: 'n-1'
    })
    await expect(inboxService.file(input)).resolves.toEqual({
      success: false,
      filedTo: null,
      error: 'Item not found'
    })
    // An image whose embed the attachment store refused, filed as a link instead.
    await expect(inboxService.file(input)).resolves.toEqual({
      success: true,
      filedTo: 'n-1',
      noteId: 'n-1',
      fellBackToLink: true
    })
    expect(commands.inboxFile).toHaveBeenCalledWith(input)
    expect(api.inbox.file).not.toHaveBeenCalled()
  })

  it('files every stale capture over inbox_file_all_stale', async () => {
    const answer = { success: true, processedCount: 2, errors: [] }
    commands.inboxFileAllStale.mockResolvedValueOnce(answer)

    await expect(inboxService.fileAllStale()).resolves.toEqual(answer)
    expect(api.inbox.fileAllStale).not.toHaveBeenCalled()
  })

  it('snoozes and unsnoozes over the generated commands with Electron answers', async () => {
    const snoozedView = { ...linkView, snoozedUntil: '2026-05-12T12:00:00.000Z' }
    commands.inboxSnooze.mockResolvedValueOnce({ success: true, item: snoozedView })
    commands.inboxUnsnooze.mockResolvedValueOnce({
      success: false,
      item: null,
      error: 'Item is not snoozed'
    })

    const snoozed = await inboxService.snooze({
      itemId: 'item-2',
      snoozeUntil: '2026-05-12T12:00:00.000Z',
      reason: 'later'
    })
    expect(snoozed.success).toBe(true)
    expect(commands.inboxSnooze).toHaveBeenCalledWith({
      itemId: 'item-2',
      snoozeUntil: '2026-05-12T12:00:00.000Z',
      reason: 'later'
    })
    await expect(inboxService.unsnooze('item-2')).resolves.toMatchObject({
      success: false,
      error: 'Item is not snoozed'
    })
    expect(commands.inboxUnsnooze).toHaveBeenCalledWith('item-2')
    expect(api.inbox.snooze).not.toHaveBeenCalled()
  })

  it('lists snoozed captures as Electron SnoozedItem rows with dates', async () => {
    commands.inboxGetSnoozed.mockResolvedValueOnce([
      {
        id: 'item-3',
        type: 'link',
        title: 'Later',
        content: null,
        createdAt: '2026-05-01T08:00:00.000Z',
        snoozedUntil: '2026-05-12T12:00:00.000Z',
        snoozeReason: 'later',
        thumbnailUrl: null,
        sourceUrl: 'https://example.com',
        tags: ['read']
      }
    ])

    await expect(inboxService.getSnoozed()).resolves.toEqual([
      {
        id: 'item-3',
        type: 'link',
        title: 'Later',
        content: null,
        createdAt: new Date('2026-05-01T08:00:00.000Z'),
        snoozedUntil: new Date('2026-05-12T12:00:00.000Z'),
        snoozeReason: 'later',
        thumbnailUrl: null,
        sourceUrl: 'https://example.com',
        tags: ['read']
      }
    ])
  })

  it('captures a link over inbox_capture_link and answers the item with dates', async () => {
    commands.inboxCaptureLink.mockResolvedValueOnce({ success: true, item: linkView })

    const result = await inboxService.captureLink({
      url: 'https://example.com/a',
      force: true,
      source: 'quick-capture'
    })

    expect(commands.inboxCaptureLink).toHaveBeenCalledWith({
      url: 'https://example.com/a',
      force: true,
      source: 'quick-capture'
    })
    expect(api.inbox.captureLink).not.toHaveBeenCalled()
    expect(result.success).toBe(true)
    expect(result.item?.id).toBe('link-1')
    expect(result.item?.type).toBe('link')
    expect(result.item?.processingStatus).toBe('pending')
    expect(result.item?.createdAt).toEqual(new Date('2026-05-12T12:00:00.000Z'))
    expect(result.item?.tags).toEqual(['read'])
    expect(result).not.toHaveProperty('error')
  })

  it('answers a refused link capture with its error and no item', async () => {
    commands.inboxCaptureLink.mockResolvedValueOnce({
      success: false,
      item: null,
      error: 'that is not a web address',
      duplicate: null
    })

    await expect(inboxService.captureLink({ url: 'nope' })).resolves.toEqual({
      success: false,
      item: null,
      error: 'that is not a web address'
    })
  })

  it('previews a link over inbox_preview_link without empty fields', async () => {
    commands.inboxPreviewLink.mockResolvedValueOnce({
      title: 'Example',
      domain: 'example.com',
      favicon: null,
      image: 'https://example.com/og.png',
      description: null,
      siteName: null
    })

    await expect(inboxService.previewLink('https://example.com')).resolves.toEqual({
      title: 'Example',
      domain: 'example.com',
      image: 'https://example.com/og.png'
    })
    expect(commands.inboxPreviewLink).toHaveBeenCalledWith('https://example.com')
  })

  it('retries metadata over inbox_retry_metadata', async () => {
    commands.inboxRetryMetadata
      .mockResolvedValueOnce({ success: true, error: null })
      .mockResolvedValueOnce({ success: false, error: 'Item is not a link' })

    await expect(inboxService.retryMetadata('item-3')).resolves.toEqual({ success: true })
    await expect(inboxService.retryMetadata('note-1')).resolves.toEqual({
      success: false,
      error: 'Item is not a link'
    })
    expect(commands.inboxRetryMetadata).toHaveBeenCalledWith('item-3')
    expect(api.inbox.retryMetadata).not.toHaveBeenCalled()
  })

  it("answers pdf and clip captures as Electron's stubs do", async () => {
    const stub = { success: false, item: null, error: 'Not implemented yet' }
    commands.inboxCapturePdf.mockResolvedValueOnce(stub)
    commands.inboxCaptureClip.mockResolvedValueOnce(stub)

    await expect(
      inboxService.capturePdf({ data: new ArrayBuffer(4), filename: 'a.pdf' })
    ).resolves.toEqual(stub)
    await expect(
      inboxService.captureClip({
        html: '<p>x</p>',
        text: 'x',
        sourceUrl: 'https://e.com',
        sourceTitle: 'E'
      })
    ).resolves.toEqual(stub)
    expect(commands.inboxCapturePdf).toHaveBeenCalled()
    expect(commands.inboxCaptureClip).toHaveBeenCalled()
  })

  it.each([
    ['captured', onInboxCaptured, events.inboxCapturedEvent, 'onInboxCaptured'],
    ['snoozed', onInboxSnoozed, events.inboxSnoozedEvent, 'onInboxSnoozed'],
    [
      'metadata complete',
      onInboxMetadataComplete,
      events.inboxMetadataCompleteEvent,
      'onInboxMetadataComplete'
    ],
    [
      'processing error',
      onInboxProcessingError,
      events.inboxProcessingErrorEvent,
      'onInboxProcessingError'
    ]
  ] as const)(
    'delivers inbox %s events from the Rust event',
    (_name, subscribe, event, preload) => {
      let deliver: (event: { payload: unknown }) => void = () => undefined
      event.listen.mockImplementationOnce((handler: (event: { payload: unknown }) => void) => {
        deliver = handler
        return Promise.resolve(vi.fn())
      })
      const callback = vi.fn()

      const unsubscribe = (subscribe as (cb: (payload: unknown) => void) => () => void)(callback)
      deliver({ payload: { id: 'item-1' } })

      expect(callback).toHaveBeenCalledWith({ id: 'item-1' })
      expect(api[preload]).not.toHaveBeenCalled()
      unsubscribe()
    }
  )

  it('sends bulk file, tag and snooze over the generated inbox commands', async () => {
    const response = { success: true, processedCount: 1, errors: [] }
    commands.inboxBulkFile.mockResolvedValueOnce(response)
    commands.inboxBulkTag.mockResolvedValueOnce({
      success: false,
      processedCount: 0,
      errors: [{ itemId: 'item-4', error: 'Item not found' }]
    })
    commands.inboxBulkSnooze.mockResolvedValueOnce(response)

    await expect(
      inboxService.bulkFile({
        itemIds: ['item-1'],
        destination: { type: 'folder', path: 'Filed' },
        tags: ['work']
      })
    ).resolves.toEqual(response)
    expect(commands.inboxBulkFile).toHaveBeenCalledWith({
      itemIds: ['item-1'],
      destination: { type: 'folder', path: 'Filed' },
      tags: ['work']
    })

    await expect(inboxService.bulkTag({ itemIds: ['item-4'], tags: ['tag'] })).resolves.toEqual({
      success: false,
      processedCount: 0,
      errors: [{ itemId: 'item-4', error: 'Item not found' }]
    })
    expect(commands.inboxBulkTag).toHaveBeenCalledWith({ itemIds: ['item-4'], tags: ['tag'] })

    await expect(
      inboxService.bulkSnooze({ itemIds: ['item-5'], snoozeUntil: '2026-05-12T12:00:00.000Z' })
    ).resolves.toEqual(response)
    expect(commands.inboxBulkSnooze).toHaveBeenCalledWith({
      itemIds: ['item-5'],
      snoozeUntil: '2026-05-12T12:00:00.000Z'
    })

    expect(api.inbox.bulkFile).not.toHaveBeenCalled()
    expect(api.inbox.bulkTag).not.toHaveBeenCalled()
  })

  it('sends bulk archive over inbox_bulk_archive', async () => {
    const response = {
      success: false,
      processedCount: 1,
      errors: [{ itemId: 'item-3', error: 'Item not found' }]
    }
    commands.inboxBulkArchive.mockResolvedValueOnce(response)

    await expect(inboxService.bulkArchive({ itemIds: ['item-2', 'item-3'] })).resolves.toEqual(
      response
    )
    expect(commands.inboxBulkArchive).toHaveBeenCalledWith({ itemIds: ['item-2', 'item-3'] })
    expect(api.inbox.bulkArchive).not.toHaveBeenCalled()

    commands.inboxBulkArchive.mockRejectedValueOnce(new Error('vault locked'))
    await expect(inboxService.bulkArchive({ itemIds: ['item-2'] })).rejects.toThrow('vault locked')
  })

  it("answers filing suggestions in Electron's FilingSuggestion shape", async () => {
    commands.inboxGetSuggestions.mockResolvedValueOnce({
      suggestions: [
        {
          destination: { type: 'folder', path: 'Projects' },
          confidence: 0.8,
          reason: 'Folder name matches "Projects"',
          suggestedTags: []
        },
        {
          destination: { type: 'linked', path: 'Elsewhere' },
          confidence: 0.6,
          reason: 'an action no build writes',
          suggestedTags: []
        },
        {
          destination: { type: 'note', noteId: 'n1', noteTitle: 'roadmap' },
          confidence: 1,
          reason: 'Similar content (100% match)',
          suggestedTags: [],
          suggestedNote: { id: 'n1', title: 'roadmap', snippet: 'Roadmap', emoji: null }
        }
      ]
    })

    await expect(inboxService.getSuggestions('item-1')).resolves.toEqual({
      suggestions: [
        {
          destination: { type: 'folder', path: 'Projects' },
          confidence: 0.8,
          reason: 'Folder name matches "Projects"',
          suggestedTags: []
        },
        {
          destination: { type: 'note', noteId: 'n1', noteTitle: 'roadmap' },
          confidence: 1,
          reason: 'Similar content (100% match)',
          suggestedTags: [],
          suggestedNote: { id: 'n1', title: 'roadmap', snippet: 'Roadmap', emoji: null }
        }
      ]
    })
    expect(commands.inboxGetSuggestions).toHaveBeenCalledWith('item-1')
    expect(api.inbox.getSuggestions).not.toHaveBeenCalled()
  })

  it('sends suggestion feedback over inbox_track_suggestion', async () => {
    commands.inboxTrackSuggestion.mockResolvedValueOnce({ success: true })
    const input = {
      itemId: 'item-1',
      itemType: 'note',
      suggestedTo: 'Projects',
      actualTo: 'Archive',
      confidence: 0.8,
      suggestedTags: [],
      actualTags: ['work']
    }

    await expect(inboxService.trackSuggestion(input)).resolves.toEqual({ success: true })
    expect(commands.inboxTrackSuggestion).toHaveBeenCalledWith(input)
    expect(api.inbox.trackSuggestion).not.toHaveBeenCalled()
  })

  it('rejects a bulk call when its command rejects', async () => {
    commands.inboxBulkFile.mockRejectedValueOnce(new Error('vault locked'))
    await expect(
      inboxService.bulkFile({ itemIds: ['item-1'], destination: { type: 'folder', path: '' } })
    ).rejects.toThrow('vault locked')
  })

  it("answers stats over inbox_get_stats in Electron's InboxStats shape", async () => {
    const stats = {
      totalItems: 3,
      itemsByType: { link: 2, note: 1, image: 0, voice: 0, clip: 0, pdf: 0, social: 0 },
      staleCount: 1,
      snoozedCount: 1,
      processedToday: 2,
      capturedToday: 3,
      avgTimeToProcess: 42,
      capturedThisWeek: 7,
      processedThisWeek: 2,
      captureProcessRatio: 3.5,
      ageDistribution: { fresh: 1, aging: 1, stale: 1 },
      oldestItemDays: 9,
      currentStreak: 4
    }
    commands.inboxGetStats.mockResolvedValueOnce(stats)

    await expect(inboxService.getStats()).resolves.toEqual(stats)
    expect(commands.inboxGetStats).toHaveBeenCalledWith()
    expect(api.inbox.getStats).not.toHaveBeenCalled()
  })

  it("answers capture patterns over inbox_get_patterns in Electron's CapturePattern shape", async () => {
    const pattern = {
      timeHeatmap: Array.from({ length: 24 }, (_, hour) => [hour, 0, 0, 0, 0, 0, 0]),
      typeDistribution: [{ type: 'link', count: 3, percentage: 75, trend: 'stable' }],
      topDomains: [{ domain: 'example.com', count: 2 }],
      topTags: [{ tag: 'read', count: 1 }]
    }
    commands.inboxGetPatterns.mockResolvedValueOnce(pattern)

    await expect(inboxService.getPatterns()).resolves.toEqual(pattern)
    expect(commands.inboxGetPatterns).toHaveBeenCalledWith()
    expect(api.inbox.getPatterns).not.toHaveBeenCalled()
  })

  it('reads and writes the stale threshold over its generated commands', async () => {
    commands.inboxGetStaleThreshold.mockResolvedValueOnce(14)
    commands.inboxSetStaleThreshold.mockResolvedValueOnce({ success: true })

    await expect(inboxService.getStaleThreshold()).resolves.toBe(14)
    await expect(inboxService.setStaleThreshold(30)).resolves.toEqual({ success: true })
    expect(commands.inboxGetStaleThreshold).toHaveBeenCalledWith()
    expect(commands.inboxSetStaleThreshold).toHaveBeenCalledWith(30)
    expect(api.inbox.getStaleThreshold).not.toHaveBeenCalled()
    expect(api.inbox.setStaleThreshold).not.toHaveBeenCalled()
  })

  it('lists archived captures over inbox_list_archived as Electron list items with dates', async () => {
    commands.inboxListArchived.mockResolvedValue({
      items: [
        {
          id: 'voice-1',
          type: 'voice',
          title: 'Memo',
          content: null,
          createdAt: '2026-05-01T08:00:00.000Z',
          thumbnailUrl: null,
          sourceUrl: null,
          tags: ['call'],
          isStale: true,
          processingStatus: 'complete',
          duration: 12,
          transcription: 'Call the bank.',
          transcriptionStatus: 'complete',
          viewedAt: '2026-05-02T09:00:00.000Z',
          captureSource: 'quick-capture'
        },
        {
          id: 'rem-1',
          type: 'reminder',
          title: 'Review',
          content: null,
          createdAt: '2026-05-03T08:00:00.000Z',
          thumbnailUrl: null,
          sourceUrl: null,
          tags: [],
          isStale: false,
          processingStatus: 'complete',
          transcription: null,
          transcriptionStatus: null,
          snoozedUntil: '2026-05-04T08:00:00.000Z',
          snoozeReason: 'later',
          captureSource: null,
          metadata: { reminderId: 'r-1', targetType: 'note', targetId: 'n-1' }
        }
      ],
      total: 7,
      hasMore: true
    })

    await expect(
      inboxService.listArchived({ search: 'memo', limit: 2, offset: 0 })
    ).resolves.toEqual({
      items: [
        {
          id: 'voice-1',
          type: 'voice',
          title: 'Memo',
          content: null,
          createdAt: new Date('2026-05-01T08:00:00.000Z'),
          thumbnailUrl: null,
          sourceUrl: null,
          tags: ['call'],
          isStale: true,
          processingStatus: 'complete',
          duration: 12,
          transcription: 'Call the bank.',
          transcriptionStatus: 'complete',
          viewedAt: new Date('2026-05-02T09:00:00.000Z'),
          captureSource: 'quick-capture'
        },
        {
          id: 'rem-1',
          type: 'reminder',
          title: 'Review',
          content: null,
          createdAt: new Date('2026-05-03T08:00:00.000Z'),
          thumbnailUrl: null,
          sourceUrl: null,
          tags: [],
          isStale: false,
          processingStatus: 'complete',
          transcription: null,
          transcriptionStatus: null,
          snoozedUntil: new Date('2026-05-04T08:00:00.000Z'),
          snoozeReason: 'later',
          captureSource: null,
          metadata: { reminderId: 'r-1', targetType: 'note', targetId: 'n-1' }
        }
      ],
      total: 7,
      hasMore: true
    })
    expect(commands.inboxListArchived).toHaveBeenCalledWith({ search: 'memo', limit: 2, offset: 0 })

    await inboxService.listArchived()
    expect(commands.inboxListArchived).toHaveBeenLastCalledWith({})
    expect(api.inbox.listArchived).not.toHaveBeenCalled()
  })

  it('answers filing history over inbox_get_filing_history with filedAt as a Date', async () => {
    commands.inboxGetFilingHistory.mockResolvedValue({
      entries: [
        {
          id: 'item-1',
          itemId: 'item-1',
          itemType: 'link',
          itemTitle: 'Example',
          filedTo: 'projects',
          filedAction: 'folder',
          filedAt: '2026-05-05T10:00:00.000Z',
          tags: ['read']
        }
      ]
    })

    await expect(inboxService.getFilingHistory({ limit: 5 })).resolves.toEqual({
      entries: [
        {
          id: 'item-1',
          itemId: 'item-1',
          itemType: 'link',
          itemTitle: 'Example',
          filedTo: 'projects',
          filedAction: 'folder',
          filedAt: new Date('2026-05-05T10:00:00.000Z'),
          tags: ['read']
        }
      ]
    })
    expect(commands.inboxGetFilingHistory).toHaveBeenCalledWith({ limit: 5 })

    await inboxService.getFilingHistory()
    expect(commands.inboxGetFilingHistory).toHaveBeenLastCalledWith({})
    expect(api.inbox.getFilingHistory).not.toHaveBeenCalled()
  })

  it("answers jobs over inbox_get_jobs in Electron's InboxJob shape with dates", async () => {
    commands.inboxGetJobs.mockResolvedValue({
      jobs: [
        {
          id: 'job-1',
          itemId: 'item-1',
          type: 'metadata-scrape',
          status: 'running',
          runAt: '2026-05-05T10:00:00.000Z',
          attempts: 1,
          maxAttempts: 3,
          payload: null,
          result: null,
          lastError: null,
          startedAt: '2026-05-05T10:00:01.000Z',
          completedAt: null,
          createdAt: '2026-05-05T09:59:00.000Z',
          updatedAt: '2026-05-05T10:00:01.000Z'
        }
      ]
    })

    await expect(inboxService.getJobs({ itemIds: ['item-1'] })).resolves.toEqual({
      jobs: [
        {
          id: 'job-1',
          itemId: 'item-1',
          type: 'metadata-scrape',
          status: 'running',
          runAt: new Date('2026-05-05T10:00:00.000Z'),
          attempts: 1,
          maxAttempts: 3,
          payload: null,
          result: null,
          lastError: null,
          startedAt: new Date('2026-05-05T10:00:01.000Z'),
          completedAt: null,
          createdAt: new Date('2026-05-05T09:59:00.000Z'),
          updatedAt: new Date('2026-05-05T10:00:01.000Z')
        }
      ]
    })
    expect(commands.inboxGetJobs).toHaveBeenCalledWith({ itemIds: ['item-1'] })

    await inboxService.getJobs()
    expect(commands.inboxGetJobs).toHaveBeenLastCalledWith({})
    expect(api.inbox.getJobs).not.toHaveBeenCalled()
  })

  it.each([
    ['archived', onInboxArchived, events.inboxArchivedEvent, 'onInboxArchived', { id: 'item-1' }],
    [
      'filed',
      onInboxFiled,
      events.inboxFiledEvent,
      'onInboxFiled',
      { id: 'item-1', filedTo: 'Projects/Q4', filedAction: 'folder' }
    ]
  ] as const)(
    'delivers inbox %s events from the Rust event until unsubscribed',
    async (_name, subscribe, event, preload, payload) => {
      const unlisten = vi.fn()
      let deliver: (event: { payload: unknown }) => void = () => undefined
      event.listen.mockImplementationOnce((handler: (event: { payload: unknown }) => void) => {
        deliver = handler
        return Promise.resolve(unlisten)
      })
      const callback = vi.fn()

      const unsubscribe = (subscribe as (cb: (payload: unknown) => void) => () => void)(callback)
      deliver({ payload })
      expect(callback).toHaveBeenCalledWith(payload)
      expect(api[preload]).not.toHaveBeenCalled()

      unsubscribe()
      deliver({ payload: { id: 'item-2' } })
      expect(callback).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(unlisten).toHaveBeenCalled())
    }
  )

  it('delivers the item id of inbox-open-item-event until unsubscribed', async () => {
    const unlisten = vi.fn()
    let deliver: (event: { payload: unknown }) => void = () => undefined
    events.inboxOpenItemEvent.listen.mockImplementationOnce(
      (handler: (event: { payload: unknown }) => void) => {
        deliver = handler
        return Promise.resolve(unlisten)
      }
    )
    const callback = vi.fn()

    const unsubscribe = onInboxOpenItem(callback)
    deliver({ payload: { itemId: 'item-1' } })
    expect(callback).toHaveBeenCalledWith('item-1')
    expect(api.onInboxOpenItem).not.toHaveBeenCalled()

    unsubscribe()
    deliver({ payload: { itemId: 'item-2' } })
    expect(callback).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalled())
  })

  it('delivers inbox-transcription-complete-event payloads', () => {
    let deliver: (event: { payload: unknown }) => void = () => undefined
    events.inboxTranscriptionCompleteEvent.listen.mockImplementationOnce(
      (handler: (event: { payload: unknown }) => void) => {
        deliver = handler
        return Promise.resolve(vi.fn())
      }
    )
    const callback = vi.fn()

    onInboxTranscriptionComplete(callback)
    deliver({ payload: { id: 'memo-1', transcription: 'Call the bank.' } })

    expect(callback).toHaveBeenCalledWith({ id: 'memo-1', transcription: 'Call the bank.' })
    expect(api.onInboxTranscriptionComplete).not.toHaveBeenCalled()
  })

  it('delivers inbox-updated-event payloads until unsubscribed', async () => {
    const unlisten = vi.fn()
    let deliver: (event: { payload: unknown }) => void = () => undefined
    events.inboxUpdatedEvent.listen.mockImplementationOnce(
      (handler: (event: { payload: unknown }) => void) => {
        deliver = handler
        return Promise.resolve(unlisten)
      }
    )
    const callback = vi.fn()

    const unsubscribe = onInboxUpdated(callback)
    const payload = { id: 'item-1', changes: { title: 'Renamed' } }
    deliver({ payload })
    expect(callback).toHaveBeenCalledWith(payload)
    expect(api.onInboxUpdated).not.toHaveBeenCalled()

    unsubscribe()
    deliver({ payload: { id: 'item-2', changes: {} } })
    expect(callback).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalled())
  })

  it('returns expected utility outputs', () => {
    expect(getInboxItemIcon('link')).toBe('Link')
    expect(getInboxItemIcon('note')).toBe('FileText')
    expect(getInboxItemIcon('image')).toBe('Image')
    expect(getInboxItemIcon('voice')).toBe('Mic')
    expect(getInboxItemIcon('video')).toBe('Video')
    expect(getInboxItemIcon('clip')).toBe('Scissors')
    expect(getInboxItemIcon('pdf')).toBe('FileText')
    expect(getInboxItemIcon('social')).toBe('Share2')
    expect(getInboxItemIcon('reminder')).toBe('Bell')
    expect(getInboxItemIcon('unknown' as never)).toBe('File')

    expect(getInboxItemColor('image')).toBe('text-purple-500')
    expect(getInboxItemColor('link')).toBe('text-blue-500')
    expect(getInboxItemColor('note')).toBe('text-amber-500')
    expect(getInboxItemColor('voice')).toBe('text-red-500')
    expect(getInboxItemColor('video')).toBe('text-indigo-500')
    expect(getInboxItemColor('clip')).toBe('text-green-500')
    expect(getInboxItemColor('pdf')).toBe('text-orange-500')
    expect(getInboxItemColor('social')).toBe('text-cyan-500')
    expect(getInboxItemColor('reminder')).toBe('text-amber-500')
    expect(getInboxItemColor('unknown' as never)).toBe('text-muted-foreground')

    expect(formatCompactDate('2024-07-04T12:00:00Z')).toBe('4 Jul 2024')
    const currentYear = new Date().getFullYear()
    expect(formatCompactDate(`${currentYear}-03-15T12:00:00Z`)).toBe('15 Mar')

    const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const recentDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
    expect(isItemStale(oldDate, 7)).toBe(true)
    expect(isItemStale(recentDate, 7)).toBe(false)
  })

  it('formats relative inbox times', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-12T12:00:00.000Z'))

    expect(formatTimeAgo('2026-05-12T11:59:30.000Z')).toBe('just now')
    expect(formatTimeAgo('2026-05-12T11:59:00.000Z')).toBe('1 minute ago')
    expect(formatTimeAgo('2026-05-12T11:45:00.000Z')).toBe('15 minutes ago')
    expect(formatTimeAgo('2026-05-12T11:00:00.000Z')).toBe('1 hour ago')
    expect(formatTimeAgo('2026-05-12T09:00:00.000Z')).toBe('3 hours ago')
    expect(formatTimeAgo('2026-05-11T12:00:00.000Z')).toBe('yesterday')
    expect(formatTimeAgo('2026-05-09T12:00:00.000Z')).toBe('3 days ago')
    expect(formatTimeAgo('2026-05-01T12:00:00.000Z')).toBe('1 May')
    expect(formatTimeAgo(new Date('2025-05-01T12:00:00.000Z'))).toBe('1 May 2025')
  })
})
