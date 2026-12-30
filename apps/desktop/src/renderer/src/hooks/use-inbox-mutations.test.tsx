import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import type * as ReactQuery from '@tanstack/react-query'

const reactQuery = vi.hoisted(() => ({
  real: false,
  queryClient: {
    invalidateQueries: vi.fn(),
    removeQueries: vi.fn()
  },
  mutationConfigs: [] as Array<{
    mutationFn: (input: never) => unknown
    onSuccess?: (data: unknown, variables: never) => void
    onSettled?: (data: unknown, error: unknown, variables: never) => void
  }>
}))

const inboxService = vi.hoisted(() => ({
  captureText: vi.fn(),
  captureLink: vi.fn(),
  captureVoice: vi.fn(),
  captureImage: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  deletePermanent: vi.fn(),
  file: vi.fn(),
  convertToNote: vi.fn(),
  convertToTask: vi.fn(),
  addTag: vi.fn(),
  removeTag: vi.fn(),
  snooze: vi.fn(),
  unsnooze: vi.fn(),
  bulkArchive: vi.fn(),
  bulkTag: vi.fn(),
  fileAllStale: vi.fn(),
  retryTranscription: vi.fn(),
  retryMetadata: vi.fn()
}))

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactQuery>()
  return {
    ...actual,
    useQueryClient: () => (reactQuery.real ? actual.useQueryClient() : reactQuery.queryClient),
    useMutation: (options: ReactQuery.UseMutationOptions<unknown, Error, unknown>) => {
      if (reactQuery.real) return actual.useMutation(options)
      const config = options as unknown as (typeof reactQuery.mutationConfigs)[number]
      reactQuery.mutationConfigs.push(config)
      return {
        mutate: vi.fn((variables: never) => config.onSuccess?.({}, variables)),
        isPending: false
      }
    }
  }
})

const setup = vi.hoisted(() => ({
  readiness: vi.fn().mockResolvedValue({ ready: true, provider: 'local' }),
  requestVoicePack: vi.fn()
}))
vi.mock('@/contexts/settings-modal-context', () => ({ useSettingsModal: () => setup }))
vi.mock('@/services/settings-service', () => ({
  settingsService: { getVoiceRecordingReadiness: setup.readiness }
}))

vi.mock('@/services/inbox-service', () => ({
  inboxService
}))

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  useAddInboxTag,
  useArchiveInboxItem,
  useBulkArchiveInboxItems,
  useBulkTagInboxItems,
  useCaptureImage,
  useCaptureLink,
  useCaptureText,
  useCaptureVoice,
  useConvertToNote,
  useConvertToTask,
  useDeletePermanentInboxItem,
  useFileAllStale,
  useFileInboxItem,
  useRemoveInboxTag,
  useRetryMetadata,
  useRetryTranscription,
  useSnoozeInboxItem,
  useUnarchiveInboxItem,
  useUnsnoozeInboxItem,
  useUpdateInboxItem
} from './use-inbox-mutations'

describe('use-inbox-mutations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    reactQuery.real = false
    reactQuery.mutationConfigs.length = 0
  })

  function latestMutation() {
    return reactQuery.mutationConfigs.at(-1)!
  }

  it('resumes the same memo only after its local language pack is ready', async () => {
    setup.readiness.mockResolvedValueOnce({
      ready: false,
      provider: 'local',
      reason: 'missing-model'
    })
    const installed = Promise.withResolvers<boolean>()
    setup.requestVoicePack.mockReturnValueOnce(installed.promise)
    inboxService.retryTranscription.mockResolvedValue({ success: true })
    renderHook(() => useRetryTranscription())
    const retry = latestMutation().mutationFn('memo' as never)
    await Promise.resolve()
    expect(setup.requestVoicePack).toHaveBeenCalledOnce()
    expect(inboxService.retryTranscription).not.toHaveBeenCalled()
    installed.resolve(true)
    await retry
    expect(inboxService.retryTranscription).toHaveBeenCalledWith('memo')
  })

  it('invalidates list and stats caches for capture mutations', () => {
    const hooks = [
      [useCaptureText, inboxService.captureText, { title: 'Note' }],
      [useCaptureLink, inboxService.captureLink, { url: 'https://example.com' }],
      [useCaptureVoice, inboxService.captureVoice, { audio: new Uint8Array([1]) }],
      [useCaptureImage, inboxService.captureImage, { dataUrl: 'data:image/png;base64,a' }]
    ] as const

    for (const [hook, service, input] of hooks) {
      renderHook(() => hook())
      latestMutation().mutationFn(input as never)
      latestMutation().onSuccess?.({}, input as never)

      expect(service).toHaveBeenCalledWith(input)
    }

    expect(reactQuery.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'list']
    })
    expect(reactQuery.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'stats']
    })
  })

  it('handles item CRUD cache updates', async () => {
    inboxService.update.mockResolvedValue({ success: true })
    inboxService.unarchive.mockResolvedValue({ success: true })
    inboxService.deletePermanent.mockResolvedValue({ success: true })
    renderHook(() => useUpdateInboxItem())
    await latestMutation().mutationFn({ id: 'item-1', title: 'Updated' } as never)
    latestMutation().onSuccess?.({}, { id: 'item-1' } as never)
    expect(inboxService.update).toHaveBeenCalledWith({ id: 'item-1', title: 'Updated' })
    expect(reactQuery.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'items', 'item-1']
    })

    renderHook(() => useArchiveInboxItem())
    latestMutation().mutationFn('item-2' as never)
    latestMutation().onSuccess?.({}, 'item-2' as never)
    expect(inboxService.archive).toHaveBeenCalledWith('item-2')
    expect(reactQuery.queryClient.removeQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'items', 'item-2']
    })

    renderHook(() => useUnarchiveInboxItem())
    await latestMutation().mutationFn('item-3' as never)
    latestMutation().onSuccess?.({}, 'item-3' as never)
    expect(inboxService.unarchive).toHaveBeenCalledWith('item-3')
    expect(reactQuery.queryClient.removeQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'items', 'item-3'],
      exact: true
    })
    expect(reactQuery.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'archived']
    })
    expect(reactQuery.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'list']
    })

    renderHook(() => useDeletePermanentInboxItem())
    await latestMutation().mutationFn('item-4' as never)
    latestMutation().onSuccess?.({}, 'item-4' as never)
    expect(inboxService.deletePermanent).toHaveBeenCalledWith('item-4')
    expect(reactQuery.queryClient.removeQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'items', 'item-4']
    })
  })

  it('handles filing and conversion cache updates', () => {
    renderHook(() => useFileInboxItem())
    latestMutation().mutationFn({ itemId: 'item-1', destination: { type: 'folder' } } as never)
    latestMutation().onSuccess?.({}, { itemId: 'item-1' } as never)
    expect(inboxService.file).toHaveBeenCalledWith({
      itemId: 'item-1',
      destination: { type: 'folder' }
    })
    expect(reactQuery.queryClient.removeQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'items', 'item-1']
    })

    renderHook(() => useConvertToNote())
    latestMutation().mutationFn('note-item' as never)
    latestMutation().onSuccess?.({}, 'note-item' as never)
    expect(inboxService.convertToNote).toHaveBeenCalledWith('note-item')

    renderHook(() => useConvertToTask())
    latestMutation().mutationFn({ itemId: 'task-item' } as never)
    latestMutation().onSuccess?.({}, { itemId: 'task-item' } as never)
    expect(inboxService.convertToTask).toHaveBeenCalledWith('task-item', undefined)
  })

  it('handles tag, snooze, bulk, and retry invalidations', async () => {
    renderHook(() => useAddInboxTag())
    latestMutation().mutationFn({ itemId: 'item-1', tag: 'later' } as never)
    latestMutation().onSuccess?.({}, { itemId: 'item-1', tag: 'later' } as never)
    expect(inboxService.addTag).toHaveBeenCalledWith('item-1', 'later')

    renderHook(() => useRemoveInboxTag())
    latestMutation().mutationFn({ itemId: 'item-1', tag: 'later' } as never)
    latestMutation().onSuccess?.({}, { itemId: 'item-1', tag: 'later' } as never)
    expect(inboxService.removeTag).toHaveBeenCalledWith('item-1', 'later')

    renderHook(() => useSnoozeInboxItem())
    latestMutation().mutationFn({ itemId: 'item-2', snoozeUntil: '2026-05-11' } as never)
    latestMutation().onSuccess?.({}, { itemId: 'item-2' } as never)
    expect(inboxService.snooze).toHaveBeenCalledWith({
      itemId: 'item-2',
      snoozeUntil: '2026-05-11'
    })

    renderHook(() => useUnsnoozeInboxItem())
    latestMutation().mutationFn('item-3' as never)
    latestMutation().onSuccess?.({}, 'item-3' as never)
    expect(inboxService.unsnooze).toHaveBeenCalledWith('item-3')

    inboxService.bulkArchive.mockResolvedValue({ success: true, processedCount: 2, errors: [] })
    renderHook(() => useBulkArchiveInboxItems())
    await latestMutation().mutationFn({ itemIds: ['a', 'b'] } as never)
    latestMutation().onSettled?.({}, null, { itemIds: ['a', 'b'] } as never)
    expect(inboxService.bulkArchive).toHaveBeenCalledWith({ itemIds: ['a', 'b'] })
    expect(reactQuery.queryClient.removeQueries).toHaveBeenCalledWith({
      queryKey: ['inbox', 'items', 'a']
    })

    renderHook(() => useBulkTagInboxItems())
    latestMutation().mutationFn({ itemIds: ['a'], tags: ['later'] } as never)
    latestMutation().onSuccess?.({}, { itemIds: ['a'], tags: ['later'] } as never)
    expect(inboxService.bulkTag).toHaveBeenCalledWith({ itemIds: ['a'], tags: ['later'] })

    renderHook(() => useFileAllStale())
    latestMutation().mutationFn(undefined as never)
    latestMutation().onSuccess?.({}, undefined as never)
    expect(inboxService.fileAllStale).toHaveBeenCalled()

    inboxService.retryTranscription.mockResolvedValue({ success: true })
    renderHook(() => useRetryTranscription())
    await latestMutation().mutationFn('voice-1' as never)
    latestMutation().onSuccess?.({}, 'voice-1' as never)
    expect(inboxService.retryTranscription).toHaveBeenCalledWith('voice-1')

    renderHook(() => useRetryMetadata())
    latestMutation().mutationFn('link-1' as never)
    latestMutation().onSuccess?.({}, 'link-1' as never)
    expect(inboxService.retryMetadata).toHaveBeenCalledWith('link-1')
  })

  it('rejects a partial bulk archive and still refreshes the inbox list', async () => {
    reactQuery.real = true
    inboxService.bulkArchive.mockResolvedValue({
      success: false,
      processedCount: 1,
      errors: [{ itemId: 'missing', error: 'Item not found' }]
    })
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useBulkArchiveInboxItems(), { wrapper })

    await expect(result.current.mutateAsync({ itemIds: ['a', 'missing'] })).rejects.toThrow(
      'Item not found'
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbox', 'list'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbox', 'stats'] })
  })

  it.each([
    ['update', () => useUpdateInboxItem(), inboxService.update, { id: 'item-1', title: 'New' }],
    ['unarchive', () => useUnarchiveInboxItem(), inboxService.unarchive, 'item-1'],
    [
      'deletePermanent',
      () => useDeletePermanentInboxItem(),
      inboxService.deletePermanent,
      'item-1'
    ],
    ['retryTranscription', () => useRetryTranscription(), inboxService.retryTranscription, 'item-1']
  ] as const)(
    'fails the %s mutation when the service refuses it',
    async (_name, hook, service, input) => {
      reactQuery.real = true
      service.mockResolvedValue({ success: false, error: 'Item not found' })
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
      const invalidate = vi.spyOn(client, 'invalidateQueries')
      const remove = vi.spyOn(client, 'removeQueries')
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
      const { result } = renderHook(() => hook(), { wrapper })
      const mutateAsync = result.current.mutateAsync as (
        variables: typeof input
      ) => Promise<unknown>

      await expect(mutateAsync(input)).rejects.toThrow('Item not found')
      expect(invalidate).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
    }
  )
})
