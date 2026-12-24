import { describe, it, expect, beforeEach, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  commands: {
    importReadwiseStatus: vi.fn(),
    importReadwiseConnect: vi.fn(),
    importReadwiseTakeOver: vi.fn(),
    importReadwisePreview: vi.fn(),
    importReadwiseDisconnect: vi.fn(),
    importReadwiseSyncNow: vi.fn(),
    importReadwiseSetOptions: vi.fn(),
    importReadwiseCancel: vi.fn(),
    importReadwiseAckErrorToast: vi.fn(),
    importReadwiseReimportBook: vi.fn(),
    importReadwiseRefreshBook: vi.fn(),
    importReadwiseListDeleted: vi.fn(),
    importReadwiseRestoreBook: vi.fn()
  },
  listen: vi.fn()
}))

vi.mock('../../../generated/bindings', () => ({
  commands: mocks.commands,
  events: { importReadwiseStatusChangedEvent: { listen: mocks.listen } }
}))

import { onReadwiseStatusChanged, readwiseService } from './readwise-service'

describe('readwise-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('answers the status and a connect as the status itself', async () => {
    const status = { connected: true, hasImported: false }
    mocks.commands.importReadwiseStatus.mockResolvedValue(status)
    mocks.commands.importReadwiseConnect.mockResolvedValue(status)

    await expect(readwiseService.status()).resolves.toBe(status)
    await expect(readwiseService.connect({ token: 'pasted' })).resolves.toBe(status)
    expect(mocks.commands.importReadwiseConnect).toHaveBeenCalledWith('pasted')
  })

  it('takes Readwise over with the pasted token and answers the status or the sentence', async () => {
    const status = { connected: true, thisDevicePulls: true }
    mocks.commands.importReadwiseTakeOver.mockResolvedValueOnce(status)
    await expect(readwiseService.takeOver({ token: 'pasted' })).resolves.toBe(status)
    expect(mocks.commands.importReadwiseTakeOver).toHaveBeenCalledWith('pasted')

    mocks.commands.importReadwiseTakeOver.mockRejectedValueOnce({
      kind: 'internal',
      code: 'readwise_take_over_failed',
      message: 'Turn on sync to move Readwise between devices.'
    })
    await expect(readwiseService.takeOver({ token: 'pasted' })).resolves.toEqual({
      success: false,
      error: 'Turn on sync to move Readwise between devices.'
    })
  })

  it("answers a failure in Electron's envelope with the command's sentence", async () => {
    mocks.commands.importReadwiseSyncNow.mockRejectedValue({
      kind: 'internal',
      code: 'readwise_sync_failed',
      message: 'Readwise syncs on Laptop.'
    })
    mocks.commands.importReadwiseDisconnect.mockResolvedValue(null)

    await expect(readwiseService.syncNow()).resolves.toEqual({
      success: false,
      error: 'Readwise syncs on Laptop.'
    })
    await expect(readwiseService.disconnect()).resolves.toEqual({ success: true })
  })

  it("answers the first-import preview in import:preview's envelope", async () => {
    const preview = { groups: [{ label: 'books', counts: [], sampleTitles: ['Dune'] }] }
    mocks.commands.importReadwisePreview.mockResolvedValueOnce(preview)
    await expect(readwiseService.preview({ importId: 'first' })).resolves.toEqual({
      success: true,
      preview
    })
    expect(mocks.commands.importReadwisePreview).toHaveBeenCalledWith('first')

    mocks.commands.importReadwisePreview.mockRejectedValueOnce({
      kind: 'internal',
      code: 'readwise_preview_failed',
      message: 'The keychain is locked.'
    })
    await expect(readwiseService.preview({ importId: 'second' })).resolves.toEqual({
      success: false,
      error: 'The keychain is locked.'
    })
  })

  it('sends only the options given, the rest as unset', async () => {
    mocks.commands.importReadwiseSetOptions.mockResolvedValue({ connected: true })

    await readwiseService.setOptions({ cadence: 'manual', categories: { tweets: false } })

    expect(mocks.commands.importReadwiseSetOptions).toHaveBeenCalledWith({
      rootFolder: null,
      folderLayout: null,
      categories: {
        books: null,
        articles: null,
        tweets: false,
        podcasts: null,
        supplementals: null
      },
      cadence: 'manual',
      readerDocuments: null,
      readerFullText: null,
      journalHighlights: null
    })
  })

  it('answers the error toast claim as { first }', async () => {
    mocks.commands.importReadwiseAckErrorToast.mockResolvedValue(true)
    await expect(readwiseService.ackErrorToast()).resolves.toEqual({ first: true })
  })

  it("runs the book commands in Electron's shapes", async () => {
    mocks.commands.importReadwiseReimportBook.mockResolvedValue(null)
    mocks.commands.importReadwiseRefreshBook.mockResolvedValue(null)
    mocks.commands.importReadwiseRestoreBook.mockResolvedValue(null)
    const deleted = [
      {
        readwiseBookId: 1,
        readerDocumentId: null,
        title: 'Book 1',
        deletedAt: '2026-01-02T10:00:00.000Z',
        highlightCount: 2
      }
    ]
    mocks.commands.importReadwiseListDeleted.mockResolvedValue(deleted)

    await expect(readwiseService.reimportBook({ noteId: 'n1' })).resolves.toEqual({ success: true })
    expect(mocks.commands.importReadwiseReimportBook).toHaveBeenCalledWith('n1')
    await expect(readwiseService.refreshBook({ noteId: 'n1' })).resolves.toEqual({ success: true })
    expect(mocks.commands.importReadwiseRefreshBook).toHaveBeenCalledWith('n1')
    await expect(readwiseService.listDeleted()).resolves.toEqual({ books: deleted })
    await expect(readwiseService.restoreBook({ readwiseBookId: 1 })).resolves.toEqual({
      success: true
    })
    expect(mocks.commands.importReadwiseRestoreBook).toHaveBeenLastCalledWith(1, null)
    await readwiseService.restoreBook({ readerDocumentId: 'doc-1' })
    expect(mocks.commands.importReadwiseRestoreBook).toHaveBeenLastCalledWith(null, 'doc-1')
  })

  it('answers a refused book command with its sentence', async () => {
    mocks.commands.importReadwiseReimportBook.mockRejectedValue({
      kind: 'internal',
      code: 'readwise_book_command_failed',
      message: 'Readwise syncs on another device. Run this command there.'
    })
    await expect(readwiseService.reimportBook({ noteId: 'n1' })).resolves.toEqual({
      success: false,
      error: 'Readwise syncs on another device. Run this command there.'
    })
  })

  it('calls back on each status change until unsubscribed', async () => {
    let deliver: (event: { payload: null }) => void = () => undefined
    const unlisten = vi.fn()
    mocks.listen.mockImplementation((handler: typeof deliver) => {
      deliver = handler
      return Promise.resolve(unlisten)
    })
    const callback = vi.fn()

    const stop = onReadwiseStatusChanged(callback)
    deliver({ payload: null })
    expect(callback).toHaveBeenCalledTimes(1)
    stop()
    deliver({ payload: null })
    expect(callback).toHaveBeenCalledTimes(1)
  })
})
