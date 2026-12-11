import { Channel } from '@tauri-apps/api/core'

import type {
  AgentBackendId,
  AgentEvent,
  ApproveToolDecision,
  ApproveToolRequest,
  BackendStatusesResponse,
  Conversation,
  Message,
  MessageAttachment,
  MessageContent,
  MessageRole,
  MessageStatus,
  SendTurnRequest,
  SendTurnResponse
} from '@memry/contracts/ipc-agent'

import {
  commands,
  events,
  type AgentEventEmittedEvent,
  type AgentTurnEndedEvent,
  type ApproveToolDecision as ToolDecision,
  type ConversationView,
  type MessageView,
  type StreamEvent,
  type Value
} from '../../../generated/bindings'
import { createLogger } from '../lib/logger'
import { subscribeToEvent } from './tauri-event'

const log = createLogger('AgentService')

/** The renderer never reads the sync clocks the view leaves out. */
function toConversation(view: ConversationView): Conversation {
  return {
    ...view,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Rust store writes only AgentBackendId values; Electron casts the same column (conversation-store.ts:70)
    backend: view.backend as AgentBackendId,
    vectorClock: {},
    fieldClocks: {},
    deletedAt: null,
    lastSyncedAt: null
  }
}

function toMessage(view: MessageView): Message {
  return {
    ...view,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- columns the Rust store writes from the MessageSchema enums and JSON shapes, as Electron's message store reads them
    role: view.role as MessageRole,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see `role`
    content: view.content as MessageContent,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see `role`
    attachments: view.attachments as MessageAttachment[],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see `role`
    status: view.status as MessageStatus,
    vectorClock: {},
    deletedAt: null
  }
}

function toToolDecision(decision: ApproveToolDecision): ToolDecision {
  if (decision.kind !== 'edit_allow') return decision
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the card's edited arguments are parsed JSON
  return { kind: 'edit_allow', editedArgs: decision.editedArgs as Value }
}

function turnEnded({ conversationId, turnId, outcome, message }: AgentTurnEndedEvent): AgentEvent {
  if (outcome === 'completed') return { kind: 'turn_completed', conversationId, turnId }
  if (outcome === 'cancelled') return { kind: 'turn_cancelled', conversationId, turnId }
  return { kind: 'turn_error', conversationId, turnId, message: message ?? '' }
}

/** The all-window card event leaves out the tool arguments; a card that settled meanwhile is gone. */
async function withToolArgs(event: AgentEventEmittedEvent): Promise<AgentEvent> {
  if (event.kind !== 'tool_call_pending_approval') return event
  const call = await commands.agentGetToolCall(event.conversationId, event.toolCallId)
  return { ...event, args: call.args }
}

/**
 * Every agent event this page receives goes through one lane. Rust names a message, a
 * conversation or an approval card by id and the page reads it back, while a stream delta
 * arrives whole. The reducer drops a delta whose message it does not hold yet, so a delta
 * handed over before the read of its message resolves would lose the first tokens. Each event
 * therefore waits for the reads of the events that arrived before it.
 */
let lane: Promise<void> = Promise.resolve()

type ReadEvent = () => AgentEvent | Promise<AgentEvent>

async function readThenDeliver(
  read: ReadEvent,
  deliver: (event: AgentEvent) => void
): Promise<void> {
  let event: AgentEvent
  try {
    event = await read()
    log.info('flake3967 lane read done', event.kind)
  } catch (error) {
    log.warn('agent event dropped: its record could not be read', error)
    return
  }
  deliver(event)
}

function deliverInOrder(read: ReadEvent, deliver: (event: AgentEvent) => void): void {
  lane = lane
    .then(() => readThenDeliver(read, deliver))
    .catch((error: unknown) => log.error('agent event handler failed', error))
}

/**
 * Agent Chat over its Rust commands and events, in the shape of Electron's `window.api.agent`
 * (`apps/desktop/src/preload/api/agent.ts`).
 */
export const agentService = {
  listConversations: async (input?: { vaultId?: string }): Promise<Conversation[]> =>
    (await commands.agentListConversations(input?.vaultId ?? null)).map(toConversation),

  createConversation: async (input?: {
    vaultId?: string
    backend?: AgentBackendId
    backendModel?: string | null
  }): Promise<Conversation> =>
    toConversation(
      await commands.agentCreateConversation(
        input?.vaultId ?? null,
        input?.backend ?? null,
        input?.backendModel ?? null
      )
    ),

  loadConversation: async (input: {
    id: string
  }): Promise<{ conversation: Conversation | null; messages: Message[] }> => {
    const { conversation, messages } = await commands.agentLoadConversation(input.id)
    return {
      conversation: conversation ? toConversation(conversation) : null,
      messages: messages.map(toMessage)
    }
  },

  sendTurn: async (input: SendTurnRequest): Promise<SendTurnResponse> => {
    log.info('flake3967 sendTurn invoke', input.conversationId)
    const { ok, error, turnId, reason } = await commands.agentSendTurn(input)
    log.info('flake3967 sendTurn resolved', ok)
    return {
      ok,
      ...(error ? { error } : {}),
      ...(turnId ? { turnId } : {}),
      ...(reason === 'turn_in_flight' ? { reason } : {})
    }
  },

  cancelTurn: (input: { conversationId: string }): Promise<{ ok: boolean }> =>
    commands.agentCancelTurn(input.conversationId),

  approveTool: (input: ApproveToolRequest): Promise<{ ok: boolean }> =>
    commands.agentApproveTool(
      input.conversationId,
      input.toolCallId,
      toToolDecision(input.decision)
    ),

  editTrustList: async (input: {
    conversationId: string
    add?: string[]
    remove?: string[]
  }): Promise<Conversation | null> => {
    const conversation = await commands.agentEditTrustList(input)
    return conversation ? toConversation(conversation) : null
  },

  getBackendStatuses: (): Promise<BackendStatusesResponse> => commands.agentGetBackendStatuses(),

  getDisclosureState: (): Promise<{ accepted: boolean }> => commands.agentGetDisclosureState(),

  acceptDisclosure: (): Promise<{ accepted: boolean }> => commands.agentAcceptDisclosure(),

  getWindowId: (): Promise<{ windowId: string | null }> => commands.agentGetWindowId(),

  /**
   * Reports the conversation this window shows. Rust streams that conversation's deltas and
   * tool calls to this window alone, over a channel; a window that never reports gets none and
   * sees each message once it is written (`crates/memry-desktop/src/agent/chat/stream.rs`).
   */
  setStreamTarget: async (
    input: { conversationId: string | null },
    onEvent: (event: AgentEvent) => void
  ): Promise<{ ok: boolean }> => {
    const channel = new Channel<StreamEvent>((event) => {
      log.info('flake3967 channel event', event.kind)
      deliverInOrder(() => event, onEvent)
    })
    log.info('flake3967 setStreamTarget invoke', input.conversationId)
    const done = await commands.agentSetStreamTarget(input.conversationId, channel)
    log.info('flake3967 setStreamTarget resolved', input.conversationId)
    return done
  },

  /** Messages, conversation rows, approval cards and turn ends, in the order they arrive. */
  onEvent: (callback: (event: AgentEvent) => void): (() => void) => {
    let active = true
    const deliver = (event: AgentEvent): void => {
      if (active) callback(event)
    }
    const stops = [
      subscribeToEvent(events.agentMessageUpsertedEvent, ({ conversationId, messageId }) =>
        deliverInOrder(async () => {
          log.info('flake3967 broadcast message_upserted', messageId)
          const message = await commands.agentGetMessage(conversationId, messageId)
          return { kind: 'message_upserted', message: toMessage(message) }
        }, deliver)
      ),
      subscribeToEvent(events.agentConversationUpdatedEvent, ({ conversationId }) =>
        deliverInOrder(async () => {
          const conversation = await commands.agentGetConversation(conversationId)
          return { kind: 'conversation_updated', conversation: toConversation(conversation) }
        }, deliver)
      ),
      subscribeToEvent(events.agentEventEmittedEvent, (event) =>
        deliverInOrder(() => withToolArgs(event), deliver)
      ),
      subscribeToEvent(events.agentTurnEndedEvent, (event) =>
        deliverInOrder(() => turnEnded(event), deliver)
      )
    ]
    return () => {
      active = false
      for (const stop of stops) stop()
    }
  },

  /** A conversation was created or its trust list rewritten. */
  onConversationsChanged: (callback: (payload: { conversationId: string }) => void): (() => void) =>
    subscribeToEvent(events.agentConversationsChangedEvent, callback)
}
