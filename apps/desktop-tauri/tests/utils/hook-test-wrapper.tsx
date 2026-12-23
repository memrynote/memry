/**
 * Hook Test Wrapper (T485)
 * Provides providers and utilities for testing React hooks.
 */

import { type ReactNode, type ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { RenderHookOptions, RenderHookResult } from '@testing-library/react'
import { renderHook } from '@testing-library/react'
import { vi } from 'vitest'
import { commands, resetBindings } from './binding-mocks'

// Re-export testing-library utilities
export * from '@testing-library/react'
export { default as userEvent } from '@testing-library/user-event'

// ============================================================================
// Query Client Factory
// ============================================================================

/**
 * Create a QueryClient configured for testing.
 * Disables retries and refetch behaviors for predictable tests.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 0,
        gcTime: Infinity
      },
      mutations: {
        retry: false
      }
    }
  })
}

// ============================================================================
// Hook fixtures
// ============================================================================

const defaults = { ...commands }

export function setupHookTestEnvironment() {
  resetBindings()
  Object.assign(commands, {
    notesOpenExternal: vi.fn(async () => undefined),
    notesRevealInFinder: vi.fn(async () => undefined),
    notesGetFolderConfig: vi.fn(async () => null),
    settingsGetGroup: vi.fn(async (name: string) =>
      name === 'journal'
        ? {
            defaultTemplate: null,
            showSchedule: true,
            showTasks: true,
            showAIConnections: true,
            showStatsFooter: false,
            showOnThisDay: true,
            allYearsView: false
          }
        : defaults.settingsGetGroup(name)
    ),
    journalGetYearStats: vi.fn(async () => []),
    journalGetDayContext: vi.fn(async () => ({ tasks: [], events: [], overdueCount: 0 })),
    journalGetStreak: vi.fn(async () => ({ current: 0, longest: 0 })),
    inboxList: vi.fn(async () => ({ items: [], total: 0, hasMore: false })),
    inboxGetStats: vi.fn(async () => ({ total: 0, unread: 0, stale: 0 })),
    inboxGetSuggestions: vi.fn(async () => []),
    inboxGetPatterns: vi.fn(async () => []),
    bookmarksListByType: vi.fn(async () => ({ bookmarks: [], total: 0, hasMore: false }))
  })
}

export function cleanupHookTestEnvironment() {
  Object.assign(commands, defaults)
  resetBindings()
}

interface WrapperOptions {
  queryClient?: QueryClient
}

export function createHookWrapper({ queryClient = createTestQueryClient() }: WrapperOptions = {}) {
  return {
    wrapper: function Wrapper({ children }: { children: ReactNode }): ReactElement {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    },
    queryClient
  }
}

export function renderHookWithProviders<TResult, TProps = unknown>(
  hook: (props: TProps) => TResult,
  options: Omit<RenderHookOptions<TProps>, 'wrapper'> & WrapperOptions = {}
): RenderHookResult<TResult, TProps> & { queryClient: QueryClient } {
  const { queryClient, ...renderOptions } = options
  const { wrapper, queryClient: client } = createHookWrapper({ queryClient })
  return { ...renderHook(hook, { wrapper, ...renderOptions }), queryClient: client }
}

// ============================================================================
// Async Utilities
// ============================================================================

/**
 * Wait for a specified number of milliseconds.
 * Useful for testing debounced hooks.
 */
export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Wait for React Query to settle.
 */
export async function waitForQueryToSettle(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Advance fake timers and flush promises.
 * Useful for testing debounced operations.
 */
export async function advanceTimersAndFlush(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

// ============================================================================
// Mock Data Factories
// ============================================================================

/**
 * Create a mock note object.
 */
export function createMockNote(
  overrides: Partial<{
    id: string
    title: string
    content: string
    path: string
    folder: string
    tags: string[]
    created: string
    modified: string
  }> = {}
) {
  return {
    id: overrides.id ?? 'note-1',
    title: overrides.title ?? 'Test Note',
    content: overrides.content ?? 'Test content',
    path: overrides.path ?? 'notes/test-note.md',
    folder: overrides.folder ?? 'notes',
    tags: overrides.tags ?? [],
    created: overrides.created ?? new Date().toISOString(),
    modified: overrides.modified ?? new Date().toISOString(),
    ...overrides
  }
}

/**
 * Create a mock task object.
 */
export function createMockTask(
  overrides: Partial<{
    id: string
    title: string
    description: string
    projectId: string
    statusId: string
    priority: number
    dueDate: string | null
    completedAt: string | null
    archivedAt: string | null
    position: number
  }> = {}
) {
  return {
    id: overrides.id ?? 'task-1',
    title: overrides.title ?? 'Test Task',
    description: overrides.description ?? '',
    projectId: overrides.projectId ?? 'project-1',
    statusId: overrides.statusId ?? 'status-1',
    priority: overrides.priority ?? 2,
    dueDate: overrides.dueDate ?? null,
    completedAt: overrides.completedAt ?? null,
    archivedAt: overrides.archivedAt ?? null,
    position: overrides.position ?? 0,
    ...overrides
  }
}

/**
 * Create a mock journal entry object.
 */
export function createMockJournalEntry(
  overrides: Partial<{
    id: string
    date: string
    content: string
    tags: string[]
    wordCount: number
    activityLevel: number
  }> = {}
) {
  return {
    id: overrides.id ?? 'journal-1',
    date: overrides.date ?? '2026-01-03',
    content: overrides.content ?? 'Test journal content',
    tags: overrides.tags ?? [],
    wordCount: overrides.wordCount ?? 10,
    activityLevel: overrides.activityLevel ?? 1,
    ...overrides
  }
}

/**
 * Create a mock inbox item object.
 */
export function createMockInboxItem(
  overrides: Partial<{
    id: string
    type: string
    title: string
    content: string
    url: string | null
    createdAt: string
    snoozedUntil: string | null
  }> = {}
) {
  return {
    id: overrides.id ?? 'inbox-1',
    type: overrides.type ?? 'text',
    title: overrides.title ?? 'Test Inbox Item',
    content: overrides.content ?? 'Test content',
    url: overrides.url ?? null,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    snoozedUntil: overrides.snoozedUntil ?? null,
    ...overrides
  }
}

/**
 * Create a mock bookmark object.
 */
export function createMockBookmark(
  overrides: Partial<{
    id: string
    itemType: string
    itemId: string
    itemTitle: string
    position: number
    createdAt: string
  }> = {}
) {
  return {
    id: overrides.id ?? 'bookmark-1',
    itemType: overrides.itemType ?? 'note',
    itemId: overrides.itemId ?? 'note-1',
    itemTitle: overrides.itemTitle ?? 'Test Note',
    position: overrides.position ?? 0,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    ...overrides
  }
}

/**
 * Create a mock reminder object.
 */
export function createMockReminder(
  overrides: Partial<{
    id: string
    targetType: string
    targetId: string
    dueAt: string
    note: string
    status: string
  }> = {}
) {
  return {
    id: overrides.id ?? 'reminder-1',
    targetType: overrides.targetType ?? 'note',
    targetId: overrides.targetId ?? 'note-1',
    dueAt: overrides.dueAt ?? new Date().toISOString(),
    note: overrides.note ?? '',
    status: overrides.status ?? 'pending',
    ...overrides
  }
}
