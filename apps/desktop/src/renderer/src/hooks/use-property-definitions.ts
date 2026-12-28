import { getI18n } from 'react-i18next'
/**
 * T023: Property Definitions Hook
 *
 * Provides access to vault-wide property definitions with CRUD operations.
 *
 * @module hooks/use-property-definitions
 */

import { useState, useEffect, useCallback, useContext, useMemo } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { useVaultScope } from '@/contexts/vault-scope'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { onPropertyDefinitionChanged } from '@/services/tags-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../generated/bindings'

import {
  notesService,
  type PropertyDefinition,
  type CreatePropertyDefinitionInput
} from '@/services/notes-service'

const log = createLogger('Hook:PropertyDefinitions')

export const PROPERTY_DEFINITIONS_QUERY_KEY = ['property-definitions'] as const

export const propertyDefinitionsQueryKey = (scope: string | null) =>
  ['property-definitions', scope] as const

const PROPERTY_DEFINITIONS_STALE_TIME_MS = 30_000
const EMPTY_DEFINITIONS: PropertyDefinition[] = []

interface ClientInvalidationEntry {
  count: number
  scopes: Map<string | null, number>
  stop: () => void
}

const clientSubscriptions = new WeakMap<QueryClient, ClientInvalidationEntry>()
const activeSubscriptions = new Set<ClientInvalidationEntry>()

function resetPropertyDefinitionSubscriptions(): void {
  for (const entry of Array.from(activeSubscriptions)) {
    entry.stop()
  }
  activeSubscriptions.clear()
}

registerRendererCacheReset(resetPropertyDefinitionSubscriptions)

function subscribeClientInvalidation(queryClient: QueryClient, scope: string | null): () => void {
  let entry = clientSubscriptions.get(queryClient)
  if (!entry) {
    const scopes = new Map<string | null, number>()
    let stopped = false
    const stopDefChanges = onPropertyDefinitionChanged(() => {
      void queryClient.invalidateQueries({ queryKey: PROPERTY_DEFINITIONS_QUERY_KEY })
    })
    const stopVaultChanges = subscribeToEvent(
      events.vaultStatusChangedEvent,
      ({ isOpen, path }) => {
        if (!isOpen) {
          void queryClient.invalidateQueries({
            queryKey: PROPERTY_DEFINITIONS_QUERY_KEY,
            refetchType: 'none'
          })
          return
        }
        for (const registeredScope of scopes.keys()) {
          const scopeKey = propertyDefinitionsQueryKey(registeredScope)
          if (registeredScope === null || (path !== null && registeredScope === path)) {
            void queryClient.invalidateQueries({ queryKey: scopeKey })
          } else {
            void queryClient.invalidateQueries({ queryKey: scopeKey, refetchType: 'none' })
          }
        }
      }
    )
    const created: ClientInvalidationEntry = {
      count: 0,
      scopes,
      stop: () => {
        if (stopped) return
        stopped = true
        stopDefChanges()
        stopVaultChanges()
        if (clientSubscriptions.get(queryClient) === created) {
          clientSubscriptions.delete(queryClient)
        }
        activeSubscriptions.delete(created)
      }
    }
    entry = created
    clientSubscriptions.set(queryClient, created)
    activeSubscriptions.add(created)
  }

  entry.count += 1
  entry.scopes.set(scope, (entry.scopes.get(scope) ?? 0) + 1)

  const currentEntry = entry
  let cleanedUp = false
  return () => {
    if (cleanedUp) return
    cleanedUp = true
    const nextScopeCount = (currentEntry.scopes.get(scope) ?? 1) - 1
    if (nextScopeCount <= 0) {
      currentEntry.scopes.delete(scope)
    } else {
      currentEntry.scopes.set(scope, nextScopeCount)
    }
    currentEntry.count -= 1
    if (currentEntry.count <= 0) {
      currentEntry.stop()
    }
  }
}

async function fetchPropertyDefinitions(): Promise<PropertyDefinition[]> {
  try {
    return await notesService.getPropertyDefinitions()
  } catch (err) {
    log.error('Error fetching definitions:', err)
    throw err
  }
}

export interface UsePropertyDefinitionsReturn {
  /** All property definitions */
  definitions: PropertyDefinition[]
  /** Loading state */
  isLoading: boolean
  /** Error state */
  error: string | null
  /** Create a new property definition */
  createDefinition: (input: CreatePropertyDefinitionInput) => Promise<PropertyDefinition | null>
  /** Update an existing property definition */
  updateDefinition: (
    name: string,
    updates: Partial<Omit<CreatePropertyDefinitionInput, 'name'>>
  ) => Promise<PropertyDefinition | null>
  /** Refresh definitions from server */
  refresh: () => Promise<void>
  /** Get a definition by name */
  getDefinition: (name: string) => PropertyDefinition | undefined
}

/**
 * Hook for managing vault-wide property definitions.
 *
 * Backed by a vault-scoped shared TanStack Query entry (`['property-definitions', scope]`)
 * so mounting many property editors simultaneously issues a single cold IPC read
 * and zero warm reads, with an O(1) name-indexed lookup map.
 */
export function usePropertyDefinitions(): UsePropertyDefinitionsReturn {
  const scope = useVaultScope()
  const queryKey = useMemo(() => propertyDefinitionsQueryKey(scope), [scope])
  const contextClient = useContext(QueryClientContext)
  // Standalone callers/tests rendered outside QueryClientProvider still work
  // through an isolated per-hook QueryClient with zero overhead when provided.
  const [fallbackClient] = useState<QueryClient | null>(() =>
    contextClient
      ? null
      : new QueryClient({
          defaultOptions: {
            queries: { retry: false }
          }
        })
  )
  const queryClient = contextClient ?? fallbackClient!
  const [, setMutationTick] = useState(0)

  useEffect(() => {
    if (!fallbackClient) return undefined
    return () => {
      fallbackClient.clear()
    }
  }, [fallbackClient])

  useEffect(() => {
    return subscribeClientInvalidation(queryClient, scope)
  }, [queryClient, scope])

  const query = useQuery(
    {
      queryKey,
      queryFn: fetchPropertyDefinitions,
      staleTime: PROPERTY_DEFINITIONS_STALE_TIME_MS,
      retry: false
    },
    queryClient
  )

  const definitions = query.data ?? EMPTY_DEFINITIONS
  const isLoading = query.isLoading
  const error = query.error
    ? extractErrorMessage(
        query.error,
        getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToLoadPropertyDefinitions')
      )
    : null

  const refresh = useCallback(async () => {
    await queryClient.refetchQueries({ queryKey })
  }, [queryClient, queryKey])

  // Create a new definition
  const createDefinition = useCallback(
    async (input: CreatePropertyDefinitionInput): Promise<PropertyDefinition | null> => {
      try {
        const result = await notesService.createPropertyDefinition(input)
        if (!result.success || !result.definition) {
          throw new Error(result.error ?? 'Failed to create property definition')
        }
        const created = result.definition
        queryClient.setQueryData<PropertyDefinition[]>(queryKey, (prev = []) =>
          prev.some((def) => def.name === created.name)
            ? prev.map((def) => (def.name === created.name ? created : def))
            : [...prev, created]
        )
        setMutationTick((tick) => tick + 1)
        return created
      } catch (err) {
        log.error('Error creating definition:', err)
        throw err
      }
    },
    [queryClient, queryKey]
  )

  // Update an existing definition
  const updateDefinition = useCallback(
    async (
      name: string,
      updates: Partial<Omit<CreatePropertyDefinitionInput, 'name'>>
    ): Promise<PropertyDefinition | null> => {
      try {
        const result = await notesService.updatePropertyDefinition({
          name,
          ...updates
        })
        if (!result.success || !result.definition) {
          throw new Error(result.error ?? 'Failed to update property definition')
        }
        const updated = result.definition
        queryClient.setQueryData<PropertyDefinition[]>(queryKey, (prev) =>
          prev === undefined ? undefined : prev.map((def) => (def.name === name ? updated : def))
        )
        setMutationTick((tick) => tick + 1)
        return updated
      } catch (err) {
        log.error('Error updating definition:', err)
        throw err
      }
    },
    [queryClient, queryKey]
  )

  // O(1) lookup by exact case-sensitive name, preserving first-match semantics.
  const definitionsByName = useMemo(() => {
    const map = new Map<string, PropertyDefinition>()
    for (const def of definitions) {
      if (!map.has(def.name)) {
        map.set(def.name, def)
      }
    }
    return map
  }, [definitions])

  const getDefinition = useCallback(
    (name: string): PropertyDefinition | undefined => definitionsByName.get(name),
    [definitionsByName]
  )

  return {
    definitions,
    isLoading,
    error,
    createDefinition,
    updateDefinition,
    refresh,
    getDefinition
  }
}

/**
 * Parse options from a PropertyDefinition.
 * Options are stored as JSON string in the database.
 */
export function parsePropertyOptions(definition: PropertyDefinition): string[] {
  if (!definition.options) return []
  try {
    return JSON.parse(definition.options)
  } catch {
    return []
  }
}

/**
 * Parse default value from a PropertyDefinition.
 * Default values are stored as JSON string in the database.
 */
export function parsePropertyDefaultValue(definition: PropertyDefinition): unknown {
  if (!definition.defaultValue) return null
  try {
    return JSON.parse(definition.defaultValue)
  } catch {
    return definition.defaultValue
  }
}
