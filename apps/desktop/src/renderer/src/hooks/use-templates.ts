import { getI18n } from 'react-i18next'
/**
 * useTemplates Hook
 *
 * Provides template management functionality backed by a vault-scoped shared
 * TanStack Query cache with ref-counted event invalidation.
 */

import { useState, useEffect, useCallback, useContext, useMemo } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { useVaultScope } from '@/contexts/vault-scope'
import { createLogger } from '@/lib/logger'
import { TEMPLATE_NAME_TAKEN } from '@memry/contracts/templates-api'
import { extractErrorMessage, IpcFailureError } from '@/lib/ipc-error'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../generated/bindings'
import { TEMPLATES_LIST_KEY } from './note-cache-patch'

import {
  templatesService,
  onTemplateCreated,
  onTemplateUpdated,
  onTemplateDeleted,
  type Template,
  type TemplateListItem,
  type TemplateCreateInput,
  type TemplateUpdateInput
} from '@/services/templates-service'

const log = createLogger('Hook:Templates')

export { TEMPLATES_LIST_KEY }

export const templatesListQueryKey = (scope: string | null) =>
  [...TEMPLATES_LIST_KEY, scope] as const

const TEMPLATES_STALE_TIME_MS = 30_000
const EMPTY_TEMPLATES: TemplateListItem[] = []

interface ClientInvalidationEntry {
  count: number
  scopes: Map<string | null, number>
  stop: () => void
}

const clientSubscriptions = new WeakMap<QueryClient, ClientInvalidationEntry>()
const activeSubscriptions = new Set<ClientInvalidationEntry>()

function resetTemplateSubscriptions(): void {
  for (const entry of Array.from(activeSubscriptions)) {
    entry.stop()
  }
  activeSubscriptions.clear()
}

registerRendererCacheReset(resetTemplateSubscriptions)

function subscribeClientInvalidation(queryClient: QueryClient, scope: string | null): () => void {
  let entry = clientSubscriptions.get(queryClient)
  if (!entry) {
    const scopes = new Map<string | null, number>()
    let stopped = false
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: TEMPLATES_LIST_KEY })
    }
    const stopCreated = onTemplateCreated(invalidate)
    const stopUpdated = onTemplateUpdated(invalidate)
    const stopDeleted = onTemplateDeleted(invalidate)
    const stopVaultChanges = subscribeToEvent(
      events.vaultStatusChangedEvent,
      ({ isOpen, path }) => {
        if (!isOpen) {
          void queryClient.invalidateQueries({
            queryKey: TEMPLATES_LIST_KEY,
            refetchType: 'none'
          })
          return
        }
        for (const registeredScope of scopes.keys()) {
          const scopeKey = templatesListQueryKey(registeredScope)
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
        stopCreated()
        stopUpdated()
        stopDeleted()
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

async function fetchTemplates(): Promise<TemplateListItem[]> {
  const response = await templatesService.list()
  return response.templates
}

function toListItem(template: Template): TemplateListItem {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    icon: template.icon,
    isBuiltIn: false
  }
}

interface UseTemplatesOptions {
  /** Whether to auto-load templates on mount */
  autoLoad?: boolean
}

interface UseTemplatesReturn {
  /** List of templates */
  templates: TemplateListItem[]
  /** Whether templates are loading */
  isLoading: boolean
  /** Error message if any */
  error: string | null
  /** Reload templates list */
  reload: () => Promise<void>
  /** Get a single template by ID */
  getTemplate: (id: string) => Promise<Template | null>
  /**
   * Create a new template. Resolves null on failure, but a refused name throws
   * an `IpcFailureError` coded `TEMPLATE_NAME_TAKEN` whose message is ready to show.
   */
  createTemplate: (input: TemplateCreateInput) => Promise<Template | null>
  /** Update a template. A refused rename throws like `createTemplate`. */
  updateTemplate: (input: TemplateUpdateInput) => Promise<Template | null>
  /** Delete a template */
  deleteTemplate: (id: string) => Promise<boolean>
  /** Duplicate a template */
  duplicateTemplate: (id: string, newName: string) => Promise<Template | null>
}

export function useTemplates(options: UseTemplatesOptions = {}): UseTemplatesReturn {
  const { autoLoad = true } = options
  const scope = useVaultScope()
  const queryKey = useMemo(() => templatesListQueryKey(scope), [scope])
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
    if (!autoLoad) return undefined
    return subscribeClientInvalidation(queryClient, scope)
  }, [autoLoad, queryClient, scope])

  const query = useQuery(
    {
      queryKey,
      queryFn: fetchTemplates,
      enabled: autoLoad,
      staleTime: TEMPLATES_STALE_TIME_MS,
      retry: false
    },
    queryClient
  )

  const templates = query.data ?? EMPTY_TEMPLATES
  const isLoading = query.isLoading
  const error = query.error
    ? extractErrorMessage(
        query.error,
        getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToLoadTemplates')
      )
    : null

  const { refetch } = query
  const reload = useCallback(async () => {
    await refetch()
    setMutationTick((tick) => tick + 1)
  }, [refetch])

  const getTemplate = useCallback(async (id: string): Promise<Template | null> => {
    try {
      return await templatesService.get(id)
    } catch (err) {
      log.error('Failed to get template:', err)
      return null
    }
  }, [])

  const createTemplate = useCallback(
    async (input: TemplateCreateInput): Promise<Template | null> => {
      try {
        const response = await templatesService.create(input)
        if (response.success && response.template) {
          const item = toListItem(response.template)
          queryClient.setQueryData<TemplateListItem[]>(queryKey, (prev) => {
            if (prev === undefined) return undefined
            return prev.some((t) => t.id === item.id)
              ? prev.map((t) => (t.id === item.id ? item : t))
              : [...prev, item]
          })
          setMutationTick((tick) => tick + 1)
          return response.template
        }
        if (response.errorCode === TEMPLATE_NAME_TAKEN) {
          throw new IpcFailureError(response.error ?? '', response.errorCode)
        }
        return null
      } catch (err) {
        if (err instanceof IpcFailureError) throw err
        log.error('Failed to create template:', err)
        return null
      }
    },
    [queryClient, queryKey]
  )

  const updateTemplate = useCallback(
    async (input: TemplateUpdateInput): Promise<Template | null> => {
      try {
        const response = await templatesService.update(input)
        if (response.success && response.template) {
          const updated = response.template
          queryClient.setQueryData<TemplateListItem[]>(queryKey, (prev) =>
            prev === undefined
              ? undefined
              : prev.map((t) =>
                  t.id === input.id
                    ? {
                        ...t,
                        name: updated.name,
                        description: updated.description,
                        icon: updated.icon
                      }
                    : t
                )
          )
          setMutationTick((tick) => tick + 1)
          return updated
        }
        if (response.errorCode === TEMPLATE_NAME_TAKEN) {
          throw new IpcFailureError(response.error ?? '', response.errorCode)
        }
        return null
      } catch (err) {
        if (err instanceof IpcFailureError) throw err
        log.error('Failed to update template:', err)
        return null
      }
    },
    [queryClient, queryKey]
  )

  const deleteTemplate = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        const response = await templatesService.delete(id)
        if (response.success) {
          queryClient.setQueryData<TemplateListItem[]>(queryKey, (prev) =>
            prev === undefined ? undefined : prev.filter((t) => t.id !== id)
          )
          setMutationTick((tick) => tick + 1)
          return true
        }
        return false
      } catch (err) {
        log.error('Failed to delete template:', err)
        return false
      }
    },
    [queryClient, queryKey]
  )

  const duplicateTemplate = useCallback(
    async (id: string, newName: string): Promise<Template | null> => {
      try {
        const response = await templatesService.duplicate(id, newName)
        if (response.success && response.template) {
          const item = toListItem(response.template)
          queryClient.setQueryData<TemplateListItem[]>(queryKey, (prev) => {
            if (prev === undefined) return undefined
            return prev.some((t) => t.id === item.id)
              ? prev.map((t) => (t.id === item.id ? item : t))
              : [...prev, item]
          })
          setMutationTick((tick) => tick + 1)
          return response.template
        }
        return null
      } catch (err) {
        log.error('Failed to duplicate template:', err)
        return null
      }
    },
    [queryClient, queryKey]
  )

  return {
    templates,
    isLoading,
    error,
    reload,
    getTemplate,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    duplicateTemplate
  }
}

export default useTemplates
