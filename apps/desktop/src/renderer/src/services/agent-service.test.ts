import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentEvent } from '@memry/contracts/ipc-agent'

const mocks = vi.hoisted(() => ({
  commands: {
    agentListConversations: vi.fn(),
    agentGetBackendStatuses: vi.fn(),
    agentLoadConversation: vi.fn(),
    agentSendTurn: vi.fn(),
    agentApproveTool: vi.fn(),
    agentGetMessage: vi.fn(),
    agentGetConversation: vi.fn(),
    agentGetToolCall: vi.fn(),
    agentSetStreamTarget: vi.fn(),
    agentEditTrustList: vi.fn(),
    agentGetDisclosureState: vi.fn(),
    agentAcceptDisclosure: vi.fn()
  },
  listeners: new Map<string, (event: { payload: unknown }) => void>()
}))

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    constructor(readonly onmessage: (message: unknown) => void) {}
  }
}))

vi.mock('../../../generated/bindings', () => {
  const event = (name: string) => ({
    listen: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
      mocks.listeners.set(name, handler)
      return () => mocks.listeners.delete(name)
    })
  })
  return {
    commands: mocks.commands,
    // A fresh event object per read: each subscription gets its own listener here, as it did before
    // subscribeToEvent shared one per event object (#7595). The tests drop main's listeners between
    // tests, and a subscription an earlier test left would otherwise hold the shared one.
    events: {
      get agentMessageUpsertedEvent() {
        return event('message')
      },
      get agentConversationUpdatedEvent() {
        return event('conversation')
      },
      get agentEventEmittedEvent() {
        return event('card')
      },
      get agentTurnEndedEvent() {
        return event('turn')
      },
      get agentConversationsChangedEvent() {
        return event('conversations')
      }
    }
  }
})

import { agentService } from './agent-service'

const conversationView = {
  id: 'conversation-1',
  vaultId: 'vault-1',
  title: 'Planning',
  backend: 'codex_cli',
  backendModel: null,
  trustList: [],
  pinned: false,
  createdAt: 1,
  updatedAt: 2
}

const messageView = {
  id: 'message-1',
  conversationId: 'conversation-1',
  role: 'assistant',
  content: { role: 'assistant', data: { text: '' } },
  toolCallId: null,
  attachments: [],
  status: 'streaming',
  createdAt: 1,
  updatedAt: 1
}

function emit(name: string, payload: unknown): void {
  const listener = mocks.listeners.get(name)
  if (!listener) throw new Error(`nobody listens to ${name}`)
  listener({ payload })
}

/** Subscribes, waits until every listener is live, and returns what reached the callback. */
async function subscribe(): Promise<AgentEvent[]> {
  const received: AgentEvent[] = []
  agentService.onEvent((event) => received.push(event))
  await vi.waitFor(() => expect(mocks.listeners.size).toBe(4))
  return received
}

async function openStream(onEvent: (event: AgentEvent) => void): Promise<(event: unknown) => void> {
  mocks.commands.agentSetStreamTarget.mockResolvedValue({ ok: true })
  await agentService.setStreamTarget({ conversationId: 'conversation-1' }, onEvent)
  const [conversationId, channel] = mocks.commands.agentSetStreamTarget.mock.lastCall ?? []
  expect(conversationId).toBe('conversation-1')
  return (channel as { onmessage: (event: unknown) => void }).onmessage
}

describe('agentService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
  })

  it('reads conversations and messages as the contract records the reducer holds', async () => {
    mocks.commands.agentListConversations.mockResolvedValue([conversationView])
    mocks.commands.agentLoadConversation.mockResolvedValue({
      conversation: conversationView,
      messages: [messageView]
    })

    await expect(agentService.listConversations()).resolves.toEqual([
      {
        ...conversationView,
        vectorClock: {},
        fieldClocks: {},
        deletedAt: null,
        lastSyncedAt: null
      }
    ])
    expect(mocks.commands.agentListConversations).toHaveBeenCalledWith(null)

    const loaded = await agentService.loadConversation({ id: 'conversation-1' })
    expect(loaded.messages).toEqual([{ ...messageView, vectorClock: {}, deletedAt: null }])
  })

  it('answers sendTurn in the Electron envelope, keeping only a turn_in_flight reason', async () => {
    mocks.commands.agentSendTurn
      .mockResolvedValueOnce({ ok: true, error: null, turnId: 'turn-1', reason: null })
      .mockResolvedValueOnce({ ok: false, error: 'busy', turnId: null, reason: 'turn_in_flight' })
    const request = {
      conversationId: 'conversation-1',
      sourceWindowId: 'main',
      text: 'hi',
      attachments: [],
      backendOptions: { backend: 'claude_cli' as const, claudeEffort: 'xhigh' as const }
    }

    await expect(agentService.sendTurn(request)).resolves.toEqual({ ok: true, turnId: 'turn-1' })
    await expect(agentService.sendTurn(request)).resolves.toEqual({
      ok: false,
      error: 'busy',
      reason: 'turn_in_flight'
    })
    expect(mocks.commands.agentSendTurn).toHaveBeenCalledWith(request)
  })

  it('reads the backend statuses from Rust', async () => {
    const unavailable = (backend: string) => ({
      backend,
      available: false,
      reason: 'missing_binary',
      detail: null,
      version: null,
      minimumRequired: null
    })
    const statuses = {
      claude_cli: unavailable('claude_cli'),
      codex_cli: unavailable('codex_cli'),
      antigravity_cli: unavailable('antigravity_cli'),
      local_openai_compatible: unavailable('local_openai_compatible'),
      historyPersisted: true
    }
    mocks.commands.agentGetBackendStatuses.mockResolvedValue(statuses)

    await expect(agentService.getBackendStatuses()).resolves.toEqual(statuses)
    expect(mocks.commands.agentGetBackendStatuses).toHaveBeenCalledTimes(1)
  })

  it('reads and accepts the disclosure through the Rust commands', async () => {
    mocks.commands.agentGetDisclosureState.mockResolvedValue({ accepted: false })
    mocks.commands.agentAcceptDisclosure.mockResolvedValue({ accepted: true })

    await expect(agentService.getDisclosureState()).resolves.toEqual({ accepted: false })
    await expect(agentService.acceptDisclosure()).resolves.toEqual({ accepted: true })
  })

  it('edits a conversation trust list and answers the stored conversation', async () => {
    mocks.commands.agentEditTrustList.mockResolvedValueOnce({
      ...conversationView,
      trustList: ['vault_create_task']
    })
    mocks.commands.agentEditTrustList.mockResolvedValueOnce(null)
    const input = { conversationId: 'conversation-1', add: ['vault_create_task'] }

    await expect(agentService.editTrustList(input)).resolves.toMatchObject({
      id: 'conversation-1',
      backend: 'codex_cli',
      trustList: ['vault_create_task'],
      vectorClock: {}
    })
    expect(mocks.commands.agentEditTrustList).toHaveBeenCalledWith(input)
    await expect(agentService.editTrustList(input)).resolves.toBeNull()
  })

  it('reads back the message a notice names and holds later deltas until it is delivered', async () => {
    const received = await subscribe()
    let answer: (view: typeof messageView) => void = () => {}
    mocks.commands.agentGetMessage.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    const stream = await openStream((event) => received.push(event))

    emit('message', { conversationId: 'conversation-1', messageId: 'message-1' })
    stream({
      kind: 'assistant_text_delta',
      conversationId: 'conversation-1',
      messageId: 'message-1',
      text: 'Hel'
    })
    await Promise.resolve()
    expect(received).toEqual([])

    answer(messageView)
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(mocks.commands.agentGetMessage).toHaveBeenCalledWith('conversation-1', 'message-1')
    expect(received.map((event) => event.kind)).toEqual([
      'message_upserted',
      'assistant_text_delta'
    ])
  })

  it('maps turn ends and reads a card its arguments, dropping a card that already settled', async () => {
    const received = await subscribe()
    mocks.commands.agentGetToolCall
      .mockResolvedValueOnce({ name: 'vault_create_task', args: { title: 'Ship' } })
      .mockRejectedValueOnce(new Error('No approval is pending for this tool call.'))
    const card = {
      kind: 'tool_call_pending_approval',
      conversationId: 'conversation-1',
      name: 'vault_create_task',
      requiresDiff: false,
      previewKind: 'none',
      canAlwaysAllow: true,
      reviewTarget: null
    }

    emit('card', { ...card, toolCallId: 'call-1' })
    emit('card', { ...card, toolCallId: 'call-2' })
    emit('turn', {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      outcome: 'error',
      message: 'CLI exited'
    })

    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received).toEqual([
      { ...card, toolCallId: 'call-1', args: { title: 'Ship' } },
      {
        kind: 'turn_error',
        conversationId: 'conversation-1',
        turnId: 'turn-1',
        message: 'CLI exited'
      }
    ])
  })

  it('reads back the conversation an update names', async () => {
    const received = await subscribe()
    mocks.commands.agentGetConversation.mockResolvedValue({ ...conversationView, title: 'Renamed' })

    emit('conversation', { conversationId: 'conversation-1' })

    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]).toMatchObject({
      kind: 'conversation_updated',
      conversation: { id: 'conversation-1', title: 'Renamed' }
    })
  })
})
