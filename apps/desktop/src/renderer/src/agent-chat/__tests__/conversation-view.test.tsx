import { fireEvent, render, screen } from '@testing-library/react'
import { useImperativeHandle } from 'react'
import { describe, expect, it, vi } from 'vitest'

const mockUseAgentOptional = vi.hoisted(() => vi.fn())

vi.mock('../agent-context', () => ({
  useAgentActionsOptional: () => mockUseAgentOptional(),
  useAgentMetaOptional: () => mockUseAgentOptional()?.state ?? null,
  useAgentApprovalsOptional: () => mockUseAgentOptional()?.state?.pendingApprovals ?? null,
  useAgentMessagesOptional: () => mockUseAgentOptional()?.state?.messagesByConversation ?? null
}))

const mockComposerSend = vi.hoisted(() => vi.fn())

vi.mock('../composer', () => ({
  Composer: ({ ref }: { ref?: React.Ref<{ send: (text: string) => Promise<void> }> }) => {
    useImperativeHandle(ref, () => ({ send: mockComposerSend }))
    return <div data-testid="composer" />
  }
}))

vi.mock('../conversation-header', () => ({
  ConversationHeader: () => <div data-testid="conversation-header" />
}))

import { ConversationView } from '../conversation-view'

describe('ConversationView', () => {
  it('shows the loading state while the agent provider is unavailable', () => {
    mockUseAgentOptional.mockReturnValue(null)

    render(<ConversationView conversationId="conversation-1" />)

    expect(screen.getByText('Conversation loading...')).toBeInTheDocument()
  })

  it('shows the loading state for an unknown conversation id', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        sourceWindowId: 'window-1',
        conversations: {},
        messagesByConversation: {},
        inFlight: {}
      },
      cancelTurn: vi.fn()
    })

    render(<ConversationView conversationId="missing-conversation" />)

    expect(screen.getByText('Conversation loading...')).toBeInTheDocument()
  })

  it('keeps the workspace scrollbar full-width while centering chat content', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        sourceWindowId: 'window-1',
        conversations: {
          'conversation-1': {
            id: 'conversation-1',
            title: 'Planning'
          }
        },
        messagesByConversation: {
          'conversation-1': []
        },
        inFlight: {}
      },
      cancelTurn: vi.fn()
    })

    render(<ConversationView conversationId="conversation-1" layout="workspace" />)

    const scrollRegion = screen.getByRole('log')
    expect(scrollRegion).toHaveClass('overflow-y-auto')
    expect(scrollRegion).not.toHaveClass('max-w-[640px]')

    const messageShell = scrollRegion.firstElementChild
    expect(messageShell).toHaveClass('max-w-[64rem]', 'px-8', 'lg:px-24')
    expect(messageShell?.firstElementChild).toHaveClass('max-w-[640px]', 'px-2')

    expect(screen.queryByTestId('conversation-header')).not.toBeInTheDocument()

    const composer = screen.getByTestId('composer')
    expect(composer.parentElement).toHaveClass('max-w-[640px]')
    expect(composer.parentElement?.parentElement).toHaveClass('max-w-[64rem]', 'pb-10')
  })

  it('keeps the conversation title and aligns messages with the composer in the right sidebar layout', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        sourceWindowId: 'window-1',
        conversations: {
          'conversation-1': {
            id: 'conversation-1',
            title: 'Planning'
          }
        },
        messagesByConversation: {
          'conversation-1': []
        },
        inFlight: {}
      },
      cancelTurn: vi.fn()
    })

    render(<ConversationView conversationId="conversation-1" />)

    expect(screen.getByTestId('conversation-header')).toBeInTheDocument()

    const scrollRegion = screen.getByRole('log')
    expect(scrollRegion.firstElementChild).toHaveClass('px-2')
  })

  it('cancels an in-flight turn from Escape', () => {
    const cancelTurn = vi.fn()
    mockUseAgentOptional.mockReturnValue({
      state: {
        sourceWindowId: 'window-1',
        conversations: {
          'conversation-1': {
            id: 'conversation-1',
            title: 'Planning'
          }
        },
        messagesByConversation: {
          'conversation-1': []
        },
        inFlight: { 'conversation-1': true }
      },
      cancelTurn
    })

    render(<ConversationView conversationId="conversation-1" />)

    fireEvent.keyDown(screen.getByRole('region', { name: 'Agent chat' }), { key: 'Escape' })

    expect(cancelTurn).toHaveBeenCalledWith('conversation-1')
  })

  it('continues a turn stopped at the step limit with a normal message', () => {
    const stopped = {
      id: 'message-1',
      conversationId: 'conversation-1',
      role: 'assistant',
      content: { role: 'assistant', data: { text: 'Done: A. Left: B.', stepLimitReached: true } },
      toolCallId: null,
      attachments: [],
      status: 'completed',
      vectorClock: {},
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null
    }
    const agentWith = (inFlight: boolean, messages: unknown[]) => ({
      state: {
        sourceWindowId: 'window-1',
        conversations: { 'conversation-1': { id: 'conversation-1', title: 'Planning' } },
        messagesByConversation: { 'conversation-1': messages },
        inFlight: { 'conversation-1': inFlight }
      },
      cancelTurn: vi.fn()
    })

    const toolRow = {
      ...stopped,
      id: 'tool-1',
      role: 'tool_result',
      content: { role: 'tool_result', data: { ok: true } },
      toolCallId: 'call-1',
      createdAt: 2
    }
    mockUseAgentOptional.mockReturnValue(agentWith(false, [stopped, toolRow]))
    const { rerender } = render(<ConversationView conversationId="conversation-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(mockComposerSend).toHaveBeenCalledWith('Continue')

    mockUseAgentOptional.mockReturnValue(agentWith(true, [stopped]))
    rerender(<ConversationView conversationId="conversation-1" />)
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()

    const later = {
      ...stopped,
      id: 'message-2',
      content: { role: 'assistant', data: { text: 'Next' } }
    }
    mockUseAgentOptional.mockReturnValue(agentWith(false, [stopped, later]))
    rerender(<ConversationView conversationId="conversation-1" />)
    expect(screen.getByText('Stopped at the step limit.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()
  })

  it('shows recent conversations when no conversation is active and loads one on click', () => {
    const loadConversation = vi.fn()
    mockUseAgentOptional.mockReturnValue({
      state: {
        sourceWindowId: 'window-1',
        conversations: {
          'conv-older': { id: 'conv-older', title: 'Older chat', updatedAt: 100 },
          'conv-newer': { id: 'conv-newer', title: 'Recent chat', updatedAt: 500 }
        },
        messagesByConversation: {},
        inFlight: {}
      },
      loadConversation,
      cancelTurn: vi.fn()
    })

    render(<ConversationView conversationId={null} />)

    const historyNav = screen.getByRole('navigation', { name: 'Conversation history' })
    const buttons = Array.from(historyNav.querySelectorAll('button'))
    expect(buttons.map((button) => button.textContent)).toEqual(['Recent chat', 'Older chat'])

    fireEvent.click(buttons[0])
    expect(loadConversation).toHaveBeenCalledWith('conv-newer')
  })

  it('omits the recent conversations section when no saved conversations exist', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        sourceWindowId: 'window-1',
        conversations: {},
        messagesByConversation: {},
        inFlight: {}
      },
      loadConversation: vi.fn(),
      cancelTurn: vi.fn()
    })

    render(<ConversationView conversationId={null} />)

    expect(
      screen.queryByRole('navigation', { name: 'Conversation history' })
    ).not.toBeInTheDocument()
  })
})
