import { StrictMode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ContentArea } from './ContentArea'

vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: () => ({ enabled: true })
}))
vi.mock('@/contexts/ai-inline-context', () => ({ useAIInlineContext: () => ({ ready: true }) }))
vi.mock('@/hooks/use-sidebar-navigation', () => ({ useSidebarNavigation: () => ({}) }))

it('opens an empty journal editor when inline AI is already ready', () => {
  const { container } = render(
    <StrictMode>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}
      >
        <ContentArea />
      </QueryClientProvider>
    </StrictMode>
  )
  expect(container.querySelector('.bn-editor')).toBeInTheDocument()
})
