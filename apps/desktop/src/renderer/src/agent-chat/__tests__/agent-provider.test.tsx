import { act, renderHook, waitFor } from '@testing-library/react'
import { useMemo, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  AgentBackendStatus,
  BackendStatusesResponse,
  Conversation,
  Message
} from '@memry/contracts/ipc-agent'

const t = (key: string) => key

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t })
}))

const service = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('@/services/agent-service', () => ({
  get agentService() {
    return service.current
  }
}))

import { VaultScopeProvider } from '@/contexts/vault-scope'
import {
  AgentProvider,
  useAgentActions,
  useAgentApprovals,
  useAgentMessages,
  useAgentMeta
} from '../agent-context'

function useAgent() {
  const actions = useAgentActions()
  const meta = useAgentMeta()
  const pendingApprovals = useAgentApprovals()
  const messagesByConversation = useAgentMessages()
  return useMemo(
    () => ({
      ...actions,
      state: {
        ...meta,
        pendingApprovals,
        messagesByConversation
      }
    }),
    [actions, meta, pendingApprovals, messagesByConversation]
  )
}

const claudeStatus: AgentBackendStatus = {
  backend: 'claude_cli',
  available: true,
  version: '2.1.0',
  minimumRequired: '2.1.0',
  reason: null,
  detail: null
}

const backendStatuses: BackendStatusesResponse = {
  claude_cli: claudeStatus,
  codex_cli: {
    backend: 'codex_cli',
    available: true,
    version: '0.130.0',
    minimumRequired: '0.130.0',
    reason: null,
    detail: null
  },
  antigravity_cli: {
    backend: 'antigravity_cli',
    available: false,
    version: null,
    minimumRequired: '1.2.7',
    reason: 'missing_binary',
    detail: null
  },
  local_openai_compatible: {
    backend: 'local_openai_compatible',
    available: true,
    reason: null,
    detail: 'http://localhost:11434/v1'
  }
}

const conversation: Conversation = {
  id: 'conversation-1',
  vaultId: 'vault-1',
  title: 'Planning',
  backend: 'claude_cli',
  backendModel: null,
  trustList: [],
  pinned: false,
  vectorClock: {},
  fieldClocks: {},
  createdAt: 100,
  updatedAt: 100,
  deletedAt: null,
  lastSyncedAt: null
}

const message: Message = {
  id: 'message-1',
  conversationId: conversation.id,
  role: 'assistant',
  content: { role: 'assistant', data: { text: 'Ready' } },
  toolCallId: null,
  attachments: [],
  status: 'completed',
  vectorClock: {},
  createdAt: 100,
  updatedAt: 100,
  deletedAt: null
}

function wrapper({ children }: { children: ReactNode }) {
  return <AgentProvider>{children}</AgentProvider>
}

describe('AgentProvider', () => {
  let eventHandler: ((event: unknown) => void) | null
  let unsubscribe: ReturnType<typeof vi.fn>
  let agentApi: {
    listConversations: ReturnType<typeof vi.fn>
    createConversation: ReturnType<typeof vi.fn>
    loadConversation: ReturnType<typeof vi.fn>
    sendTurn: ReturnType<typeof vi.fn>
    cancelTurn: ReturnType<typeof vi.fn>
    approveTool: ReturnType<typeof vi.fn>
    editTrustList: ReturnType<typeof vi.fn>
    getBackendStatuses: ReturnType<typeof vi.fn>
    getDisclosureState: ReturnType<typeof vi.fn>
    acceptDisclosure: ReturnType<typeof vi.fn>
    getWindowId: ReturnType<typeof vi.fn>
    setStreamTarget: ReturnType<typeof vi.fn>
    onEvent: ReturnType<typeof vi.fn>
    onConversationsChanged: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    localStorage.clear()
    eventHandler = null
    unsubscribe = vi.fn()
    agentApi = {
      listConversations: vi.fn().mockResolvedValue([conversation]),
      createConversation: vi.fn().mockResolvedValue({ ...conversation, id: 'conversation-2' }),
      loadConversation: vi.fn().mockResolvedValue({ conversation, messages: [message] }),
      sendTurn: vi.fn().mockResolvedValue({ ok: true }),
      cancelTurn: vi.fn().mockResolvedValue({ ok: true }),
      approveTool: vi.fn().mockResolvedValue({ ok: true }),
      editTrustList: vi.fn().mockResolvedValue({
        ...conversation,
        trustList: ['vault_create_task']
      }),
      getBackendStatuses: vi.fn().mockResolvedValue(backendStatuses),
      getDisclosureState: vi.fn().mockResolvedValue({ accepted: false }),
      acceptDisclosure: vi.fn().mockResolvedValue({ accepted: true }),
      getWindowId: vi.fn().mockResolvedValue({ windowId: 'window-1' }),
      setStreamTarget: vi.fn().mockResolvedValue({ ok: true }),
      onEvent: vi.fn((callback: (event: unknown) => void) => {
        eventHandler = callback
        return unsubscribe
      }),
      onConversationsChanged: vi.fn(() => () => {})
    }
    service.current = agentApi
  })

  it('bootstraps state from the agent IPC API', async () => {
    const { result, unmount } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => {
      expect(result.current.state.sourceWindowId).toBe('window-1')
      expect(result.current.state.backendStatuses).toEqual(backendStatuses)
      expect(result.current.state.disclosureAccepted).toBe(false)
      expect(result.current.state.conversations[conversation.id]).toEqual(conversation)
    })

    unmount()
    expect(unsubscribe).toHaveBeenCalled()
  })

  it('reports which conversation this window shows so deltas can be targeted', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() =>
      expect(agentApi.setStreamTarget).toHaveBeenCalledWith(
        { conversationId: null },
        expect.any(Function)
      )
    )

    await act(async () => {
      await result.current.loadConversation(conversation.id)
    })

    await waitFor(() =>
      expect(agentApi.setStreamTarget).toHaveBeenCalledWith(
        { conversationId: conversation.id },
        expect.any(Function)
      )
    )
  })

  it('reports a new conversation before its creator can send the first turn', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })
    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))

    let accept: (value: { ok: boolean }) => void = () => {}
    const report = new Promise<{ ok: boolean }>((resolve) => {
      accept = resolve
    })
    agentApi.setStreamTarget.mockReturnValueOnce(report)

    let created = false
    const creating = (async () => {
      await result.current.createConversation({ backend: 'codex_cli' })
      created = true
    })()
    await waitFor(() =>
      expect(agentApi.setStreamTarget).toHaveBeenCalledWith(
        { conversationId: 'conversation-2' },
        expect.any(Function)
      )
    )
    expect(created).toBe(false)

    await act(async () => {
      accept({ ok: true })
      await creating
    })
    expect(created).toBe(true)
  })

  it('creates the conversation even when its stream-target report fails', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })
    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))
    agentApi.setStreamTarget.mockRejectedValue(new Error('stream target unavailable'))

    let created: Conversation | undefined
    await act(async () => {
      created = await result.current.createConversation({ backend: 'codex_cli' })
    })

    expect(created?.id).toBe('conversation-2')
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conversation-2'))
    expect(result.current.state.error).toBeNull()
  })

  it('keeps bootstrapping when the stream-target report fails', async () => {
    agentApi.setStreamTarget.mockRejectedValue(new Error('stream target unavailable'))

    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))
    expect(agentApi.setStreamTarget).toHaveBeenCalled()
  })

  it('retries backend status bootstrap while lazy agent handlers start', async () => {
    agentApi.getBackendStatuses.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'agent:getBackendStatuses': Error: errors:agent.runtimeStarting"
      )
    )

    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.backendStatuses).toEqual(backendStatuses))
    expect(agentApi.getBackendStatuses).toHaveBeenCalledTimes(2)
  })

  // Regression guard: the retry predicate must key on the code, not on display
  // text. Once the message has been translated for the user there is no English
  // sentence left to match, so matching on rendered text stalls the panel in
  // every non-English locale.
  it('retries bootstrap on the code, not on the rendered sentence', async () => {
    agentApi.getWindowId.mockRejectedValueOnce(new Error('errors:agent.runtimeStarting'))
    agentApi.getBackendStatuses.mockRejectedValueOnce(
      new Error('Der Agent-Runtime startet gerade. Bitte erneut versuchen.')
    )

    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))
    expect(agentApi.getWindowId).toHaveBeenCalledTimes(2)
    expect(agentApi.getBackendStatuses).toHaveBeenCalledTimes(1)
  })

  it('routes conversation actions through the agent IPC API', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))

    await act(async () => {
      await result.current.refreshConversations()
    })
    expect(agentApi.listConversations).toHaveBeenCalledTimes(2)

    let created: Conversation | undefined
    await act(async () => {
      created = await result.current.createConversation({ backend: 'codex_cli' })
    })
    expect(created?.id).toBe('conversation-2')
    expect(agentApi.createConversation).toHaveBeenCalledWith({ backend: 'codex_cli' })
    await waitFor(() => expect(result.current.state.activeConversationId).toBe('conversation-2'))

    await act(async () => {
      await result.current.loadConversation(conversation.id)
    })
    await waitFor(() =>
      expect(result.current.state.messagesByConversation[conversation.id]).toEqual([message])
    )
    expect(result.current.state.activeConversationId).toBe(conversation.id)

    await act(async () => {
      await result.current.loadConversation(conversation.id, { activate: false })
    })
    await waitFor(() =>
      expect(result.current.state.messagesByConversation[conversation.id]).toEqual([message])
    )
    expect(result.current.state.activeConversationId).toBe(conversation.id)

    await act(async () => {
      result.current.clearActiveConversation()
    })
    expect(result.current.state.activeConversationId).toBeNull()
    expect(result.current.state.messagesByConversation[conversation.id]).toEqual([message])

    await act(async () => {
      await result.current.sendTurn({
        conversationId: conversation.id,
        sourceWindowId: 'window-1',
        text: 'Ship it',
        backendOptions: { backend: 'claude_cli', claudeEffort: 'medium' }
      })
    })
    expect(agentApi.sendTurn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: conversation.id, attachments: [] })
    )
  })

  it('routes approval, trust, disclosure, and cancel actions through the agent IPC API', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))

    act(() => {
      eventHandler?.({
        kind: 'tool_call_pending_approval',
        conversationId: conversation.id,
        toolCallId: 'tool-1',
        name: 'vault_create_task',
        args: { title: 'Task' },
        requiresDiff: false,
        previewKind: 'none',
        canAlwaysAllow: true
      })
    })
    expect(result.current.state.pendingApprovals).toHaveLength(1)

    await act(async () => {
      await result.current.approveTool({
        conversationId: conversation.id,
        toolCallId: 'tool-1',
        decision: { kind: 'allow' }
      })
    })
    expect(result.current.state.pendingApprovals).toEqual([])

    await act(async () => {
      await result.current.editTrustList({
        conversationId: conversation.id,
        add: ['vault_create_task']
      })
    })
    expect(result.current.state.conversations[conversation.id].trustList).toEqual([
      'vault_create_task'
    ])

    await act(async () => {
      await result.current.acceptDisclosure()
    })
    expect(result.current.state.disclosureAccepted).toBe(true)

    await act(async () => {
      await result.current.cancelTurn(conversation.id)
    })
    expect(agentApi.cancelTurn).toHaveBeenCalledWith({ conversationId: conversation.id })
  })

  it('surfaces send errors and clears the in-flight flag', async () => {
    agentApi.sendTurn.mockResolvedValueOnce({ ok: false, error: 'busy' })
    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))

    let thrown: unknown
    await act(async () => {
      try {
        await result.current.sendTurn({
          conversationId: conversation.id,
          sourceWindowId: 'window-1',
          text: 'Retry',
          backendOptions: { backend: 'claude_cli', claudeEffort: 'medium' }
        })
      } catch (error) {
        thrown = error
      }
    })

    expect(thrown).toEqual(new Error('busy'))
    expect(result.current.state.inFlight[conversation.id]).toBeUndefined()
    expect(result.current.state.error).toBe('busy')
  })

  it('surfaces action errors from the agent IPC API', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))

    agentApi.listConversations.mockRejectedValueOnce(new Error('list failed'))
    await act(async () => {
      await result.current.refreshConversations()
    })
    expect(result.current.state.error).toBe('list failed')

    agentApi.loadConversation.mockRejectedValueOnce(new Error('load failed'))
    await act(async () => {
      await result.current.loadConversation(conversation.id)
    })
    expect(result.current.state.error).toBe('load failed')

    agentApi.createConversation.mockRejectedValueOnce(new Error('create failed'))
    await act(async () => {
      await expect(result.current.createConversation()).rejects.toThrow('create failed')
    })
    expect(result.current.state.error).toBe('create failed')

    agentApi.cancelTurn.mockRejectedValueOnce(new Error('cancel failed'))
    await act(async () => {
      await result.current.cancelTurn(conversation.id)
    })
    expect(result.current.state.error).toBe('cancel failed')

    agentApi.approveTool.mockRejectedValueOnce(new Error('approval failed'))
    await act(async () => {
      await result.current.approveTool({
        conversationId: conversation.id,
        toolCallId: 'tool-1',
        decision: { kind: 'deny' }
      })
    })
    expect(result.current.state.error).toBe('approval failed')

    agentApi.editTrustList.mockRejectedValueOnce(new Error('trust failed'))
    await act(async () => {
      await result.current.editTrustList({
        conversationId: conversation.id,
        add: ['vault_create_task']
      })
    })
    expect(result.current.state.error).toBe('trust failed')

    agentApi.acceptDisclosure.mockRejectedValueOnce(new Error('disclosure failed'))
    await act(async () => {
      await result.current.acceptDisclosure()
    })
    expect(result.current.state.error).toBe('disclosure failed')
  })

  it('surfaces bootstrap errors from optional startup calls', async () => {
    agentApi.getDisclosureState.mockRejectedValueOnce(new Error('disclosure load failed'))
    agentApi.listConversations.mockRejectedValueOnce(new Error('conversation load failed'))

    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.error).toBe('conversation load failed'))
  })

  it('preserves concurrent streamed messages and unhydrated state when editing trust list', async () => {
    const { result } = renderHook(() => useAgent(), { wrapper })

    await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))

    // Unhydrated conversation: editTrustList updates trustList without fabricating an empty transcript.
    expect(result.current.state.messagesByConversation[conversation.id]).toBeUndefined()
    expect(result.current.state.hydratedConversationIds).not.toContain(conversation.id)

    await act(async () => {
      await result.current.editTrustList({
        conversationId: conversation.id,
        add: ['vault_create_task']
      })
    })

    expect(result.current.state.conversations[conversation.id].trustList).toEqual([
      'vault_create_task'
    ])
    expect(result.current.state.messagesByConversation[conversation.id]).toBeUndefined()
    expect(result.current.state.hydratedConversationIds).not.toContain(conversation.id)

    // Hydrated conversation with concurrent streamed message arriving while editTrustList is in flight.
    await act(async () => {
      await result.current.loadConversation(conversation.id)
    })

    let resolveTrust!: (value: Conversation) => void
    agentApi.editTrustList.mockReturnValueOnce(
      new Promise<Conversation>((resolve) => {
        resolveTrust = resolve
      })
    )

    let trustPromise!: Promise<void>
    act(() => {
      trustPromise = result.current.editTrustList({
        conversationId: conversation.id,
        add: ['vault_update_note']
      })
    })

    const concurrentMessage: Message = {
      ...message,
      id: 'message-concurrent',
      content: { role: 'assistant', data: { text: 'Streamed while saving trust list' } },
      createdAt: 200,
      updatedAt: 200
    }
    act(() => {
      eventHandler?.({ kind: 'message_upserted', message: concurrentMessage })
    })

    await act(async () => {
      resolveTrust({ ...conversation, trustList: ['vault_create_task', 'vault_update_note'] })
      await trustPromise
    })

    expect(result.current.state.conversations[conversation.id].trustList).toEqual([
      'vault_create_task',
      'vault_update_note'
    ])
    expect(result.current.state.messagesByConversation[conversation.id]).toEqual([
      message,
      concurrentMessage
    ])
  })

  it('requires an AgentProvider', () => {
    expect(() => renderHook(() => useAgentActions())).toThrow(
      'useAgentActions must be used within AgentProvider'
    )
    expect(() => renderHook(() => useAgentMeta())).toThrow(
      'useAgentMeta must be used within AgentProvider'
    )
    expect(() => renderHook(() => useAgentApprovals())).toThrow(
      'useAgentApprovals must be used within AgentProvider'
    )
    expect(() => renderHook(() => useAgentMessages())).toThrow(
      'useAgentMessages must be used within AgentProvider'
    )
  })

  describe('assistant text streaming', () => {
    let frames: Array<() => void>

    beforeEach(() => {
      frames = []
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.push(() => callback(0))
        return frames.length
      })
      vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
        frames[handle - 1] = () => {}
      })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    function runFrame(): void {
      act(() => {
        for (const frame of frames.splice(0, frames.length)) frame()
      })
    }

    function delta(text: string) {
      return {
        kind: 'assistant_text_delta',
        conversationId: conversation.id,
        messageId: message.id,
        text
      }
    }

    function streamedText(state: { messagesByConversation: Record<string, Message[]> }): string {
      const target = (state.messagesByConversation[conversation.id] ?? []).find(
        (candidate) => candidate.id === message.id
      )
      if (target?.content.role !== 'assistant') return ''
      return target.content.data.text
    }

    async function mountStreamingConversation() {
      const renders = { count: 0 }
      const { result } = renderHook(
        () => {
          renders.count += 1
          return useAgent()
        },
        { wrapper }
      )

      await waitFor(() => expect(result.current.state.sourceWindowId).toBe('window-1'))
      await act(async () => {
        await result.current.loadConversation(conversation.id)
      })
      await waitFor(() =>
        expect(result.current.state.messagesByConversation[conversation.id]).toHaveLength(1)
      )

      return { renders, result }
    }

    it("applies the deltas that arrive over this window's stream channel", async () => {
      const { result } = await mountStreamingConversation()
      const [, onStream] = agentApi.setStreamTarget.mock.lastCall ?? []

      act(() => {
        ;(onStream as (event: unknown) => void)(delta('streamed'))
      })
      runFrame()

      expect(streamedText(result.current.state)).toBe('Readystreamed')
    })

    it('coalesces a burst of deltas into a single commit without dropping a token', async () => {
      const { renders, result } = await mountStreamingConversation()
      const tokens = Array.from({ length: 200 }, (_, index) => `tok${index} `)
      const rendersBeforeStream = renders.count

      for (const token of tokens) {
        act(() => {
          eventHandler?.(delta(token))
        })
      }

      // Every token used to dispatch on its own, re-rendering every consumer of
      // the agent context once per token.
      expect(renders.count).toBe(rendersBeforeStream)

      runFrame()

      expect(renders.count).toBe(rendersBeforeStream + 1)
      expect(streamedText(result.current.state)).toBe(`Ready${tokens.join('')}`)
    })

    it('keeps committing partial text while the turn is still streaming', async () => {
      const { result } = await mountStreamingConversation()

      for (const token of ['alpha ', 'beta ']) {
        act(() => {
          eventHandler?.(delta(token))
        })
      }
      runFrame()
      expect(streamedText(result.current.state)).toBe('Readyalpha beta ')

      for (const token of ['gamma ', 'delta']) {
        act(() => {
          eventHandler?.(delta(token))
        })
      }
      runFrame()
      expect(streamedText(result.current.state)).toBe('Readyalpha beta gamma delta')
    })

    it('drains buffered deltas before the next non-delta event is applied', async () => {
      const { result } = await mountStreamingConversation()

      act(() => {
        eventHandler?.(delta('one '))
        eventHandler?.(delta('two '))
      })

      act(() => {
        eventHandler?.({
          kind: 'turn_completed',
          conversationId: conversation.id,
          turnId: 'turn-1'
        })
      })

      // No frame ran, yet the buffered text must already be in state: a later
      // event must never be applied ahead of text that arrived before it.
      expect(streamedText(result.current.state)).toBe('Readyone two ')
      expect(result.current.state.inFlight[conversation.id]).toBeUndefined()

      runFrame()
      expect(streamedText(result.current.state)).toBe('Readyone two ')
    })

    it('keeps interleaved messages in arrival order', async () => {
      const { result } = await mountStreamingConversation()

      act(() => {
        eventHandler?.({
          kind: 'message_upserted',
          message: {
            ...message,
            id: 'message-2',
            content: { role: 'assistant', data: { text: '' } },
            status: 'streaming',
            createdAt: 200,
            updatedAt: 200
          }
        })
      })

      act(() => {
        eventHandler?.(delta('a'))
        eventHandler?.({
          kind: 'assistant_text_delta',
          conversationId: conversation.id,
          messageId: 'message-2',
          text: 'x'
        })
        eventHandler?.(delta('b'))
        eventHandler?.({
          kind: 'assistant_text_delta',
          conversationId: conversation.id,
          messageId: 'message-2',
          text: 'y'
        })
      })

      runFrame()

      const messages = result.current.state.messagesByConversation[conversation.id]
      const second = messages.find((candidate) => candidate.id === 'message-2')
      expect(streamedText(result.current.state)).toBe('Readyab')
      expect(second?.content.role === 'assistant' ? second.content.data.text : null).toBe('xy')
    })
  })

  describe('conversation recovery across restart', () => {
    it('restores the last active conversation for the same vault after remount', async () => {
      const vaultOneWrapper = ({ children }: { children: ReactNode }) => (
        <VaultScopeProvider vaultPath="/vault/one">
          <AgentProvider>{children}</AgentProvider>
        </VaultScopeProvider>
      )

      const first = renderHook(() => useAgent(), { wrapper: vaultOneWrapper })
      await waitFor(() =>
        expect(first.result.current.state.conversations[conversation.id]).toEqual(conversation)
      )

      await act(async () => {
        await first.result.current.loadConversation(conversation.id)
      })
      expect(first.result.current.state.activeConversationId).toBe(conversation.id)
      first.unmount()

      agentApi.loadConversation.mockClear()

      const reopened = renderHook(() => useAgent(), { wrapper: vaultOneWrapper })
      await waitFor(() => {
        expect(reopened.result.current.state.activeConversationId).toBe(conversation.id)
        expect(reopened.result.current.state.messagesByConversation[conversation.id]).toEqual([
          message
        ])
      })
      expect(agentApi.loadConversation).toHaveBeenCalledWith({ id: conversation.id })
      reopened.unmount()

      agentApi.loadConversation.mockClear()

      // A different vault must never inherit /vault/one's active conversation.
      const vaultTwoWrapper = ({ children }: { children: ReactNode }) => (
        <VaultScopeProvider vaultPath="/vault/two">
          <AgentProvider>{children}</AgentProvider>
        </VaultScopeProvider>
      )
      const otherVault = renderHook(() => useAgent(), { wrapper: vaultTwoWrapper })
      await waitFor(() =>
        expect(otherVault.result.current.state.conversations[conversation.id]).toEqual(conversation)
      )
      expect(otherVault.result.current.state.activeConversationId).toBeNull()
      expect(agentApi.loadConversation).not.toHaveBeenCalled()
    })

    it('does not re-open a conversation that was explicitly cleared before restart', async () => {
      const vaultWrapper = ({ children }: { children: ReactNode }) => (
        <VaultScopeProvider vaultPath="/vault/one">
          <AgentProvider>{children}</AgentProvider>
        </VaultScopeProvider>
      )

      const first = renderHook(() => useAgent(), { wrapper: vaultWrapper })
      await waitFor(() =>
        expect(first.result.current.state.conversations[conversation.id]).toEqual(conversation)
      )
      await act(async () => {
        await first.result.current.loadConversation(conversation.id)
      })
      act(() => {
        first.result.current.clearActiveConversation()
      })
      first.unmount()

      agentApi.loadConversation.mockClear()

      const reopened = renderHook(() => useAgent(), { wrapper: vaultWrapper })
      await waitFor(() =>
        expect(reopened.result.current.state.conversations[conversation.id]).toEqual(conversation)
      )
      expect(reopened.result.current.state.activeConversationId).toBeNull()
      expect(agentApi.loadConversation).not.toHaveBeenCalled()
    })

    it('refreshes backend statuses and restores persisted conversation when history becomes persisted', async () => {
      let onConversationsChangedCb: ((payload: { conversationId: string }) => void) | null = null
      agentApi.onConversationsChanged.mockImplementation(
        (cb: (payload: { conversationId: string }) => void) => {
          onConversationsChangedCb = cb
          return () => {}
        }
      )

      const vaultWrapper = ({ children }: { children: ReactNode }) => (
        <VaultScopeProvider vaultPath="/vault/one">
          <AgentProvider>{children}</AgentProvider>
        </VaultScopeProvider>
      )

      // First run: activate conversation-1 so it is persisted for /vault/one.
      const first = renderHook(() => useAgent(), { wrapper: vaultWrapper })
      await waitFor(() =>
        expect(first.result.current.state.conversations[conversation.id]).toEqual(conversation)
      )
      await act(async () => {
        await first.result.current.loadConversation(conversation.id)
      })
      first.unmount()

      // Second run: vault opens before keychain/master key is ready -> ephemeral, empty list.
      agentApi.listConversations.mockResolvedValueOnce([])
      agentApi.getBackendStatuses.mockResolvedValueOnce({
        ...backendStatuses,
        historyPersisted: false
      })
      agentApi.loadConversation.mockClear()

      const reopened = renderHook(() => useAgent(), { wrapper: vaultWrapper })
      await waitFor(() =>
        expect(reopened.result.current.state.backendStatuses?.historyPersisted).toBe(false)
      )
      expect(reopened.result.current.state.activeConversationId).toBeNull()

      // Master key becomes available -> store moves to disk and notifies conversations changed.
      agentApi.listConversations.mockResolvedValueOnce([conversation])
      agentApi.getBackendStatuses.mockResolvedValueOnce({
        ...backendStatuses,
        historyPersisted: true
      })

      await act(async () => {
        onConversationsChangedCb?.({ conversationId: '' })
      })

      await waitFor(() => {
        expect(reopened.result.current.state.backendStatuses?.historyPersisted).toBe(true)
        expect(reopened.result.current.state.activeConversationId).toBe(conversation.id)
      })
    })

    it('does not let an in-flight auto-restore hijack a newer selection or fire twice', async () => {
      const vaultWrapper = ({ children }: { children: ReactNode }) => (
        <VaultScopeProvider vaultPath="/vault/one">
          <AgentProvider>{children}</AgentProvider>
        </VaultScopeProvider>
      )

      localStorage.setItem('memry:agent-active-conversation:/vault/one', conversation.id)

      let resolveRestore: (value: {
        conversation: Conversation
        messages: Message[]
      }) => void = () => {}
      const pendingRestore = new Promise<{ conversation: Conversation; messages: Message[] }>(
        (resolve) => {
          resolveRestore = resolve
        }
      )
      agentApi.loadConversation.mockReturnValueOnce(pendingRestore)

      const reopened = renderHook(() => useAgent(), { wrapper: vaultWrapper })
      await waitFor(() => expect(agentApi.loadConversation).toHaveBeenCalledTimes(1))

      // An overlapping refresh while auto-restore is pending must not trigger a duplicate restore.
      await act(async () => {
        await reopened.result.current.refreshConversations()
      })
      expect(agentApi.loadConversation).toHaveBeenCalledTimes(1)

      // User clears the active conversation while auto-restore is still in flight.
      act(() => {
        reopened.result.current.clearActiveConversation()
      })
      expect(localStorage.getItem('memry:agent-active-conversation:/vault/one')).toBeNull()

      // When the stale auto-restore finally resolves, it must not hijack activeConversationId or localStorage.
      await act(async () => {
        resolveRestore({ conversation, messages: [message] })
        await pendingRestore
      })

      expect(reopened.result.current.state.activeConversationId).toBeNull()
      expect(localStorage.getItem('memry:agent-active-conversation:/vault/one')).toBeNull()
    })
  })
})
