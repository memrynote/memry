import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUseAISettingsContext = vi.hoisted(() =>
  vi.fn(() => ({ enabled: true, isLoading: false, reload: async () => {} }))
)

vi.mock('../agent-context', () => ({
  useAgentActionsOptional: () => null,
  useAgentMetaOptional: () => null,
  useAgentApprovalsOptional: () => null
}))
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: vi.fn() }),
  useTabActions: () => ({ openTab: vi.fn() })
}))
vi.mock('@/contexts/day-panel-context', () => ({ useDayPanel: () => ({ close: vi.fn() }) }))
vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: mockUseAISettingsContext
}))

import { SidebarTabs } from '../sidebar-tabs'

function renderTabs(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SidebarTabs>{{ day: <div>Day content</div>, agent: <div>Agent content</div> }}</SidebarTabs>
    </QueryClientProvider>
  )
}

const dayTab = (): HTMLElement => screen.getByRole('tab', { name: 'Day' })
const agentTab = (): HTMLElement => screen.getByRole('tab', { name: 'Agent' })

function expectActive(tab: HTMLElement, content: string): void {
  expect(tab).toHaveAttribute('aria-selected', 'true')
  expect(tab).toHaveFocus()
  expect(tab).toHaveAttribute('tabindex', '0')
  expect(screen.getByText(content)).toBeInTheDocument()
}

describe('SidebarTabs keyboard', () => {
  beforeEach(() => {
    localStorage.clear()
    mockUseAISettingsContext.mockReturnValue({
      enabled: true,
      isLoading: false,
      reload: async () => {}
    })
  })

  it('keeps only the active tab in the tab order', () => {
    renderTabs()

    expect(dayTab()).toHaveAttribute('tabindex', '0')
    expect(agentTab()).toHaveAttribute('tabindex', '-1')
  })

  it('moves focus and selection with ArrowRight and ArrowLeft, wrapping at the ends', async () => {
    const user = userEvent.setup()
    const opened = vi.fn()
    window.addEventListener('memry:agent-surface-opened', opened)
    renderTabs()
    dayTab().focus()

    await user.keyboard('{ArrowRight}')
    expectActive(agentTab(), 'Agent content')
    expect(dayTab()).toHaveAttribute('tabindex', '-1')
    expect(opened).toHaveBeenCalledTimes(1)

    await user.keyboard('{ArrowRight}')
    expectActive(dayTab(), 'Day content')

    await user.keyboard('{ArrowLeft}')
    expectActive(agentTab(), 'Agent content')
    window.removeEventListener('memry:agent-surface-opened', opened)
  })

  it('moves to the first and last tab with Home and End', async () => {
    const user = userEvent.setup()
    renderTabs()
    dayTab().focus()

    await user.keyboard('{End}')
    expectActive(agentTab(), 'Agent content')

    await user.keyboard('{Home}')
    expectActive(dayTab(), 'Day content')
  })

  it('mirrors the arrow keys when the tablist is right-to-left', async () => {
    const user = userEvent.setup()
    renderTabs()
    screen.getByRole('tablist').style.direction = 'rtl'
    dayTab().focus()

    await user.keyboard('{ArrowLeft}')
    expectActive(agentTab(), 'Agent content')

    await user.keyboard('{ArrowRight}')
    expectActive(dayTab(), 'Day content')
  })

  it('stays on Day when AI is off and Day is the only tab', async () => {
    mockUseAISettingsContext.mockReturnValue({
      enabled: false,
      isLoading: false,
      reload: async () => {}
    })
    const user = userEvent.setup()
    renderTabs()
    dayTab().focus()

    await user.keyboard('{ArrowRight}')
    expectActive(dayTab(), 'Day content')
    expect(screen.queryByRole('tab', { name: 'Agent' })).not.toBeInTheDocument()
  })
})
