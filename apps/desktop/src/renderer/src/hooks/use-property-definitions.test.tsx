/**
 * usePropertyDefinitions Hook Tests (T677)
 * Tests for vault-wide property definition management.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { commands, events, type PropertyDefinitionView } from '../../../generated/bindings'
import {
  usePropertyDefinitions,
  parsePropertyOptions,
  parsePropertyDefaultValue
} from './use-property-definitions'

// ============================================================================
// Test Data
// ============================================================================

const mockDefinitions: PropertyDefinitionView[] = [
  {
    name: 'status',
    type: 'select',
    options: '["draft","review","published"]',
    defaultValue: '"draft"',
    createdAt: '',
    color: '#3B82F6'
  },
  {
    name: 'priority',
    type: 'number',
    options: null,
    defaultValue: '1',
    createdAt: '',
    color: '#EF4444'
  },
  {
    name: 'tags',
    type: 'multiselect',
    options: '["work","personal","urgent"]',
    defaultValue: '[]',
    createdAt: '',
    color: '#10B981'
  }
]

// ============================================================================
// Tests
// ============================================================================

describe('usePropertyDefinitions', () => {
  beforeEach(() => {
    vi.mocked(commands.notesGetPropertyDefinitions).mockResolvedValue(mockDefinitions)
    vi.mocked(commands.notesCreatePropertyDefinition).mockResolvedValue({
      name: 'newProp',
      type: 'text',
      options: null,
      defaultValue: null,
      color: null,
      createdAt: ''
    })
    vi.mocked(commands.notesUpdatePropertyDefinition).mockResolvedValue({
      ...mockDefinitions[0],
      color: '#FF0000'
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  // ==========================================================================
  // Initial Loading Tests
  // ==========================================================================

  describe('initial loading', () => {
    it('should fetch definitions on mount', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalled()
      expect(result.current.definitions).toEqual(mockDefinitions)
    })

    it('should start with loading state', () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      // Initially should be loading
      expect(result.current.isLoading).toBe(true)
      expect(result.current.definitions).toEqual([])
    })

    it('should handle fetch errors', async () => {
      vi.mocked(commands.notesGetPropertyDefinitions).mockRejectedValue(new Error('Fetch failed'))

      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.error).toBe('Fetch failed')
      expect(result.current.definitions).toEqual([])
    })
  })

  // ==========================================================================
  // getDefinition Tests
  // ==========================================================================

  describe('getDefinition', () => {
    it('should return definition by name', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      const statusDef = result.current.getDefinition('status')
      expect(statusDef).toEqual(mockDefinitions[0])
    })

    it('should return undefined for non-existent definition', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      const nonExistent = result.current.getDefinition('nonexistent')
      expect(nonExistent).toBeUndefined()
    })

    it('matches definition names with exact case sensitivity', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.getDefinition('status')).toEqual(mockDefinitions[0])
      expect(result.current.getDefinition('Status')).toBeUndefined()
      expect(result.current.getDefinition('STATUS')).toBeUndefined()
    })
  })

  // ==========================================================================
  // Shared Query Cache & Event Invalidation Tests
  // ==========================================================================

  describe('shared QueryClient caching and invalidation', () => {
    it('deduplicates concurrent consumers into one cold IPC call and zero warm calls', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })

      function Consumer({ index }: { index: number }) {
        const { getDefinition } = usePropertyDefinitions()
        return <span data-testid={`consumer-${index}`}>{getDefinition('status')?.color ?? ''}</span>
      }

      const { getByTestId, rerender, unmount } = render(
        <QueryClientProvider client={client}>
          {Array.from({ length: 30 }, (_, i) => (
            <Consumer key={i} index={i} />
          ))}
        </QueryClientProvider>
      )

      await waitFor(() => {
        expect(getByTestId('consumer-0').textContent).toBe('#3B82F6')
        expect(getByTestId('consumer-29').textContent).toBe('#3B82F6')
      })

      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(1)
      expect(events.propertyDefinitionChangedEvent.listen).toHaveBeenCalledTimes(1)

      // Mounting additional consumers while cache is warm triggers zero extra IPC calls.
      rerender(
        <QueryClientProvider client={client}>
          {Array.from({ length: 50 }, (_, i) => (
            <Consumer key={i} index={i} />
          ))}
        </QueryClientProvider>
      )

      expect(getByTestId('consumer-49').textContent).toBe('#3B82F6')
      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(1)
      unmount()
    })

    it('propagates createDefinition and updateDefinition across sibling consumers', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )

      const first = renderHook(() => usePropertyDefinitions(), { wrapper })
      const second = renderHook(() => usePropertyDefinitions(), { wrapper })

      await waitFor(() => {
        expect(first.result.current.isLoading).toBe(false)
        expect(second.result.current.isLoading).toBe(false)
      })
      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(1)

      await act(async () => {
        await first.result.current.createDefinition({ name: 'newProp', type: 'text' })
      })

      await waitFor(() => {
        expect(second.result.current.getDefinition('newProp')?.name).toBe('newProp')
      })

      await act(async () => {
        await first.result.current.updateDefinition('status', { color: '#FF0000' })
      })

      await waitFor(() => {
        expect(second.result.current.getDefinition('status')?.color).toBe('#FF0000')
      })
    })

    it('invalidates on propertyDefinitionChangedEvent and matching vault open, but not hidden vault switch', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <VaultScopeProvider vaultPath="/vault-a">{children}</VaultScopeProvider>
        </QueryClientProvider>
      )

      const { result } = renderHook(() => usePropertyDefinitions(), { wrapper })
      await waitFor(() => expect(result.current.isLoading).toBe(false))
      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(1)

      // External property definition change triggers a refetch.
      vi.mocked(commands.notesGetPropertyDefinitions).mockResolvedValueOnce([
        ...mockDefinitions,
        {
          name: 'owner',
          type: 'text',
          options: null,
          defaultValue: null,
          createdAt: '',
          color: null
        }
      ])
      act(() => {
        for (const [listener] of vi.mocked(events.propertyDefinitionChangedEvent.listen).mock
          .calls) {
          listener({ payload: { name: 'owner' } } as never)
        }
      })

      await waitFor(() => {
        expect(result.current.getDefinition('owner')?.name).toBe('owner')
      })
      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(2)

      // Switching to another vault does not fire a premature refetch for /vault-a.
      act(() => {
        for (const [listener] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
          listener({ payload: { isOpen: true, path: '/vault-b' } } as never)
        }
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(2)

      // Returning to /vault-a triggers a fresh read.
      act(() => {
        for (const [listener] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
          listener({ payload: { isOpen: true, path: '/vault-a' } } as never)
        }
      })
      await waitFor(() => {
        expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(3)
      })
    })

    it('isolates cached definitions across VaultScopeProvider switches under a shared QueryClient', async () => {
      const vaultADefs: PropertyDefinitionView[] = [
        {
          name: 'vaultAOnly',
          type: 'text',
          options: null,
          defaultValue: null,
          createdAt: '',
          color: '#111111'
        }
      ]
      const vaultBDefs: PropertyDefinitionView[] = [
        {
          name: 'vaultBOnly',
          type: 'text',
          options: null,
          defaultValue: null,
          createdAt: '',
          color: '#222222'
        }
      ]
      vi.mocked(commands.notesGetPropertyDefinitions)
        .mockResolvedValueOnce(vaultADefs)
        .mockResolvedValueOnce(vaultBDefs)

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      let currentScope = '/vault-a'
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <VaultScopeProvider vaultPath={currentScope}>{children}</VaultScopeProvider>
        </QueryClientProvider>
      )

      const { result, rerender } = renderHook(() => usePropertyDefinitions(), { wrapper })
      await waitFor(() => expect(result.current.isLoading).toBe(false))
      expect(result.current.getDefinition('vaultAOnly')?.color).toBe('#111111')
      expect(result.current.getDefinition('vaultBOnly')).toBeUndefined()

      // Switch to vault B under the exact same QueryClient: must fetch vault B and never show vault A data.
      currentScope = '/vault-b'
      rerender()

      expect(result.current.getDefinition('vaultAOnly')).toBeUndefined()
      await waitFor(() => expect(result.current.getDefinition('vaultBOnly')?.color).toBe('#222222'))
      expect(result.current.getDefinition('vaultAOnly')).toBeUndefined()
      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(2)
    })

    it('does not flip isLoading to false with empty cache when updateDefinition runs before initial load settles', async () => {
      let resolveFetch!: (defs: PropertyDefinitionView[]) => void
      vi.mocked(commands.notesGetPropertyDefinitions).mockImplementationOnce(
        () =>
          new Promise<PropertyDefinitionView[]>((resolve) => {
            resolveFetch = resolve
          })
      )

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      })
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )

      const { result } = renderHook(() => usePropertyDefinitions(), { wrapper })
      expect(result.current.isLoading).toBe(true)

      await act(async () => {
        await result.current.updateDefinition('status', { color: '#FF0000' })
      })

      expect(result.current.isLoading).toBe(true)

      await act(async () => {
        resolveFetch(mockDefinitions)
      })
      await waitFor(() => expect(result.current.isLoading).toBe(false))
      expect(result.current.definitions).toHaveLength(mockDefinitions.length)
    })
  })

  // ==========================================================================
  // createDefinition Tests
  // ==========================================================================

  describe('createDefinition', () => {
    it('should create a new definition', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      let createdDef
      await act(async () => {
        createdDef = await result.current.createDefinition({
          name: 'newProp',
          type: 'text'
        })
      })

      expect(commands.notesCreatePropertyDefinition).toHaveBeenCalledWith({
        name: 'newProp',
        type: 'text'
      })
      expect(createdDef).toEqual({
        createdAt: '',
        name: 'newProp',
        type: 'text',
        options: null,
        defaultValue: null,
        color: null
      })
    })

    it('should add new definition to local state', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      const initialCount = result.current.definitions.length

      await act(async () => {
        await result.current.createDefinition({
          name: 'newProp',
          type: 'text'
        })
      })

      expect(result.current.definitions.length).toBe(initialCount + 1)
    })

    it('should throw on creation failure', async () => {
      vi.mocked(commands.notesCreatePropertyDefinition).mockRejectedValue(
        new Error('Creation failed')
      )

      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      await expect(
        act(async () => {
          await result.current.createDefinition({
            name: 'failProp',
            type: 'text'
          })
        })
      ).rejects.toThrow('Creation failed')
    })
  })

  // ==========================================================================
  // updateDefinition Tests
  // ==========================================================================

  describe('updateDefinition', () => {
    it('should update an existing definition', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      let updatedDef
      await act(async () => {
        updatedDef = await result.current.updateDefinition('status', { color: '#FF0000' })
      })

      expect(commands.notesUpdatePropertyDefinition).toHaveBeenCalledWith({
        name: 'status',
        color: '#FF0000'
      })
      expect(updatedDef?.color).toBe('#FF0000')
    })

    it('should update definition in local state', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      await act(async () => {
        await result.current.updateDefinition('status', { color: '#FF0000' })
      })

      const statusDef = result.current.getDefinition('status')
      expect(statusDef?.color).toBe('#FF0000')
    })

    it('should throw on update failure', async () => {
      vi.mocked(commands.notesUpdatePropertyDefinition).mockRejectedValue(
        new Error('Update failed')
      )

      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      await expect(
        act(async () => {
          await result.current.updateDefinition('status', { color: '#FF0000' })
        })
      ).rejects.toThrow('Update failed')
    })
  })

  // ==========================================================================
  // refresh Tests
  // ==========================================================================

  describe('refresh', () => {
    it('should refetch definitions', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(1)

      await act(async () => {
        await result.current.refresh()
      })

      expect(commands.notesGetPropertyDefinitions).toHaveBeenCalledTimes(2)
    })
  })

  // ==========================================================================
  // Return Value Tests
  // ==========================================================================

  describe('return value', () => {
    it('should expose all expected properties and methods', async () => {
      const { result } = renderHook(() => usePropertyDefinitions())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current).toHaveProperty('definitions')
      expect(result.current).toHaveProperty('isLoading')
      expect(result.current).toHaveProperty('error')
      expect(result.current).toHaveProperty('createDefinition')
      expect(result.current).toHaveProperty('updateDefinition')
      expect(result.current).toHaveProperty('refresh')
      expect(result.current).toHaveProperty('getDefinition')
    })
  })
})

// ============================================================================
// Utility Function Tests
// ============================================================================

describe('parsePropertyOptions', () => {
  it('should parse valid JSON options', () => {
    const definition = {
      name: 'status',
      type: 'select',
      options: '["draft","review","published"]'
    }

    const result = parsePropertyOptions(definition as any)
    expect(result).toEqual(['draft', 'review', 'published'])
  })

  it('should return empty array for null options', () => {
    const definition = {
      name: 'priority',
      type: 'number',
      options: null
    }

    const result = parsePropertyOptions(definition as any)
    expect(result).toEqual([])
  })

  it('should return empty array for invalid JSON', () => {
    const definition = {
      name: 'broken',
      type: 'select',
      options: 'not valid json'
    }

    const result = parsePropertyOptions(definition as any)
    expect(result).toEqual([])
  })
})

describe('parsePropertyDefaultValue', () => {
  it('should parse valid JSON default value', () => {
    const definition = {
      name: 'status',
      type: 'select',
      defaultValue: '"draft"'
    }

    const result = parsePropertyDefaultValue(definition as any)
    expect(result).toBe('draft')
  })

  it('should parse array default value', () => {
    const definition = {
      name: 'tags',
      type: 'multiselect',
      defaultValue: '["work","personal"]'
    }

    const result = parsePropertyDefaultValue(definition as any)
    expect(result).toEqual(['work', 'personal'])
  })

  it('should parse number default value', () => {
    const definition = {
      name: 'priority',
      type: 'number',
      defaultValue: '5'
    }

    const result = parsePropertyDefaultValue(definition as any)
    expect(result).toBe(5)
  })

  it('should return null for null default value', () => {
    const definition = {
      name: 'text',
      type: 'text',
      defaultValue: null
    }

    const result = parsePropertyDefaultValue(definition as any)
    expect(result).toBeNull()
  })

  it('should return raw value for invalid JSON', () => {
    const definition = {
      name: 'broken',
      type: 'text',
      defaultValue: 'plain text'
    }

    const result = parsePropertyDefaultValue(definition as any)
    expect(result).toBe('plain text')
  })
})
