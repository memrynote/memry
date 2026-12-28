import type {
  AgentBackendOptions,
  AgentEvent,
  AgentTurnPermissions,
  AttachmentInput,
  BackendStatusesResponse,
  Conversation,
  Message,
  ToolCallStatus
} from '@memry/contracts/ipc-agent'

export type PendingToolApproval = Extract<AgentEvent, { kind: 'tool_call_pending_approval' }>

/**
 * A message typed while a turn runs. It is captured whole at queue time, so it
 * goes out with the model, permissions and context the user saw when sending.
 * `sending` is the head the provider is handing to main; `failed` holds the
 * queue until the user edits or removes it. `endedTurnIds` collects turn ends
 * that arrive while the head is sending: a turn that fails at once reports its
 * end before main answers the send, so the answer alone cannot say whether
 * the turn is still running. `editing` holds the drain while the user has the
 * row's editor open, so a half-made edit never loses to the original text.
 */
export interface QueuedTurn {
  id: string
  conversationId: string
  sourceWindowId: string
  text: string
  attachments: AttachmentInput[]
  backendOptions: AgentBackendOptions
  permissions?: AgentTurnPermissions
  status: 'queued' | 'sending' | 'failed'
  endedTurnIds?: string[]
  editing?: boolean
}

export interface AgentState {
  backendStatuses: BackendStatusesResponse | null
  disclosureAccepted: boolean | null
  sourceWindowId: string | null
  activeConversationId: string | null
  conversations: Record<string, Conversation>
  /** Conversation ids ordered most-recently-active first, matching main's list order. */
  conversationIds: string[]
  messagesByConversation: Record<string, Message[]>
  /**
   * Conversation ids whose transcript was hydrated from main, least recently
   * hydrated first. Drives transcript eviction; see
   * {@link HYDRATED_CONVERSATION_LIMIT}.
   */
  hydratedConversationIds: string[]
  pendingApprovals: PendingToolApproval[]
  inFlight: Record<string, boolean>
  /** Messages waiting for the running turn to end, oldest first, per conversation. */
  queuedTurns: Record<string, QueuedTurn[]>
  /** Derived: any message in any conversation is still streaming. Kept here so
   * subscribers read a scalar instead of rescanning every transcript. */
  hasStreamingMessage: boolean
  error: string | null
}

export type AgentAction =
  | { type: 'set_backend_statuses'; statuses: BackendStatusesResponse }
  | { type: 'set_disclosure'; accepted: boolean }
  | { type: 'set_source_window_id'; sourceWindowId: string | null }
  | { type: 'set_conversations'; conversations: Conversation[] }
  | {
      type: 'set_active_conversation'
      conversation: Conversation | null
      messages?: Message[]
    }
  | {
      type: 'set_conversation_messages'
      conversation: Conversation | null
      messages: Message[]
    }
  | { type: 'clear_active_conversation' }
  | { type: 'set_in_flight'; conversationId: string; inFlight: boolean }
  | { type: 'set_error'; error: string | null }
  | { type: 'queue_turn'; turn: QueuedTurn }
  | { type: 'edit_queued_turn'; conversationId: string; id: string; text: string }
  | { type: 'set_queued_turn_editing'; conversationId: string; id: string; editing: boolean }
  | { type: 'remove_queued_turn'; conversationId: string; id: string }
  | { type: 'hold_queued_turns' }
  | { type: 'start_queued_turn'; conversationId: string; id: string }
  | {
      type: 'settle_queued_turn'
      conversationId: string
      id: string
      sent: true
      turnId?: string
      stopped: boolean
    }
  | {
      type: 'settle_queued_turn'
      conversationId: string
      id: string
      sent: false
      error: string | null
    }
  | { type: 'event'; event: AgentEvent }
  | {
      type: 'clear_pending'
      conversationId: string
      toolCallId: string
      status?: 'approved' | 'denied'
    }

/**
 * How many conversation transcripts stay hydrated in renderer memory. Without a
 * cap, a day of Agent Chat use retains every opened conversation's full message
 * array — including every tool call's args and every tool result's output — for
 * the lifetime of the window.
 *
 * The cap sits above the number of agent surfaces that can be mounted at once
 * (four split-view panes plus the right sidebar) so a transcript is never
 * evicted out from under a view that is rendering it, which would make that
 * view re-fetch it immediately.
 */
export const HYDRATED_CONVERSATION_LIMIT = 6

export const initialAgentState: AgentState = {
  backendStatuses: null,
  disclosureAccepted: null,
  sourceWindowId: null,
  activeConversationId: null,
  conversations: {},
  conversationIds: [],
  messagesByConversation: {},
  hydratedConversationIds: [],
  pendingApprovals: [],
  inFlight: {},
  queuedTurns: {},
  hasStreamingMessage: false,
  error: null
}

/**
 * Returns live conversations ordered most-recently-active first. Prefers
 * `state.conversationIds` (populated from main's recency-ordered list and bumped
 * on new messages) and appends any unindexed entries sorted by `updatedAt` so
 * partial mock states in tests work seamlessly.
 */
export function selectOrderedConversations(
  state: Pick<AgentState, 'conversations'> & Partial<Pick<AgentState, 'conversationIds'>>
): Conversation[] {
  const ids = state.conversationIds
  if (!ids || ids.length === 0) {
    return Object.values(state.conversations).toSorted(
      (left, right) => right.updatedAt - left.updatedAt
    )
  }
  const seen = new Set<string>()
  const ordered: Conversation[] = []
  for (const id of ids) {
    const conversation = state.conversations[id]
    if (conversation && !seen.has(id)) {
      seen.add(id)
      ordered.push(conversation)
    }
  }
  const rest = Object.values(state.conversations)
    .filter((conversation) => !seen.has(conversation.id))
    .toSorted((left, right) => right.updatedAt - left.updatedAt)
  return rest.length > 0 ? [...ordered, ...rest] : ordered
}

function promoteConversationId(ids: string[], id: string): string[] {
  if (ids[0] === id) return ids
  return [id, ...ids.filter((existing) => existing !== id)]
}

/**
 * A conversation counts as busy while a turn runs and while a queued message is
 * still being handed to main. Main holds its turn lock a little past the end
 * of a turn, so the queued head can sit in `sending` with `inFlight` already
 * cleared; anything typed then must queue behind it, not race it.
 */
export function isConversationBusy(
  state: Pick<AgentState, 'inFlight' | 'queuedTurns'>,
  conversationId: string
): boolean {
  return (
    state.inFlight[conversationId] === true ||
    state.queuedTurns?.[conversationId]?.[0]?.status === 'sending'
  )
}

function updateQueue(
  state: AgentState,
  conversationId: string,
  update: (queue: QueuedTurn[]) => QueuedTurn[]
): AgentState['queuedTurns'] {
  const current = state.queuedTurns[conversationId] ?? []
  const next = update(current)
  if (next === current) return state.queuedTurns
  if (next.length === 0) {
    const { [conversationId]: _removed, ...rest } = state.queuedTurns
    return rest
  }
  return { ...state.queuedTurns, [conversationId]: next }
}

function patchQueuedTurn(
  queue: QueuedTurn[],
  id: string,
  patch: (turn: QueuedTurn) => QueuedTurn | null
): QueuedTurn[] {
  const index = queue.findIndex((turn) => turn.id === id)
  if (index === -1) return queue
  const patched = patch(queue[index])
  if (patched === queue[index]) return queue
  return patched
    ? queue.map((turn, position) => (position === index ? patched : turn))
    : queue.filter((_turn, position) => position !== index)
}

/**
 * Transcripts already known to be ordered by `createdAt`. Every array this
 * reducer produces preserves that order, so once one is marked the next upsert
 * can splice a message into place instead of re-sorting and re-copying the
 * whole transcript on every streamed event. Arrays handed over by main are not
 * marked, so the first upsert on one still pays for a sort — and marks its
 * result. Keyed by array identity, so entries disappear with the transcript.
 */
const orderedTranscripts = new WeakSet<Message[]>()

function markOrdered(messages: Message[]): Message[] {
  orderedTranscripts.add(messages)
  return messages
}

/** Positional copies (`slice`/`map`) keep `createdAt` order, so they inherit the mark. */
function carryOrder(source: Message[], next: Message[]): Message[] {
  return orderedTranscripts.has(source) ? markOrdered(next) : next
}

/** First index whose `createdAt` is greater than `createdAt`. Assumes an ordered array. */
function upperBound(messages: Message[], createdAt: number): number {
  let low = 0
  let high = messages.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (messages[mid].createdAt <= createdAt) low = mid + 1
    else high = mid
  }
  return low
}

/** The original merge-then-sort, kept for transcripts whose order we cannot vouch for. */
function sortMerged(messages: Message[], existing: number, nextMessage: Message): Message[] {
  const merged =
    existing === -1
      ? [...messages, nextMessage]
      : messages.map((message, index) => (index === existing ? nextMessage : message))
  return markOrdered(merged.toSorted((left, right) => left.createdAt - right.createdAt))
}

function appendAssistantDelta(messages: Message[], event: AgentEvent): Message[] {
  if (event.kind !== 'assistant_text_delta' && event.kind !== 'assistant_reasoning_delta') {
    return messages
  }

  const index = messages.findIndex(
    (message) => message.id === event.messageId && message.content.role === 'assistant'
  )
  // The delta can arrive before the message it belongs to (or for a transcript
  // this window never loaded). Returning the same reference keeps the array
  // identity stable so the stream does not re-render for nothing.
  if (index === -1) return messages

  const target = messages[index]
  if (target.content.role !== 'assistant') return messages

  const data = target.content.data
  const next = messages.slice()
  next[index] = {
    ...target,
    content: {
      role: 'assistant',
      data:
        event.kind === 'assistant_text_delta'
          ? { ...data, text: `${data.text}${event.text}` }
          : { ...data, reasoning: `${data.reasoning ?? ''}${event.text}` }
    }
  }
  return carryOrder(messages, next)
}

function upsertMessage(messages: Message[], nextMessage: Message): Message[] {
  const existing = messages.findIndex((message) => message.id === nextMessage.id)
  // Unknown order, or a re-sent message whose timestamp moved: only a full sort
  // can place it, so fall back to the original behaviour.
  if (!orderedTranscripts.has(messages)) return sortMerged(messages, existing, nextMessage)
  if (existing === -1) {
    // A stable sort keeps an appended message last among equal timestamps, which
    // is exactly the upper bound of its `createdAt` in an ordered transcript.
    const next = messages.slice()
    next.splice(upperBound(messages, nextMessage.createdAt), 0, nextMessage)
    return markOrdered(next)
  }
  if (messages[existing].createdAt !== nextMessage.createdAt) {
    return sortMerged(messages, existing, nextMessage)
  }
  // Same timestamp: a stable sort cannot move it past its equal-timestamp
  // neighbours, so replacing in place is the same array the sort would produce.
  const next = messages.slice()
  next[existing] = nextMessage
  return markOrdered(next)
}

/** Newest `createdAt` in the transcript; O(1) once the transcript order is known. */
function newestCreatedAt(messages: Message[]): number {
  if (!orderedTranscripts.has(messages)) {
    return messages.reduce((max, message) => Math.max(max, message.createdAt), 0)
  }
  return Math.max(0, messages[messages.length - 1]?.createdAt ?? 0)
}

function upsertToolCallMessage(
  messages: Message[],
  input: {
    conversationId: string
    toolCallId: string
    name: string
    args: unknown
    status: ToolCallStatus
  }
): Message[] {
  const newest = newestCreatedAt(messages)
  return upsertMessage(messages, {
    id: `tool-call-${input.toolCallId}`,
    conversationId: input.conversationId,
    role: 'tool_call',
    content: {
      role: 'tool_call',
      data: {
        tool: input.name,
        args: toToolArgs(input.args),
        status: input.status
      }
    },
    toolCallId: input.toolCallId,
    attachments: [],
    status: 'streaming',
    vectorClock: {},
    createdAt: newest + 1,
    updatedAt: newest + 1,
    deletedAt: null
  })
}

function toToolArgs(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' && !Array.isArray(args)
    ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowed above to a non-null, non-array object; keys are unvalidated by design
      (args as Record<string, unknown>)
    : {}
}

/**
 * The Claude backend reports a call twice: once when the block opens, with
 * empty arguments, and again once the arguments are complete. The repeat only
 * fills in the arguments; re-upserting would restamp `createdAt` and move the
 * row to the end of the transcript. Returns null when there is no started call
 * to refresh, so the caller falls back to an upsert.
 */
function refreshStartedToolCallArgs(
  messages: Message[],
  toolCallId: string,
  args: unknown
): Message[] | null {
  let matched = false
  const next: Message[] = messages.map((message) => {
    if (
      message.toolCallId !== toolCallId ||
      message.content.role !== 'tool_call' ||
      message.content.data.status !== 'input-available'
    ) {
      return message
    }
    matched = true
    return {
      ...message,
      content: {
        role: 'tool_call',
        data: { ...message.content.data, args: toToolArgs(args) }
      }
    }
  })
  return matched ? carryOrder(messages, next) : null
}

function updateToolCallStatus(
  messages: Message[],
  toolCallId: string,
  status: ToolCallStatus,
  patch?: { output?: unknown; error?: { code: string; message: string } }
): Message[] {
  let matched = false
  const next: Message[] = messages.map((message) => {
    if (message.toolCallId !== toolCallId || message.content.role !== 'tool_call') return message
    matched = true
    return {
      ...message,
      status:
        status === 'completed' || status === 'output-available'
          ? 'completed'
          : status === 'failed' || status === 'output-error' || status === 'output-denied'
            ? 'error'
            : message.status,
      content: {
        role: 'tool_call',
        data: {
          ...message.content.data,
          status,
          ...patch
        }
      }
    }
  })
  return matched ? carryOrder(messages, next) : messages
}

function updateToolCallStatusIn(
  messagesByConversation: AgentState['messagesByConversation'],
  conversationId: string,
  toolCallId: string,
  status: ToolCallStatus,
  patch?: { output?: unknown; error?: { code: string; message: string } }
): AgentState['messagesByConversation'] {
  const messages = messagesByConversation[conversationId]
  // Transcript not loaded (or already evicted): nothing to patch here. The persisted
  // transcript is reloaded from the main process on open, so no result is lost.
  if (!messages) return messagesByConversation
  const nextMessages = updateToolCallStatus(messages, toolCallId, status, patch)
  if (nextMessages === messages) return messagesByConversation
  return { ...messagesByConversation, [conversationId]: nextMessages }
}

/**
 * A transcript may only be dropped when main can rebuild it byte for byte.
 * Anything still live in this window — the conversation on screen, a turn we
 * started, an approval the user has not answered, or an assistant message whose
 * streamed text main only persists once the turn ends — is retained regardless
 * of the cap.
 */
function isPinnedTranscript(
  state: AgentState,
  input: {
    activeConversationId: string | null
    messagesByConversation: AgentState['messagesByConversation']
    conversationId: string
  }
): boolean {
  if (input.conversationId === input.activeConversationId) return true
  if (state.inFlight[input.conversationId] === true) return true
  if (state.pendingApprovals.some((pending) => pending.conversationId === input.conversationId)) {
    return true
  }
  return (input.messagesByConversation[input.conversationId] ?? []).some(
    (message) => message.status === 'streaming'
  )
}

/**
 * Records `hydratedConversationId` as the most recently hydrated transcript and
 * drops the transcripts that fall outside the cap. Everything dropped here is
 * re-fetched from main the next time the conversation is opened.
 */
function retainHydratedTranscripts(
  state: AgentState,
  input: {
    hydratedConversationId: string
    activeConversationId: string | null
    messagesByConversation: AgentState['messagesByConversation']
  }
): Pick<AgentState, 'messagesByConversation' | 'hydratedConversationIds'> {
  const hydratedConversationIds = [
    ...state.hydratedConversationIds.filter((id) => id !== input.hydratedConversationId),
    input.hydratedConversationId
  ]
  const recent = new Set(hydratedConversationIds.slice(-HYDRATED_CONVERSATION_LIMIT))
  const evicted = new Set(
    Object.keys(input.messagesByConversation).filter(
      (conversationId) =>
        !recent.has(conversationId) &&
        !isPinnedTranscript(state, {
          activeConversationId: input.activeConversationId,
          messagesByConversation: input.messagesByConversation,
          conversationId
        })
    )
  )
  if (evicted.size === 0) {
    return { messagesByConversation: input.messagesByConversation, hydratedConversationIds }
  }
  return {
    messagesByConversation: Object.fromEntries(
      Object.entries(input.messagesByConversation).filter(([id]) => !evicted.has(id))
    ),
    hydratedConversationIds: hydratedConversationIds.filter((id) => !evicted.has(id))
  }
}

/**
 * Main stores a failed reply with its error text before it reports
 * `turn_error`, so that error is already on screen in the transcript. A long
 * error reaches every window cut, ending in an ellipsis (#3545 Events).
 */
function transcriptShowsError(
  state: AgentState,
  event: { conversationId: string; message: string }
): boolean {
  const reply = state.messagesByConversation[event.conversationId]?.findLast(
    (message) => message.content.role === 'assistant'
  )
  return (
    reply?.status === 'error' &&
    reply.content.role === 'assistant' &&
    (reply.content.data.text === event.message ||
      (event.message.endsWith('…') &&
        reply.content.data.text.startsWith(event.message.slice(0, -1))))
  )
}

/**
 * A turn's end settles every message of its conversation still marked streaming. Main ends each
 * row before it ends the turn, and events arrive in order, so a row still streaming here is one
 * main could not end: a reply refused because sync deleted the conversation mid-turn (#7306), or
 * a store error. Left alone it would show a caret and a timer, and pin the transcript, for good.
 */
function settleStreaming(
  messagesByConversation: AgentState['messagesByConversation'],
  conversationId: string
): AgentState['messagesByConversation'] {
  const messages = messagesByConversation[conversationId]
  if (!messages?.some((message) => message.status === 'streaming')) return messagesByConversation
  const settled = messages.map((message) =>
    message.status === 'streaming' ? { ...message, status: 'error' as const } : message
  )
  return { ...messagesByConversation, [conversationId]: carryOrder(messages, settled) }
}

function withoutInFlight(state: AgentState, conversationId: string): Record<string, boolean> {
  if (!(conversationId in state.inFlight)) return state.inFlight
  const { [conversationId]: _removed, ...rest } = state.inFlight
  return rest
}

function scanForStreamingMessage(
  messagesByConversation: AgentState['messagesByConversation']
): boolean {
  for (const messages of Object.values(messagesByConversation)) {
    for (const message of messages) {
      if (message.status === 'streaming') return true
    }
  }
  return false
}

export function agentReducer(state: AgentState, action: AgentAction): AgentState {
  const next = reduceAgentState(state, action)
  // The transcripts are untouched, so no message status can have changed.
  if (next.messagesByConversation === state.messagesByConversation) return next
  // The per-token deltas only append text to an existing message: they never add,
  // remove, or restatus one, so the derived flag survives every streamed token.
  if (
    action.type === 'event' &&
    (action.event.kind === 'assistant_text_delta' ||
      action.event.kind === 'assistant_reasoning_delta')
  ) {
    return next
  }
  const hasStreamingMessage = scanForStreamingMessage(next.messagesByConversation)
  if (hasStreamingMessage === next.hasStreamingMessage) return next
  return { ...next, hasStreamingMessage }
}

function reduceAgentState(state: AgentState, action: AgentAction): AgentState {
  switch (action.type) {
    case 'set_backend_statuses':
      return {
        ...state,
        backendStatuses: action.statuses
      }
    case 'set_disclosure':
      return { ...state, disclosureAccepted: action.accepted }
    case 'set_source_window_id':
      return { ...state, sourceWindowId: action.sourceWindowId }
    case 'set_conversations':
      return {
        ...state,
        conversations: Object.fromEntries(
          action.conversations.map((conversation) => [conversation.id, conversation])
        ),
        conversationIds: action.conversations.map((conversation) => conversation.id)
      }
    case 'set_active_conversation': {
      if (!action.conversation) {
        return { ...state, activeConversationId: null }
      }
      const conversationId = action.conversation.id
      const isNew = !(conversationId in state.conversations)
      return {
        ...state,
        activeConversationId: conversationId,
        conversations: {
          ...state.conversations,
          [conversationId]: action.conversation
        },
        conversationIds: isNew
          ? promoteConversationId(state.conversationIds, conversationId)
          : state.conversationIds,
        ...(action.messages !== undefined
          ? retainHydratedTranscripts(state, {
              hydratedConversationId: conversationId,
              activeConversationId: conversationId,
              messagesByConversation: {
                ...state.messagesByConversation,
                [conversationId]: action.messages
              }
            })
          : {})
      }
    }
    case 'set_conversation_messages': {
      if (!action.conversation) return state
      const conversationId = action.conversation.id
      return {
        ...state,
        conversations: {
          ...state.conversations,
          [conversationId]: action.conversation
        },
        ...retainHydratedTranscripts(state, {
          hydratedConversationId: conversationId,
          activeConversationId: state.activeConversationId,
          messagesByConversation: {
            ...state.messagesByConversation,
            [conversationId]: action.messages
          }
        })
      }
    }
    case 'clear_active_conversation':
      return {
        ...state,
        activeConversationId: null
      }
    case 'set_in_flight':
      return {
        ...state,
        inFlight: action.inFlight
          ? { ...state.inFlight, [action.conversationId]: true }
          : withoutInFlight(state, action.conversationId)
      }
    case 'set_error':
      return { ...state, error: action.error }
    case 'queue_turn':
      return {
        ...state,
        queuedTurns: updateQueue(state, action.turn.conversationId, (queue) => [
          ...queue,
          action.turn
        ])
      }
    case 'edit_queued_turn':
      return {
        ...state,
        queuedTurns: updateQueue(state, action.conversationId, (queue) =>
          patchQueuedTurn(queue, action.id, (turn) =>
            turn.status === 'sending'
              ? turn
              : { ...turn, text: action.text, status: 'queued', editing: false }
          )
        )
      }
    case 'set_queued_turn_editing':
      return {
        ...state,
        queuedTurns: updateQueue(state, action.conversationId, (queue) =>
          patchQueuedTurn(queue, action.id, (turn) =>
            turn.status === 'sending' ? turn : { ...turn, editing: action.editing }
          )
        )
      }
    case 'remove_queued_turn':
      return {
        ...state,
        queuedTurns: updateQueue(state, action.conversationId, (queue) =>
          patchQueuedTurn(queue, action.id, (turn) => (turn.status === 'sending' ? turn : null))
        )
      }
    case 'hold_queued_turns':
      return {
        ...state,
        queuedTurns: Object.fromEntries(
          Object.entries(state.queuedTurns).map(([conversationId, queue]) => [
            conversationId,
            queue.map((turn) => (turn.status === 'failed' ? turn : { ...turn, status: 'failed' }))
          ])
        )
      }
    case 'start_queued_turn':
      return {
        ...state,
        error: null,
        inFlight: { ...state.inFlight, [action.conversationId]: true },
        queuedTurns: updateQueue(state, action.conversationId, (queue) =>
          patchQueuedTurn(queue, action.id, (turn) => ({ ...turn, status: 'sending' }))
        )
      }
    case 'settle_queued_turn':
      if (action.sent) {
        const turn = state.queuedTurns[action.conversationId]?.find(
          (queued) => queued.id === action.id
        )
        // A stopped turn's late `turn_error` may have cleared the flag while
        // this one waited for main's lock, so it is set again here unless this
        // turn already ended or the user stopped it.
        const running =
          !action.stopped &&
          turn?.status === 'sending' &&
          !(action.turnId && turn.endedTurnIds?.includes(action.turnId))
        return {
          ...state,
          inFlight: running ? { ...state.inFlight, [action.conversationId]: true } : state.inFlight,
          queuedTurns: updateQueue(state, action.conversationId, (queue) =>
            patchQueuedTurn(queue, action.id, () => null)
          )
        }
      }
      return {
        ...state,
        inFlight: withoutInFlight(state, action.conversationId),
        error: action.error ?? state.error,
        queuedTurns: updateQueue(state, action.conversationId, (queue) =>
          patchQueuedTurn(queue, action.id, (turn) => ({ ...turn, status: 'failed' }))
        )
      }
    case 'clear_pending':
      return {
        ...state,
        pendingApprovals: removePendingApproval(state.pendingApprovals, action.toolCallId),
        messagesByConversation: action.status
          ? updateToolCallStatusIn(
              state.messagesByConversation,
              action.conversationId,
              action.toolCallId,
              action.status === 'denied' ? 'output-denied' : 'approval-responded'
            )
          : state.messagesByConversation
      }
    case 'event': {
      const event = action.event
      if (event.kind === 'message_upserted') {
        const conversationId = event.message.conversationId
        const existing = state.conversations[conversationId]
        const conversations =
          existing && event.message.createdAt > existing.updatedAt
            ? {
                ...state.conversations,
                [conversationId]: { ...existing, updatedAt: event.message.createdAt }
              }
            : state.conversations
        const conversationIds = existing
          ? promoteConversationId(state.conversationIds, conversationId)
          : state.conversationIds
        return {
          ...state,
          conversations,
          conversationIds,
          messagesByConversation: {
            ...state.messagesByConversation,
            [conversationId]: upsertMessage(
              state.messagesByConversation[conversationId] ?? [],
              event.message
            )
          }
        }
      }
      if (event.kind === 'conversation_updated') {
        return {
          ...state,
          conversations: {
            ...state.conversations,
            [event.conversation.id]: event.conversation
          }
        }
      }
      if (event.kind === 'assistant_text_delta' || event.kind === 'assistant_reasoning_delta') {
        const current = state.messagesByConversation[event.conversationId] ?? []
        const next = appendAssistantDelta(current, event)
        if (next === current) return state
        return {
          ...state,
          messagesByConversation: {
            ...state.messagesByConversation,
            [event.conversationId]: next
          }
        }
      }
      if (event.kind === 'tool_call_pending_approval') {
        return {
          ...state,
          pendingApprovals: upsertPendingApproval(state.pendingApprovals, event),
          messagesByConversation: {
            ...state.messagesByConversation,
            [event.conversationId]: upsertToolCallMessage(
              state.messagesByConversation[event.conversationId] ?? [],
              {
                conversationId: event.conversationId,
                toolCallId: event.toolCallId,
                name: event.name,
                args: event.args,
                status: 'approval-requested'
              }
            )
          }
        }
      }
      if (event.kind === 'tool_call_started') {
        const messages = state.messagesByConversation[event.conversationId] ?? []
        return {
          ...state,
          messagesByConversation: {
            ...state.messagesByConversation,
            [event.conversationId]:
              refreshStartedToolCallArgs(messages, event.toolCallId, event.args) ??
              upsertToolCallMessage(messages, {
                conversationId: event.conversationId,
                toolCallId: event.toolCallId,
                name: event.name,
                args: event.args,
                status: 'input-available'
              })
          }
        }
      }
      if (event.kind === 'tool_call_completed' || event.kind === 'tool_call_failed') {
        const failedAsDenied =
          event.kind === 'tool_call_failed' && event.error.code === 'PERMISSION_DENIED'
        return {
          ...state,
          pendingApprovals: removePendingApproval(state.pendingApprovals, event.toolCallId),
          messagesByConversation: updateToolCallStatusIn(
            state.messagesByConversation,
            event.conversationId,
            event.toolCallId,
            event.kind === 'tool_call_completed'
              ? 'output-available'
              : failedAsDenied
                ? 'output-denied'
                : 'output-error',
            event.kind === 'tool_call_completed' ? { output: event.result } : { error: event.error }
          )
        }
      }
      if (
        event.kind === 'turn_completed' ||
        event.kind === 'turn_cancelled' ||
        event.kind === 'turn_error'
      ) {
        return {
          ...state,
          inFlight: withoutInFlight(state, event.conversationId),
          messagesByConversation: settleStreaming(
            state.messagesByConversation,
            event.conversationId
          ),
          error:
            event.kind === 'turn_error' && !transcriptShowsError(state, event)
              ? event.message
              : state.error,
          queuedTurns: updateQueue(state, event.conversationId, (queue) =>
            queue[0]?.status === 'sending'
              ? [
                  {
                    ...queue[0],
                    endedTurnIds: [...(queue[0].endedTurnIds ?? []), event.turnId]
                  },
                  ...queue.slice(1)
                ]
              : queue
          )
        }
      }
      return state
    }
    default:
      return state
  }
}

function removePendingApproval(
  pendingApprovals: PendingToolApproval[],
  toolCallId: string
): PendingToolApproval[] {
  if (!pendingApprovals.some((pending) => pending.toolCallId === toolCallId)) {
    return pendingApprovals
  }
  return pendingApprovals.filter((pending) => pending.toolCallId !== toolCallId)
}

function upsertPendingApproval(
  pendingApprovals: PendingToolApproval[],
  event: PendingToolApproval
): PendingToolApproval[] {
  const existing = pendingApprovals.findIndex((pending) => pending.toolCallId === event.toolCallId)
  if (existing === -1) return [...pendingApprovals, event]
  return pendingApprovals.map((pending, index) => (index === existing ? event : pending))
}
