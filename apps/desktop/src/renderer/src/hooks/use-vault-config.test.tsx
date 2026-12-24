import type React from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { commands, events, type VaultConfig } from '../../../generated/bindings'
import { useVaultConfig } from './use-vault-config'
import { notesKeys } from './use-notes-query'

const config: VaultConfig = {
  journalShowInSidebar: false,
  excludePatterns: [],
  defaultNoteFolder: '',
  journalFolder: 'Daily',
  journalDateFormat: 'YYYY-MM-DD',
  attachmentsFolder: 'attachments'
}

function publish(payload: VaultConfig) {
  for (const [notify] of vi.mocked(events.vaultConfigChangedEvent.listen).mock.calls)
    notify({ event: 'vault-config-changed-event', id: 1, payload })
}

function renderConfig() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return { queryClient, ...renderHook(() => useVaultConfig(), { wrapper }) }
}

describe('useVaultConfig', () => {
  it('takes a pushed config change and refetches the folder list with it', async () => {
    vi.mocked(commands.vaultGetConfig).mockResolvedValue(config)

    const { result, queryClient } = renderConfig()
    await waitFor(() => expect(result.current?.journalFolder).toBe('Daily'))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    act(() => publish({ ...config, journalFolder: 'Diary', journalShowInSidebar: true }))

    await waitFor(() => expect(result.current?.journalFolder).toBe('Diary'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: notesKeys.folders() })
  })

  it('keeps a newer in-app sidebar change when an earlier config read finishes last', async () => {
    const read = Promise.withResolvers<VaultConfig>()
    const saved = { ...config, journalShowInSidebar: true }
    vi.mocked(commands.vaultGetStatus).mockResolvedValueOnce({
      revision: 5,
      isOpen: true,
      path: '/vault/a',
      isIndexing: false,
      indexProgress: 0,
      error: null
    })
    vi.mocked(commands.vaultGetConfig).mockReturnValueOnce(read.promise).mockResolvedValue(saved)
    const { result, queryClient, rerender } = renderConfig()
    await waitFor(() => expect(queryClient.isFetching()).toBe(1))
    expect(result.current).toBeNull()

    act(() => publish(saved))
    await waitFor(() => expect(result.current?.journalShowInSidebar).toBe(true))

    await act(async () => {
      read.resolve({ ...config, journalShowInSidebar: false })
      await read.promise
    })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    rerender()
    expect(result.current?.journalShowInSidebar).toBe(true)
  })

  it('refetches only when the open vault changes, not on every status beat', async () => {
    vi.mocked(commands.vaultGetConfig).mockResolvedValue(config)
    // Deliver the first status before the subscription's initial read completes.
    const initial = Promise.withResolvers<Awaited<ReturnType<typeof commands.vaultGetStatus>>>()
    vi.mocked(commands.vaultGetStatus).mockReturnValue(initial.promise)
    let revision = 10
    const status = ({ path }: { path: string }) => {
      for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls)
        notify({
          event: 'vault-status-changed-event',
          id: 1,
          payload: {
            path,
            isOpen: true,
            isIndexing: false,
            indexProgress: 0,
            error: null,
            revision: ++revision
          }
        })
    }

    renderConfig()
    await waitFor(() => expect(commands.vaultGetConfig).toHaveBeenCalledTimes(1))

    act(() => status({ path: '/vault/a' }))
    await waitFor(() => expect(commands.vaultGetConfig).toHaveBeenCalledTimes(2))
    await act(async () => {
      initial.resolve({
        isOpen: false,
        path: null,
        isIndexing: false,
        indexProgress: 0,
        error: null,
        revision: 10
      })
      await initial.promise
    })
    act(() => status({ path: '/vault/a' }))
    act(() => status({ path: '/vault/a' }))
    expect(commands.vaultGetConfig).toHaveBeenCalledTimes(2)
  })
})
