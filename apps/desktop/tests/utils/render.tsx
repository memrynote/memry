/**
 * Custom render wrapper for React component tests.
 * Provides common providers and utilities.
 */

import type { ReactElement, ReactNode } from 'react'
import type { RenderOptions, RenderResult } from '@testing-library/react'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DayPanelProvider } from '@/contexts/day-panel-context'
import { CalendarViewProvider } from '@/contexts/calendar-view-context'

// Re-export everything from testing-library
export * from '@testing-library/react'
export { default as userEvent } from '@testing-library/user-event'

// ============================================================================
// Query Client Factory
// ============================================================================

/**
 * Create a QueryClient configured for testing.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Disable retries in tests
        retry: false,
        // Don't refetch on window focus in tests
        refetchOnWindowFocus: false,
        // Use stale time of 0 for tests
        staleTime: 0,
        // Disable garbage collection in tests
        gcTime: Infinity
      },
      mutations: {
        // Disable retries for mutations in tests
        retry: false
      }
    }
  })
}

// ============================================================================
// All Providers Wrapper
// ============================================================================

interface AllProvidersProps {
  children: ReactNode
  queryClient?: QueryClient
}

/**
 * Wrapper component that provides all necessary contexts.
 */
function AllProviders({ children, queryClient }: AllProvidersProps): ReactElement {
  const client = queryClient || createTestQueryClient()

  return (
    <QueryClientProvider client={client}>
      <DayPanelProvider>
        <CalendarViewProvider>{children}</CalendarViewProvider>
      </DayPanelProvider>
    </QueryClientProvider>
  )
}

// ============================================================================
// Custom Render Function
// ============================================================================

interface CustomRenderOptions extends Omit<RenderOptions, 'wrapper'> {
  queryClient?: QueryClient
}

/**
 * Custom render function that wraps components with all providers.
 *
 * @example
 * ```tsx
 * const { getByText } = renderWithProviders(<MyComponent />)
 * expect(getByText('Hello')).toBeInTheDocument()
 * ```
 */
export function renderWithProviders(
  ui: ReactElement,
  options: CustomRenderOptions = {}
): RenderResult & { queryClient: QueryClient } {
  const { queryClient = createTestQueryClient(), ...renderOptions } = options

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <AllProviders queryClient={queryClient}>{children}</AllProviders>
  )

  return {
    ...render(ui, { wrapper: Wrapper, ...renderOptions }),
    queryClient
  }
}

// ============================================================================
// Hook Testing Utilities
// ============================================================================

interface WrapperOptions {
  queryClient?: QueryClient
}

/**
 * Create a wrapper for testing hooks with renderHook.
 *
 * @example
 * ```tsx
 * const { result } = renderHook(() => useMyHook(), {
 *   wrapper: createWrapper()
 * })
 * ```
 */
export function createWrapper(options: WrapperOptions = {}) {
  const queryClient = options.queryClient || createTestQueryClient()

  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

// ============================================================================
// Async Utilities
// ============================================================================

/**
 * Wait for React Query to settle.
 */
export async function waitForQueryToSettle(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries()
  await new Promise((resolve) => setTimeout(resolve, 0))
}
