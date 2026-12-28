import type { ReactNode } from 'react'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { VaultScopeProvider } from '@/contexts/vault-scope'
import { events } from '../../../generated/bindings'
import { useTemplates } from './use-templates'

const mocks = vi.hoisted(() => ({
  service: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    duplicate: vi.fn()
  },
  events: {
    created: [] as Array<() => void>,
    updated: [] as Array<() => void>,
    deleted: [] as Array<() => void>
  },
  logError: vi.fn()
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: mocks.logError })
}))

vi.mock('@/services/templates-service', () => ({
  templatesService: mocks.service,
  onTemplateCreated: (callback: () => void) => {
    mocks.events.created.push(callback)
    return vi.fn()
  },
  onTemplateUpdated: (callback: () => void) => {
    mocks.events.updated.push(callback)
    return vi.fn()
  },
  onTemplateDeleted: (callback: () => void) => {
    mocks.events.deleted.push(callback)
    return vi.fn()
  }
}))

describe('useTemplates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.events.created = []
    mocks.events.updated = []
    mocks.events.deleted = []
    mocks.service.list.mockResolvedValue({
      templates: [{ id: 'tpl-1', name: 'Daily', description: null, icon: null, isBuiltIn: true }]
    })
    mocks.service.get.mockResolvedValue({ id: 'tpl-1', name: 'Daily' })
    mocks.service.create.mockResolvedValue({
      success: true,
      template: { id: 'tpl-2', name: 'Weekly', description: 'Plan', icon: 'W' }
    })
    mocks.service.update.mockResolvedValue({
      success: true,
      template: { id: 'tpl-2', name: 'Week Plan', description: null, icon: null }
    })
    mocks.service.delete.mockResolvedValue({ success: true })
    mocks.service.duplicate.mockResolvedValue({
      success: true,
      template: { id: 'tpl-3', name: 'Daily Copy', description: null, icon: null }
    })
  })

  it('loads, reloads on service events, and exposes template CRUD helpers outside QueryClientProvider', async () => {
    const { result } = renderHook(() => useTemplates())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.templates).toHaveLength(1)

    await act(async () => {
      expect(await result.current.getTemplate('tpl-1')).toEqual({ id: 'tpl-1', name: 'Daily' })
      expect(await result.current.createTemplate({ name: 'Weekly', content: '' })).toEqual(
        expect.objectContaining({ id: 'tpl-2' })
      )
    })
    expect(result.current.templates.map((template) => template.name)).toEqual(['Daily', 'Weekly'])

    await act(async () => {
      expect(await result.current.updateTemplate({ id: 'tpl-2', name: 'Week Plan' })).toEqual(
        expect.objectContaining({ name: 'Week Plan' })
      )
      expect(await result.current.duplicateTemplate('tpl-1', 'Daily Copy')).toEqual(
        expect.objectContaining({ id: 'tpl-3' })
      )
      expect(await result.current.deleteTemplate('tpl-1')).toBe(true)
    })
    expect(result.current.templates.map((template) => template.name)).toEqual([
      'Week Plan',
      'Daily Copy'
    ])

    mocks.service.list.mockResolvedValueOnce({
      templates: [{ id: 'tpl-4', name: 'Event Refresh', description: null, icon: null }]
    })
    await act(async () => {
      mocks.events.created[0]()
    })
    await waitFor(() => {
      expect(result.current.templates[0].name).toBe('Event Refresh')
    })
  })

  it('reports load errors and returns null or false from failed helper paths', async () => {
    mocks.service.list.mockRejectedValueOnce(new Error('load failed'))
    const { result } = renderHook(() => useTemplates({ autoLoad: false }))

    await act(async () => {
      await result.current.reload()
    })
    expect(result.current.error).toBe('load failed')

    mocks.service.get.mockRejectedValueOnce(new Error('missing'))
    mocks.service.create.mockResolvedValueOnce({ success: false })
    mocks.service.update.mockRejectedValueOnce(new Error('update failed'))
    mocks.service.delete.mockResolvedValueOnce({ success: false })
    mocks.service.duplicate.mockRejectedValueOnce(new Error('copy failed'))

    await act(async () => {
      expect(await result.current.getTemplate('missing')).toBeNull()
      expect(await result.current.createTemplate({ name: 'Nope', content: '' })).toBeNull()
      expect(await result.current.updateTemplate({ id: 'tpl-1', name: 'Nope' })).toBeNull()
      expect(await result.current.deleteTemplate('tpl-1')).toBe(false)
      expect(await result.current.duplicateTemplate('tpl-1', 'Nope')).toBeNull()
    })
    expect(mocks.logError).toHaveBeenCalled()
  })

  it('throws a refused name as a coded failure the editor can show, unlike other failures', async () => {
    mocks.service.create.mockResolvedValueOnce({
      success: false,
      error: 'A template named “Weekly” already exists. Choose a different name.',
      errorCode: 'template-name-taken'
    })
    mocks.service.update.mockResolvedValueOnce({
      success: false,
      error: 'A template named “Daily” already exists. Choose a different name.',
      errorCode: 'template-name-taken'
    })
    const { result } = renderHook(() => useTemplates({ autoLoad: false }))

    await act(async () => {
      const created = result.current.createTemplate({ name: 'Weekly', content: '' })
      await expect(created).rejects.toMatchObject({
        message: 'A template named “Weekly” already exists. Choose a different name.',
        code: 'template-name-taken'
      })
      const updated = result.current.updateTemplate({ id: 'tpl-2', name: 'Daily' })
      await expect(updated).rejects.toMatchObject({ code: 'template-name-taken' })
    })
  })

  describe('shared QueryClient caching, vault isolation, and lazy autoLoad', () => {
    it('deduplicates 7 concurrent callers into 1 cold IPC and 0 warm IPCs with 1 ref-counted subscription', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })

      function Consumer({ index }: { index: number }) {
        const { templates } = useTemplates()
        return <span data-testid={`tpl-consumer-${index}`}>{templates[0]?.name ?? ''}</span>
      }

      const { getByTestId, rerender, unmount } = render(
        <QueryClientProvider client={client}>
          {Array.from({ length: 7 }, (_, i) => (
            <Consumer key={i} index={i} />
          ))}
        </QueryClientProvider>
      )

      await waitFor(() => {
        expect(getByTestId('tpl-consumer-0').textContent).toBe('Daily')
        expect(getByTestId('tpl-consumer-6').textContent).toBe('Daily')
      })

      expect(mocks.service.list).toHaveBeenCalledTimes(1)
      expect(mocks.events.created).toHaveLength(1)
      expect(mocks.events.updated).toHaveLength(1)
      expect(mocks.events.deleted).toHaveLength(1)

      // Mounting additional consumers while cache is warm triggers 0 extra IPC calls.
      rerender(
        <QueryClientProvider client={client}>
          {Array.from({ length: 12 }, (_, i) => (
            <Consumer key={i} index={i} />
          ))}
        </QueryClientProvider>
      )

      expect(getByTestId('tpl-consumer-11').textContent).toBe('Daily')
      expect(mocks.service.list).toHaveBeenCalledTimes(1)
      unmount()
    })

    it('fires 0 IPCs and registers 0 event listeners while autoLoad is false, then loads when enabled', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )

      const { result, rerender } = renderHook(
        ({ autoLoad }: { autoLoad: boolean }) => useTemplates({ autoLoad }),
        { initialProps: { autoLoad: false }, wrapper }
      )

      expect(result.current.isLoading).toBe(false)
      expect(result.current.templates).toEqual([])
      expect(mocks.service.list).not.toHaveBeenCalled()
      expect(mocks.events.created).toHaveLength(0)

      rerender({ autoLoad: true })

      await waitFor(() => expect(result.current.templates).toHaveLength(1))
      expect(mocks.service.list).toHaveBeenCalledTimes(1)
      expect(mocks.events.created).toHaveLength(1)
    })

    it('propagates create, update, duplicate, and delete mutations across sibling consumers immediately', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )

      const first = renderHook(() => useTemplates(), { wrapper })
      const second = renderHook(() => useTemplates(), { wrapper })

      await waitFor(() => {
        expect(first.result.current.isLoading).toBe(false)
        expect(second.result.current.isLoading).toBe(false)
      })
      expect(mocks.service.list).toHaveBeenCalledTimes(1)

      await act(async () => {
        await first.result.current.createTemplate({ name: 'Weekly', content: '' })
      })
      await waitFor(() => {
        expect(second.result.current.templates.map((t) => t.name)).toEqual(['Daily', 'Weekly'])
      })

      await act(async () => {
        await first.result.current.updateTemplate({ id: 'tpl-2', name: 'Week Plan' })
      })
      await waitFor(() => {
        expect(second.result.current.templates.map((t) => t.name)).toEqual(['Daily', 'Week Plan'])
      })

      await act(async () => {
        await first.result.current.duplicateTemplate('tpl-1', 'Daily Copy')
      })
      await waitFor(() => {
        expect(second.result.current.templates.map((t) => t.name)).toEqual([
          'Daily',
          'Week Plan',
          'Daily Copy'
        ])
      })

      await act(async () => {
        await first.result.current.deleteTemplate('tpl-1')
      })
      await waitFor(() => {
        expect(second.result.current.templates.map((t) => t.name)).toEqual([
          'Week Plan',
          'Daily Copy'
        ])
      })
      expect(mocks.service.list).toHaveBeenCalledTimes(1)
    })

    it('isolates cached templates across VaultScopeProvider switches and avoids hidden-vault refetches', async () => {
      mocks.service.list
        .mockResolvedValueOnce({
          templates: [{ id: 'a-1', name: 'Vault A Template', isBuiltIn: false }]
        })
        .mockResolvedValueOnce({
          templates: [{ id: 'b-1', name: 'Vault B Template', isBuiltIn: false }]
        })

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      let currentScope = '/vault-a'
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <VaultScopeProvider vaultPath={currentScope}>{children}</VaultScopeProvider>
        </QueryClientProvider>
      )

      const { result, rerender } = renderHook(() => useTemplates(), { wrapper })
      await waitFor(() => expect(result.current.templates[0]?.name).toBe('Vault A Template'))
      expect(mocks.service.list).toHaveBeenCalledTimes(1)

      // Vault status event for another vault does not prematurely refetch /vault-a.
      act(() => {
        for (const [listener] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
          listener({ payload: { isOpen: true, path: '/vault-b' } } as never)
        }
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(mocks.service.list).toHaveBeenCalledTimes(1)

      // Switch to vault B: must not leak vault A's templates and must fetch vault B.
      currentScope = '/vault-b'
      rerender()

      expect(result.current.templates.find((t) => t.id === 'a-1')).toBeUndefined()
      await waitFor(() => expect(result.current.templates[0]?.name).toBe('Vault B Template'))
      expect(mocks.service.list).toHaveBeenCalledTimes(2)
    })

    it('does not flip isLoading to false with partial cache if updateTemplate runs before initial load settles', async () => {
      let resolveList!: (val: {
        templates: Array<{ id: string; name: string; isBuiltIn: boolean }>
      }) => void
      mocks.service.list.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveList = resolve
          })
      )

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )

      const { result } = renderHook(() => useTemplates(), { wrapper })
      expect(result.current.isLoading).toBe(true)

      await act(async () => {
        await result.current.updateTemplate({ id: 'tpl-2', name: 'Early' })
      })
      expect(result.current.isLoading).toBe(true)

      await act(async () => {
        resolveList({
          templates: [{ id: 'tpl-1', name: 'Daily', isBuiltIn: true }]
        })
      })
      await waitFor(() => expect(result.current.isLoading).toBe(false))
      expect(result.current.templates).toHaveLength(1)
    })
  })
})
