import userEvent from '@testing-library/user-event'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUseAISettingsContext = vi.hoisted(() =>
  vi.fn(() => ({ enabled: true, isLoading: false, reload: async () => {} }))
)

vi.mock('@/contexts/tabs', () => ({
  // The transcript keeps its scroll position in tab state; these tests render
  // it outside a tab, where that degrades to no persistence at all.
  useTabActionsOptional: () => null,
  useActiveTab: () => null,
  useTabs: () => ({ openTab: vi.fn() })
}))

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => ({ isOpen: true, close: vi.fn() })
}))

vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: mockUseAISettingsContext
}))

const api = vi.hoisted(() => ({
  getWindowId: vi.fn(),
  getBackendStatuses: vi.fn(),
  getDisclosureState: vi.fn(),
  listConversations: vi.fn(),
  setStreamTarget: vi.fn(),
  onEvent: vi.fn(),
  onConversationsChanged: vi.fn()
}))

vi.mock('@/services/agent-service', () => ({ agentService: api }))

import { AgentFeatureProvider } from '../agent-feature-provider'
import { SidebarTabs } from '../sidebar-tabs'

function renderApp() {
  return render(
    <AgentFeatureProvider>
      <SidebarTabs>
        {{
          day: <div>Day content</div>,
          agent: <div>Agent content</div>
        }}
      </SidebarTabs>
    </AgentFeatureProvider>
  )
}

describe('AgentFeatureProvider', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    // The Tauri build has no `window.api.agent`; the provider reaches the agent through its service.
    delete (window.api as unknown as Record<string, unknown>).agent
    api.getWindowId.mockResolvedValue({ windowId: 'window-1' })
    api.getBackendStatuses.mockResolvedValue({})
    api.getDisclosureState.mockResolvedValue({ accepted: false })
    api.listConversations.mockResolvedValue([])
    api.setStreamTarget.mockResolvedValue({ ok: true })
    api.onEvent.mockReturnValue(() => {})
    api.onConversationsChanged.mockReturnValue(() => {})
    mockUseAISettingsContext.mockReturnValue({
      enabled: true,
      isLoading: false,
      reload: async () => {}
    })
  })

  it('opens the agent panel on the first click of the agent tab', async () => {
    const user = userEvent.setup()
    renderApp()

    expect(screen.getByText('Day content')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Agent' }))

    expect(screen.getByText('Agent content')).toBeInTheDocument()
  })

  it('defers the agent bootstrap until an agent surface is opened', async () => {
    const user = userEvent.setup()
    renderApp()

    expect(api.listConversations).not.toHaveBeenCalled()
    expect(api.onEvent).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'Agent' }))

    await waitFor(() => expect(api.listConversations).toHaveBeenCalled())
    expect(api.onEvent).toHaveBeenCalled()
  })
})
