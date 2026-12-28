import type { InboxListInput } from '@/lib/inbox-client'

export const DEFAULT_PAGE_SIZE = 50
export const ITEM_STALE_TIME = 30 * 1000
export const STATS_STALE_TIME = 60 * 1000
/**
 * List pages drop a minute after their last observer instead of the app-wide
 * five: every filter and page-size variant is its own cache entry, and an
 * unobserved one is refetched on remount anyway.
 */
export const LIST_GC_TIME = 60 * 1000

/**
 * Normalizes list query options so semantically identical inputs (for example
 * `{}` and `{ includeSnoozed: false }`, since `inbox_list` defaults
 * `includeSnoozed` to `false`) share one TanStack Query cache entry.
 */
function normalizeListOptions(options?: InboxListInput): InboxListInput {
  if (!options) return {}
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined) continue
    if (key === 'includeSnoozed' && value === false) continue
    normalized[key] = value
  }
  return normalized
}

function normalizeArchivedOptions(options?: { search?: string; limit?: number }): {
  search?: string
  limit?: number
} {
  if (!options) return {}
  const normalized: { search?: string; limit?: number } = {}
  if (options.search !== undefined && options.search !== '') normalized.search = options.search
  if (options.limit !== undefined) normalized.limit = options.limit
  return normalized
}

export const inboxKeys = {
  all: ['inbox'] as const,
  lists: () => [...inboxKeys.all, 'list'] as const,
  list: (options?: InboxListInput) =>
    [...inboxKeys.lists(), normalizeListOptions(options)] as const,
  items: () => [...inboxKeys.all, 'items'] as const,
  item: (id: string) => [...inboxKeys.items(), id] as const,
  stats: () => [...inboxKeys.all, 'stats'] as const,
  jobsAll: () => [...inboxKeys.all, 'jobs'] as const,
  jobs: (options?: { itemIds?: string[]; statuses?: string[] }) =>
    [...inboxKeys.jobsAll(), options] as const,
  patterns: () => [...inboxKeys.all, 'patterns'] as const,
  tags: () => [...inboxKeys.all, 'tags'] as const,
  snoozed: () => [...inboxKeys.all, 'snoozed'] as const,
  suggestions: (itemId: string) => [...inboxKeys.all, 'suggestions', itemId] as const,
  staleThreshold: () => [...inboxKeys.all, 'staleThreshold'] as const,
  archivedAll: () => [...inboxKeys.all, 'archived'] as const,
  archived: (options?: { search?: string; limit?: number }) =>
    [...inboxKeys.archivedAll(), normalizeArchivedOptions(options)] as const,
  filingHistory: () => [...inboxKeys.all, 'filingHistory'] as const
}
