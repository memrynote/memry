import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import type {
  AgentEvent,
  AgentBackendId,
  AgentBackendOptions,
  AgentTurnPermissions,
  ApproveToolRequest,
  AttachmentInput,
  Conversation,
  SendTurnResponse
} from '@memry/contracts/ipc-agent'
import { useT } from '@memry/i18n/renderer'

import { useVaultScope } from '@/contexts/vault-scope'
import { extractErrorMessage } from '@/lib/ipc-error'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { registerVaultLeaveFlush } from '@/lib/vault-workspace-lifecycle'
import { agentService } from '@/services/agent-service'

import { invokeWhenAgentReady } from './agent-runtime-ready'
import { createAgentDraftStore } from './agent-draft-store'
import { agentReducer, initialAgentState, type QueuedTurn } from './agent-context.reducer'
import {
  AgentActionsContext,
  AgentApprovalsContext,
  AgentMessagesContext,
  AgentMetaContext,
  type AgentActionsContextValue,
  type AgentMetaState
} from './agent-contexts'

export {
  useAgent,
  useAgentActions,
  useAgentActionsOptional,
  useAgentApprovals,
  useAgentApprovalsOptional,
  useAgentMessages,
  useAgentMessagesOptional,
  useAgentMeta,
  useAgentMetaOptional,
  type AgentActionsContextValue,
  type AgentContextValue,
  type AgentMessagesByConversation,
  type AgentMetaState
} from './agent-contexts'

/**
 * Main broadcasts the end of a turn before it releases the conversation's turn
 * lock (it still cleans up the backend and awaits the title), and Stop clears
 * the renderer flag before the child has exited. A queued message sent at that
 * moment is refused with `turn_in_flight`, so only that refusal is retried
 * until the lock frees.
 */
const QUEUED_SEND_RETRY_MS = 500
const QUEUED_SEND_ATTEMPTS = 60
const ACTIVE_CONVERSATION_KEY_PREFIX = 'memry:agent-active-conversation:'

function activeConversationStorageKey(vaultPath: string | null): string | null {
  return vaultPath ? `${ACTIVE_CONVERSATION_KEY_PREFIX}${vaultPath}` : null
}

function readPersistedActiveConversationId(vaultPath: string | null): string | null {
  const key = activeConversationStorageKey(vaultPath)
  if (!key) return null
  try {
    const value = localStorage.getItem(key)
    return value && value.length > 0 ? value : null
  } catch {
    return null
  }
}

function writePersistedActiveConversationId(vaultPath: string | null, id: string | null): void {
  const key = activeConversationStorageKey(vaultPath)
  if (!key) return
  try {
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
  } catch {
    // localStorage may be unavailable in tests or restricted renderer contexts.
  }
}

type AssistantStreamDelta = Extract<
  AgentEvent,
  { kind: 'assistant_text_delta' | 'assistant_reasoning_delta' }
>

/**
 * Folds a delta into the tail of the pending buffer when it continues the same
 * message on the same channel (answer text or reasoning). Backends emit dozens of tiny deltas per second and each one used to
 * dispatch on its own, re-rendering every agent-context consumer per token.
 * Merging only into the *adjacent* entry keeps interleaved messages in their
 * exact arrival order, and the buffer stays at one entry per streamed message
 * even when a hidden window goes a long time without a frame.
 */
function bufferAssistantDelta(pending: AssistantStreamDelta[], event: AssistantStreamDelta): void {
  const last = pending[pending.length - 1]
  if (
    last &&
    last.kind === event.kind &&
    last.conversationId === event.conversationId &&
    last.messageId === event.messageId
  ) {
    pending[pending.length - 1] = { ...last, text: `${last.text}${event.text}` }
    return
  }
  pending.push(event)
}

/**
 * `active` gates the bootstrap and the exposed context without changing the
 * tree shape. Callers keep this component mounted at all times and flip the
 * prop instead, because adding or removing a tree level here remounts the whole
 * app below it. While inactive the context stays `null`, so consumers see the
 * same "no agent yet" state they saw when the provider was mounted lazily.
 */
export function AgentProvider({
  active = true,
  children
}: {
  active?: boolean
  children: ReactNode
}): React.JSX.Element {
  const { t } = useT('common')
  const vaultPath = useVaultScope()
  const [state, dispatch] = useReducer(agentReducer, initialAgentState)
  const [drafts] = useState(createAgentDraftStore)

  const userSelectedConversationRef = useRef(false)
  const selectionSeqRef = useRef(0)
  const activeConversationIdRef = useRef<string | null>(state.activeConversationId)
  const backendStatusesRef = useRef(state.backendStatuses)
  const messagesByConversationRef = useRef(state.messagesByConversation)

  useEffect(() => {
    activeConversationIdRef.current = state.activeConversationId
  }, [state.activeConversationId])

  useEffect(() => {
    backendStatusesRef.current = state.backendStatuses
  }, [state.backendStatuses])

  useEffect(() => {
    messagesByConversationRef.current = state.messagesByConversation
  }, [state.messagesByConversation])

  // Streamed text is buffered here and committed once per animation frame. A
  // hidden window gets no frames, so a background window stops re-rendering
  // altogether until the next event that has to be applied immediately.
  const pendingDeltasRef = useRef<AssistantStreamDelta[]>([])
  const deltaFrameRef = useRef<number | null>(null)

  const flushAssistantDeltas = useCallback(() => {
    if (deltaFrameRef.current !== null) {
      cancelAnimationFrame(deltaFrameRef.current)
      deltaFrameRef.current = null
    }
    const pending = pendingDeltasRef.current
    if (pending.length === 0) return
    pendingDeltasRef.current = []
    for (const event of pending) dispatch({ type: 'event', event })
  }, [])

  // Reached by the broadcast events and by this window's stream channel alike.
  const applyAgentEvent = useCallback(
    (event: AgentEvent) => {
      if (event.kind === 'assistant_text_delta' || event.kind === 'assistant_reasoning_delta') {
        bufferAssistantDelta(pendingDeltasRef.current, event)
        if (deltaFrameRef.current === null) {
          deltaFrameRef.current = requestAnimationFrame(() => {
            deltaFrameRef.current = null
            flushAssistantDeltas()
          })
        }
        return
      }
      // Every other event has to observe the text that arrived before it, so
      // drain the buffer first and keep the transcript in exact arrival order.
      flushAssistantDeltas()
      dispatch({ type: 'event', event })
    },
    [flushAssistantDeltas]
  )

  const loadConversation = useCallback(
    async (id: string, options?: { activate?: boolean }) => {
      const activate = options?.activate !== false
      const seq = activate ? ++selectionSeqRef.current : null
      if (activate) userSelectedConversationRef.current = true
      try {
        const { conversation, messages } = await agentService.loadConversation({ id })
        const stillCurrent = activate && selectionSeqRef.current === seq
        if (stillCurrent && conversation) {
          writePersistedActiveConversationId(vaultPath, conversation.id)
        }
        dispatch({
          type: stillCurrent ? 'set_active_conversation' : 'set_conversation_messages',
          conversation,
          messages
        })
      } catch (error) {
        trackRendererError('agent_load_conversation', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.loadConversation'))
        })
      }
    },
    [t, vaultPath]
  )

  const maybeRestoreActiveConversation = useCallback(
    (conversations: Conversation[]) => {
      if (userSelectedConversationRef.current || activeConversationIdRef.current !== null) {
        return
      }
      const persistedId = readPersistedActiveConversationId(vaultPath)
      if (!persistedId) return
      if (conversations.some((candidate) => candidate.id === persistedId)) {
        void loadConversation(persistedId)
        return
      }
      // Keep the remembered id while history is temporarily unavailable (e.g. locked keychain);
      // prune it once persisted history is known to be loaded without that conversation.
      if (conversations.length > 0 || backendStatusesRef.current?.historyPersisted === true) {
        writePersistedActiveConversationId(vaultPath, null)
      }
    },
    [vaultPath, loadConversation]
  )

  const refreshConversations = useCallback(async () => {
    try {
      const conversations = await agentService.listConversations()
      dispatch({ type: 'set_conversations', conversations })
      maybeRestoreActiveConversation(conversations)
    } catch (error) {
      trackRendererError('agent_list_conversations', error)
      dispatch({
        type: 'set_error',
        error: extractErrorMessage(error, t('agentChat.errors.loadConversations'))
      })
    }
  }, [t, maybeRestoreActiveConversation])

  const clearActiveConversation = useCallback(() => {
    selectionSeqRef.current += 1
    userSelectedConversationRef.current = true
    writePersistedActiveConversationId(vaultPath, null)
    dispatch({ type: 'clear_active_conversation' })
  }, [vaultPath])

  const createConversation = useCallback(
    async (input?: { backend?: AgentBackendId; backendModel?: string | null }) => {
      const seq = ++selectionSeqRef.current
      userSelectedConversationRef.current = true
      try {
        const conversation = await agentService.createConversation(input)
        const stillCurrent = selectionSeqRef.current === seq
        if (stillCurrent) {
          writePersistedActiveConversationId(vaultPath, conversation.id)
          // The composer sends the first turn as soon as this resolves, before the effect below
          // reports the new conversation. Main streams to a window that reported its conversation,
          // so a provider's first chunk could then reach no window, and a reply held open after
          // that chunk showed nothing at all.
          await agentService
            .setStreamTarget({ conversationId: conversation.id }, applyAgentEvent)
            .catch((error: unknown) => trackRendererError('agent_set_stream_target', error))
        }
        dispatch({
          type: stillCurrent ? 'set_active_conversation' : 'set_conversation_messages',
          conversation,
          messages: []
        })
        return conversation
      } catch (error) {
        trackRendererError('agent_create_conversation', error)
        const message = extractErrorMessage(error, t('agentChat.errors.createConversation'))
        dispatch({ type: 'set_error', error: message })
        throw new Error(message, { cause: error })
      }
    },
    [t, applyAgentEvent, vaultPath]
  )

  const sendTurn = useCallback(
    async (input: {
      conversationId: string
      sourceWindowId: string
      text: string
      backendOptions: AgentBackendOptions
      permissions?: AgentTurnPermissions
      attachments?: AttachmentInput[]
    }) => {
      dispatch({ type: 'set_in_flight', conversationId: input.conversationId, inFlight: true })
      dispatch({ type: 'set_error', error: null })

      try {
        const result = await agentService.sendTurn({
          conversationId: input.conversationId,
          sourceWindowId: input.sourceWindowId,
          text: input.text,
          backendOptions: input.backendOptions,
          permissions: input.permissions,
          attachments: input.attachments ?? []
        })
        if (!result.ok) {
          const message = result.error ?? t('agentChat.errors.busy')
          throw new Error(message)
        }
      } catch (error) {
        trackRendererError('agent_send_turn', error)
        dispatch({ type: 'set_in_flight', conversationId: input.conversationId, inFlight: false })
        const message = extractErrorMessage(error, t('agentChat.errors.sendTurn'))
        dispatch({ type: 'set_error', error: message })
        throw new Error(message, { cause: error })
      }
    },
    [t]
  )

  const requestCancel = useCallback(
    async (conversationId: string): Promise<boolean> => {
      try {
        await agentService.cancelTurn({ conversationId })
        return true
      } catch (error) {
        trackRendererError('agent_cancel_turn', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.cancelTurn'))
        })
        return false
      }
    },
    [t]
  )

  // The latest queued send each conversation handed to main. Stop flags the
  // attempt that was current when it was pressed, so a late answer to a stopped
  // attempt is always cancelled, and an attempt that starts while main answers
  // the Stop (the stopped turn ended meanwhile) is never touched by it.
  const queuedSendAttemptsRef = useRef(new Map<string, { stopped: boolean }>())

  const cancelTurn = useCallback(
    async (conversationId: string) => {
      const attempt = queuedSendAttemptsRef.current.get(conversationId)
      if (!(await requestCancel(conversationId))) return
      if (attempt) attempt.stopped = true
      if (queuedSendAttemptsRef.current.get(conversationId) === attempt) {
        dispatch({ type: 'set_in_flight', conversationId, inFlight: false })
      }
    },
    [requestCancel]
  )

  const sendQueuedTurn = useCallback(
    async (turn: QueuedTurn, attempt: { stopped: boolean }) => {
      for (let tries = 1; ; tries += 1) {
        let result: SendTurnResponse
        try {
          result = await agentService.sendTurn({
            conversationId: turn.conversationId,
            sourceWindowId: turn.sourceWindowId,
            text: turn.text,
            backendOptions: turn.backendOptions,
            permissions: turn.permissions,
            attachments: turn.attachments
          })
        } catch (error) {
          trackRendererError('agent_send_queued_turn', error)
          dispatch({
            type: 'settle_queued_turn',
            conversationId: turn.conversationId,
            id: turn.id,
            sent: false,
            error: extractErrorMessage(error, t('agentChat.errors.sendTurn'))
          })
          return
        }
        if (result.ok) {
          const stopped = attempt.stopped && (await requestCancel(turn.conversationId))
          dispatch({
            type: 'settle_queued_turn',
            conversationId: turn.conversationId,
            id: turn.id,
            sent: true,
            turnId: result.turnId,
            stopped
          })
          return
        }
        if (result.reason !== 'turn_in_flight' || tries >= QUEUED_SEND_ATTEMPTS) {
          dispatch({
            type: 'settle_queued_turn',
            conversationId: turn.conversationId,
            id: turn.id,
            sent: false,
            error: result.error ?? t('agentChat.errors.busy')
          })
          return
        }
        await new Promise((resolve) => setTimeout(resolve, QUEUED_SEND_RETRY_MS))
        if (attempt.stopped) {
          dispatch({
            type: 'settle_queued_turn',
            conversationId: turn.conversationId,
            id: turn.id,
            sent: false,
            error: null
          })
          return
        }
      }
    },
    [t, requestCancel]
  )

  // One drain for the whole window, so a queue keeps going out after its
  // conversation is no longer on screen. Each message is its own turn.
  useEffect(() => {
    for (const [conversationId, queue] of Object.entries(state.queuedTurns)) {
      const head = queue[0]
      if (head?.status !== 'queued' || head.editing || state.inFlight[conversationId] === true) {
        continue
      }
      dispatch({ type: 'start_queued_turn', conversationId, id: head.id })
      const attempt = { stopped: false }
      queuedSendAttemptsRef.current.set(conversationId, attempt)
      void sendQueuedTurn(head, attempt)
    }
  }, [state.queuedTurns, state.inFlight, sendQueuedTurn])

  // Leaving the vault shuts down its agent runtime, and this workspace stays
  // mounted, hidden, for a switch back. Nothing queued here may go out against
  // the next vault or fire unasked on return, so it waits for the user to resend.
  useEffect(
    () =>
      registerVaultLeaveFlush(() => {
        for (const attempt of queuedSendAttemptsRef.current.values()) attempt.stopped = true
        dispatch({ type: 'hold_queued_turns' })
      }),
    []
  )

  const approveTool = useCallback(
    async (input: ApproveToolRequest) => {
      try {
        await agentService.approveTool(input)
        dispatch({
          type: 'clear_pending',
          conversationId: input.conversationId,
          toolCallId: input.toolCallId,
          status: input.decision.kind === 'deny' ? 'denied' : 'approved'
        })
      } catch (error) {
        trackRendererError('agent_approve_tool', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.submitApproval'))
        })
      }
    },
    [t]
  )

  const editTrustList = useCallback(
    async (input: { conversationId: string; add?: string[]; remove?: string[] }) => {
      try {
        const conversation = await agentService.editTrustList(input)
        if (conversation) {
          dispatch({
            type: 'set_active_conversation',
            conversation,
            messages: messagesByConversationRef.current[conversation.id] ?? []
          })
        }
      } catch (error) {
        trackRendererError('agent_edit_trust_list', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.updateTrust'))
        })
      }
    },
    [t]
  )

  const acceptDisclosure = useCallback(async () => {
    try {
      const result = await agentService.acceptDisclosure()
      dispatch({ type: 'set_disclosure', accepted: result.accepted })
    } catch (error) {
      trackRendererError('agent_accept_disclosure', error)
      dispatch({
        type: 'set_error',
        error: extractErrorMessage(error, t('agentChat.errors.saveDisclosure'))
      })
    }
  }, [t])

  useEffect(() => {
    if (!active) return undefined

    let cancelled = false

    void invokeWhenAgentReady(() => agentService.getWindowId())
      .then((result) => {
        if (!cancelled) {
          dispatch({ type: 'set_source_window_id', sourceWindowId: result.windowId })
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return
        trackRendererError('agent_resolve_window', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.resolveWindow'))
        })
      })

    void invokeWhenAgentReady(() => agentService.getBackendStatuses())
      .then((statuses) => {
        if (!cancelled) dispatch({ type: 'set_backend_statuses', statuses })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        trackRendererError('agent_backend_status', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.detectCli'))
        })
      })

    void invokeWhenAgentReady(() => agentService.getDisclosureState())
      .then((result) => {
        if (!cancelled) dispatch({ type: 'set_disclosure', accepted: result.accepted })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        trackRendererError('agent_load_disclosure', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.loadDisclosure'))
        })
      })

    void invokeWhenAgentReady(() => agentService.listConversations())
      .then((conversations) => {
        if (!cancelled) {
          dispatch({ type: 'set_conversations', conversations })
          maybeRestoreActiveConversation(conversations)
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return
        trackRendererError('agent_list_conversations', error)
        dispatch({
          type: 'set_error',
          error: extractErrorMessage(error, t('agentChat.errors.loadConversations'))
        })
      })

    const unsubscribe = agentService.onEvent(applyAgentEvent)

    // A conversation created in another window, a trust list rewritten, or the
    // store moving from memory to disk once the vault key becomes available
    // changes the list without touching this window's turns.
    const unsubscribeConversations = agentService.onConversationsChanged(() => {
      void refreshConversations()
      if (backendStatusesRef.current?.historyPersisted === false) {
        void agentService
          .getBackendStatuses()
          .then((statuses) => {
            if (!cancelled) dispatch({ type: 'set_backend_statuses', statuses })
          })
          .catch((error: unknown) => {
            if (!cancelled) trackRendererError('agent_backend_status', error)
          })
      }
    })

    return () => {
      cancelled = true
      // Locale changes re-run this effect mid-stream; commit what is buffered
      // rather than dropping it.
      flushAssistantDeltas()
      unsubscribe()
      unsubscribeConversations()
    }
  }, [
    t,
    active,
    refreshConversations,
    maybeRestoreActiveConversation,
    applyAgentEvent,
    flushAssistantDeltas
  ])

  // Main streams one `assistant_text_delta` per token, and only to the windows
  // that report the conversation they show, over the channel this report
  // carries. A window whose report fails gets no deltas and sees each message
  // once it is written, so a failure degrades to a transcript that updates per
  // message rather than per token.
  useEffect(() => {
    const conversationId = active ? state.activeConversationId : null
    let cancelled = false

    void invokeWhenAgentReady(() =>
      // A retry that outlives its effect must not overwrite a newer target: the
      // bootstrap loop retries for seconds, and conversation switches are fast.
      cancelled
        ? Promise.resolve({ ok: false })
        : agentService.setStreamTarget({ conversationId }, applyAgentEvent)
    ).catch((error: unknown) => {
      if (cancelled) return
      trackRendererError('agent_set_stream_target', error)
    })

    return () => {
      cancelled = true
    }
  }, [active, state.activeConversationId, applyAgentEvent])

  const actionsValue = useMemo<AgentActionsContextValue>(
    () => ({
      drafts,
      dispatch,
      refreshConversations,
      createConversation,
      loadConversation,
      clearActiveConversation,
      sendTurn,
      cancelTurn,
      approveTool,
      editTrustList,
      acceptDisclosure
    }),
    [
      drafts,
      refreshConversations,
      createConversation,
      loadConversation,
      clearActiveConversation,
      sendTurn,
      cancelTurn,
      approveTool,
      editTrustList,
      acceptDisclosure
    ]
  )

  const metaValue = useMemo<AgentMetaState>(
    () => ({
      backendStatuses: state.backendStatuses,
      disclosureAccepted: state.disclosureAccepted,
      sourceWindowId: state.sourceWindowId,
      activeConversationId: state.activeConversationId,
      conversations: state.conversations,
      conversationIds: state.conversationIds,
      hydratedConversationIds: state.hydratedConversationIds,
      inFlight: state.inFlight,
      queuedTurns: state.queuedTurns,
      hasStreamingMessage: state.hasStreamingMessage,
      error: state.error
    }),
    [
      state.backendStatuses,
      state.disclosureAccepted,
      state.sourceWindowId,
      state.activeConversationId,
      state.conversations,
      state.conversationIds,
      state.hydratedConversationIds,
      state.inFlight,
      state.queuedTurns,
      state.hasStreamingMessage,
      state.error
    ]
  )

  return (
    <AgentActionsContext.Provider value={active ? actionsValue : null}>
      <AgentMetaContext.Provider value={active ? metaValue : null}>
        <AgentApprovalsContext.Provider value={active ? state.pendingApprovals : null}>
          <AgentMessagesContext.Provider value={active ? state.messagesByConversation : null}>
            {children}
          </AgentMessagesContext.Provider>
        </AgentApprovalsContext.Provider>
      </AgentMetaContext.Provider>
    </AgentActionsContext.Provider>
  )
}
