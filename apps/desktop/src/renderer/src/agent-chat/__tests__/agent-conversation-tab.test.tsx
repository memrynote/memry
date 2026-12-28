import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const mockUseAgentOptional = vi.hoisted(() => vi.fn())
const mockLoadConversation = vi.hoisted(() => vi.fn())

vi.mock('../agent-context', () => ({
  useAgentActionsOptional: () => mockUseAgentOptional(),
  useAgentMetaOptional: () => mockUseAgentOptional()?.state ?? null
}))

vi.mock('../conversation-view', () => ({
  ConversationView: ({
    conversationId,
    layout
  }: {
    conversationId: string | null
    layout?: string
  }) => (
    <div data-testid="conversation-view" data-layout={layout}>
      {conversationId}
    </div>
  )
}))

import { AgentConversationTab } from '../agent-conversation-tab'

describe('AgentConversationTab', () => {
  it('uses the workspace conversation layout for popped-out conversations', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        conversations: {
          'conversation-1': { id: 'conversation-1' }
        },
        hydratedConversationIds: ['conversation-1']
      },
      loadConversation: mockLoadConversation
    })

    render(<AgentConversationTab conversationId="conversation-1" />)

    expect(screen.getByTestId('conversation-view')).toHaveTextContent('conversation-1')
    expect(screen.getByTestId('conversation-view')).toHaveAttribute('data-layout', 'workspace')
    expect(mockLoadConversation).not.toHaveBeenCalled()
  })

  it('shows the load-failed text when the conversation cannot be loaded', async () => {
    mockLoadConversation.mockReset()
    mockLoadConversation.mockRejectedValue(new Error('conversation not found'))
    // The provider hands out a new context value on every state change.
    mockUseAgentOptional.mockImplementation(() => ({
      state: { conversations: {}, messagesByConversation: {}, error: 'conversation not found' },
      loadConversation: mockLoadConversation
    }))

    render(<AgentConversationTab conversationId="deleted-conversation" />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load agent conversation')
    expect(screen.queryByTestId('conversation-view')).not.toBeInTheDocument()
    expect(mockLoadConversation).toHaveBeenCalledTimes(1)
    expect(mockLoadConversation).toHaveBeenCalledWith('deleted-conversation', { activate: false })
  })

  it('shows the load-failed text when the load settles without the conversation', async () => {
    mockLoadConversation.mockReset()
    mockLoadConversation.mockResolvedValue(undefined)
    mockUseAgentOptional.mockReturnValue({
      state: { conversations: {}, messagesByConversation: {} },
      loadConversation: mockLoadConversation
    })

    render(<AgentConversationTab conversationId="corrupt-conversation" />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load agent conversation')
  })
})
