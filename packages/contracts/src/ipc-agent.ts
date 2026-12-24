import { z } from 'zod'

import {
  FieldClocksSchema,
  VectorClockSchema,
  type FieldClocks,
  type VectorClock
} from './sync-api'

export type { FieldClocks, VectorClock }

export const AgentChannels = {
  invoke: {
    LIST_CONVERSATIONS: 'agent:listConversations',
    CREATE_CONVERSATION: 'agent:createConversation',
    LOAD_CONVERSATION: 'agent:loadConversation',
    SEND_TURN: 'agent:sendTurn',
    CANCEL_TURN: 'agent:cancelTurn',
    APPROVE_TOOL: 'agent:approveTool',
    PREVIEW_DIFF: 'agent:previewDiff',
    EDIT_TRUST_LIST: 'agent:editTrustList',
    GET_TOOL_GRANTS: 'agent:getToolGrants',
    CLEAR_MEMORY: 'agent:clearMemory',
    GET_BACKEND_STATUSES: 'agent:getBackendStatuses',
    LIST_BACKEND_MODELS: 'agent:listBackendModels',
    GET_LOCAL_PROVIDER_SETTINGS: 'agent:getLocalProviderSettings',
    SET_LOCAL_PROVIDER_SETTINGS: 'agent:setLocalProviderSettings',
    GET_PREFERENCES: 'agent:getPreferences',
    SET_PREFERENCES: 'agent:setPreferences',
    LIST_LOCAL_MODELS: 'agent:listLocalModels',
    TEST_LOCAL_PROVIDER: 'agent:testLocalProvider',
    PROBE_LOCAL_PROVIDER: 'agent:probeLocalProvider',
    ACCEPT_DISCLOSURE: 'agent:acceptDisclosure',
    GET_DISCLOSURE_STATE: 'agent:getDisclosureState',
    GET_WINDOW_ID: 'agent:getWindowId',
    /**
     * The calling window tells main which conversation it currently shows, so
     * per-token `assistant_text_delta` events reach only the windows that can
     * render them. Purely additive: a window that never calls this is treated
     * as "unknown", never as "not interested".
     */
    SET_STREAM_TARGET: 'agent:setStreamTarget'
  },
  events: {
    AGENT_EVENT: 'agent:event',
    /**
     * A conversation row changed outside the live turn stream — today only a
     * sync pull from another device. The renderer must re-read the list; the
     * `agent:event` stream only carries the local turn lifecycle.
     */
    CONVERSATIONS_CHANGED: 'agent:conversations-changed',
    /** A message row for `conversationId` changed via a sync pull. */
    MESSAGES_CHANGED: 'agent:messages-changed'
  }
} as const

export type AgentInvokeChannel = (typeof AgentChannels.invoke)[keyof typeof AgentChannels.invoke]
export type AgentEventChannel = (typeof AgentChannels.events)[keyof typeof AgentChannels.events]

export const AttachmentInputSchema = z.object({
  kind: z.enum([
    'note',
    'folder',
    'task',
    'project',
    'journal',
    'current_note',
    'inbox',
    'calendar_event'
  ]),
  ref_id: z.string(),
  label: z.string()
})
export type AttachmentInput = z.infer<typeof AttachmentInputSchema>

export const ClaudeEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])
export type ClaudeEffort = z.infer<typeof ClaudeEffortSchema>
export const DEFAULT_CLAUDE_EFFORT: ClaudeEffort = 'xhigh'

export const AgentBackendIdSchema = z.enum([
  'claude_cli',
  'codex_cli',
  'antigravity_cli',
  'local_openai_compatible'
])
export type AgentBackendId = z.infer<typeof AgentBackendIdSchema>
export const DEFAULT_AGENT_BACKEND_ID: AgentBackendId = 'claude_cli'

export const AgentCliBackendIdSchema = z.enum(['claude_cli', 'codex_cli', 'antigravity_cli'])
export type AgentCliBackendId = z.infer<typeof AgentCliBackendIdSchema>

export const CodexReasoningEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh'])
export type CodexReasoningEffort = z.infer<typeof CodexReasoningEffortSchema>

export const AgentAccessModeSchema = z.enum(['vault_only', 'computer_access'])
export type AgentAccessMode = z.infer<typeof AgentAccessModeSchema>

export const AgentTurnPermissionsSchema = z
  .object({
    accessMode: AgentAccessModeSchema.default('vault_only'),
    webSearchEnabled: z.boolean().default(false)
  })
  .strict()
export type AgentTurnPermissions = z.infer<typeof AgentTurnPermissionsSchema>

export interface AgentBackendCapabilities {
  computerAccess: boolean
  webSearch: boolean
}

export const AGENT_BACKEND_CAPABILITIES: Record<AgentBackendId, AgentBackendCapabilities> = {
  claude_cli: { computerAccess: true, webSearch: true },
  codex_cli: { computerAccess: true, webSearch: true },
  antigravity_cli: { computerAccess: true, webSearch: true },
  local_openai_compatible: { computerAccess: false, webSearch: false }
}

/** The permissions a turn actually gets: the saved ones, capped by what the backend delivers. */
export function effectiveTurnPermissions(
  backend: AgentBackendId,
  permissions: AgentTurnPermissions
): AgentTurnPermissions {
  const capabilities = AGENT_BACKEND_CAPABILITIES[backend]
  return {
    accessMode: capabilities.computerAccess ? permissions.accessMode : 'vault_only',
    webSearchEnabled: capabilities.webSearch && permissions.webSearchEnabled
  }
}

export const AgentLocalProviderPresetSchema = z.enum(['ollama', 'lm_studio', 'llama_cpp', 'custom'])
export type AgentLocalProviderPreset = z.infer<typeof AgentLocalProviderPresetSchema>

// Only values proven on DeepSeek's API (AF-023). `default` sends no field, because other
// OpenAI-compatible servers may reject fields they do not know.
export const LocalReasoningEffortSchema = z.enum(['default', 'high', 'max'])
export type LocalReasoningEffort = z.infer<typeof LocalReasoningEffortSchema>
export const AgentLocalThinkingSchema = z.enum(['default', 'off'])
export type AgentLocalThinking = z.infer<typeof AgentLocalThinkingSchema>

export const AgentBackendOptionsSchema = z
  .discriminatedUnion('backend', [
    z
      .object({
        backend: z.literal('claude_cli'),
        claudeEffort: ClaudeEffortSchema.default(DEFAULT_CLAUDE_EFFORT),
        model: z.string().min(1).optional()
      })
      .strict(),
    z
      .object({
        backend: z.literal('codex_cli'),
        reasoningEffort: CodexReasoningEffortSchema.default('medium'),
        model: z.string().min(1).optional()
      })
      .strict(),
    // Antigravity CLI model ids already encode their reasoning tier
    // (`gemini-3.1-pro-high` vs `-low`), so there is no separate effort knob to
    // contradict the model pick.
    z
      .object({
        backend: z.literal('antigravity_cli'),
        model: z.string().min(1).optional()
      })
      .strict(),
    z
      .object({
        backend: z.literal('local_openai_compatible'),
        model: z.string().min(1).optional(),
        toolsEnabled: z.boolean().optional(),
        reasoningEffort: LocalReasoningEffortSchema.optional()
      })
      .strict()
  ])
  .default({ backend: 'claude_cli', claudeEffort: DEFAULT_CLAUDE_EFFORT })
export type AgentBackendOptions = z.infer<typeof AgentBackendOptionsSchema>

export const AgentBackendModelListRequestSchema = z
  .object({
    backend: AgentCliBackendIdSchema
  })
  .strict()
export type AgentBackendModelListRequest = z.infer<typeof AgentBackendModelListRequestSchema>

export const AgentBackendModelOptionSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1)
  })
  .strict()
export type AgentBackendModelOption = z.infer<typeof AgentBackendModelOptionSchema>

export const AgentBackendModelListSchema = z
  .object({
    backend: AgentCliBackendIdSchema,
    supportsCustomModel: z.boolean(),
    models: z.array(AgentBackendModelOptionSchema)
  })
  .strict()
export type AgentBackendModelList = z.infer<typeof AgentBackendModelListSchema>

export const AgentToolApprovalModeSchema = z.enum(['always_accept', 'ask'])
export type AgentToolApprovalMode = z.infer<typeof AgentToolApprovalModeSchema>

/**
 * `ask` is the default, and it reaches existing installs on purpose.
 *
 * The preference is never written until the user changes it (`store.get('agent')`
 * starts as `{}`), so this default is the effective value for everyone who has
 * not chosen. Flipping it therefore does change behaviour for current users,
 * but only toward asking more, and anyone who explicitly picked
 * `always_accept` keeps it. That direction is the only one that needs no
 * migration and cannot surprise someone into a silent write.
 */
export const AgentPreferencesSchema = z
  .object({
    accessMode: AgentAccessModeSchema.default('vault_only'),
    toolApprovalMode: AgentToolApprovalModeSchema.default('ask')
  })
  .strict()
export type AgentPreferences = z.infer<typeof AgentPreferencesSchema>

export const AgentPreferencesUpdateSchema = z
  .object({
    accessMode: AgentAccessModeSchema.optional(),
    toolApprovalMode: AgentToolApprovalModeSchema.optional()
  })
  .strict()
export type AgentPreferencesUpdate = z.infer<typeof AgentPreferencesUpdateSchema>

export const AgentLocalProviderSettingsSchema = z
  .object({
    preset: AgentLocalProviderPresetSchema,
    baseUrl: z.url(),
    model: z.string(),
    apiKeyConfigured: z.boolean(),
    allowNonLoopback: z.boolean(),
    // Optional so a settings shape from a build before AF-023 still parses; absent is 'default'.
    thinking: AgentLocalThinkingSchema.optional()
  })
  .strict()
export type AgentLocalProviderSettings = z.infer<typeof AgentLocalProviderSettingsSchema>

export const AgentLocalProviderSettingsUpdateSchema = z
  .object({
    preset: AgentLocalProviderPresetSchema,
    baseUrl: z.url(),
    model: z.string(),
    allowNonLoopback: z.boolean(),
    apiKey: z.string().optional().nullable(),
    clearApiKey: z.boolean().optional(),
    // Absent keeps the stored value, so a caller that predates the field cannot reset it.
    thinking: AgentLocalThinkingSchema.optional()
  })
  .strict()
export type AgentLocalProviderSettingsUpdate = z.infer<
  typeof AgentLocalProviderSettingsUpdateSchema
>

export const AgentLocalProviderProbeResultSchema = z
  .object({
    connected: z.boolean(),
    modelAvailable: z.boolean(),
    streamingSupported: z.boolean(),
    toolCallingSupported: z.boolean(),
    toolContinuationSupported: z.boolean(),
    toolsEnabled: z.boolean(),
    detail: z.string().nullable()
  })
  .strict()
export type AgentLocalProviderProbeResult = z.infer<typeof AgentLocalProviderProbeResultSchema>

export const AgentLocalModelListSchema = z.object({
  models: z.array(z.string())
})
export type AgentLocalModelList = z.infer<typeof AgentLocalModelListSchema>

export const AgentBackendStatusSchema = z.object({
  backend: AgentBackendIdSchema,
  available: z.boolean(),
  reason: z.string().nullable().optional(),
  detail: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  minimumRequired: z.string().nullable().optional()
})
export type AgentBackendStatus = z.infer<typeof AgentBackendStatusSchema>

export const BackendStatusesResponseSchema = z.object({
  claude_cli: AgentBackendStatusSchema,
  codex_cli: AgentBackendStatusSchema,
  antigravity_cli: AgentBackendStatusSchema,
  local_openai_compatible: AgentBackendStatusSchema,
  /**
   * False when this device cannot produce the vault key, so the session runs
   * against in-memory stores and the transcript dies with the process. The
   * backends themselves are unaffected — only the history is.
   */
  historyPersisted: z.boolean().optional()
})
export type BackendStatusesResponse = z.infer<typeof BackendStatusesResponseSchema>

export const MessageRoleSchema = z.enum(['user', 'assistant', 'tool_call', 'tool_result', 'system'])
export type MessageRole = z.infer<typeof MessageRoleSchema>

export const MessageStatusSchema = z.enum([
  'pending',
  'streaming',
  'completed',
  'cancelled',
  'error'
])
export type MessageStatus = z.infer<typeof MessageStatusSchema>

export const UserContentSchema = z.object({ text: z.string() })
export const AgentSourceKindSchema = z.enum([
  'note',
  'task',
  'inbox',
  'journal',
  'calendar_event',
  'project',
  'folder'
])
export type AgentSourceKind = z.infer<typeof AgentSourceKindSchema>

export const AgentSourceRefSchema = z
  .object({
    kind: AgentSourceKindSchema,
    id: z.string().min(1),
    title: z.string().min(1),
    href: z.string().min(1),
    icon: z.string().min(1).nullable().optional(),
    itemType: z.string().min(1).optional(),
    visualType: z.string().min(1).optional()
  })
  .strict()
export type AgentSourceRef = z.infer<typeof AgentSourceRefSchema>

/** Why the local tool probe turned vault tools off, in terms the chat can explain. */
export const AgentToolsOffReasonSchema = z.enum([
  'tools_rejected',
  'no_tool_call',
  'tool_result_rejected',
  'streaming_unsupported'
])
export type AgentToolsOffReason = z.infer<typeof AgentToolsOffReasonSchema>

export const AssistantContentSchema = z.object({
  text: z.string(),
  sources: z.array(AgentSourceRefSchema).optional(),
  /**
   * The model's visible reasoning (Claude thinking, Codex reasoning summary).
   * Optional: messages written before it existed, and backends that expose no
   * reasoning, simply have none. Display only; never fed back into a prompt.
   */
  reasoning: z.string().optional(),
  /** Turn start to the last reasoning token, for the "Thought for Ns" summary. */
  reasoningDurationMs: z.number().int().nonnegative().optional(),
  /**
   * Set when the local provider failed the tool probe and the turn ran without tools.
   * `detail` is the provider's own error text, if any. `reason` is absent on messages
   * written before it existed, and a value this app does not know reads as absent.
   * Optional so older messages parse, and older apps strip it. Display only; never fed
   * back into a prompt.
   */
  toolsUnavailable: z
    .object({
      detail: z.string().nullable(),
      reason: AgentToolsOffReasonSchema.optional().catch(undefined)
    })
    .optional(),
  /**
   * Set when the built-in backend ended the turn at its step limit, so the chat offers
   * Continue. Optional so older messages parse, and older apps strip it. Display only;
   * never fed back into a prompt.
   */
  stepLimitReached: z.boolean().optional()
})
export const ToolCallStatusSchema = z.enum([
  'pending',
  'approved',
  'denied',
  'completed',
  'failed',
  'input-streaming',
  'approval-requested',
  'approval-responded',
  'input-available',
  'output-available',
  'output-error',
  'output-denied'
])
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>

export const ToolCallContentSchema = z.object({
  tool: z.string(),
  args: z.record(z.string(), z.unknown()),
  status: ToolCallStatusSchema,
  approvedArgs: z.record(z.string(), z.unknown()).optional(),
  output: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional()
})
export const ToolResultContentSchema = z.object({
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional()
})
export const SystemContentSchema = z.object({
  kind: z.enum(['context_attached', 'compacted', 'backend_changed']),
  payload: z.record(z.string(), z.unknown())
})

export const MessageContentSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), data: UserContentSchema }),
  z.object({ role: z.literal('assistant'), data: AssistantContentSchema }),
  z.object({ role: z.literal('tool_call'), data: ToolCallContentSchema }),
  z.object({ role: z.literal('tool_result'), data: ToolResultContentSchema }),
  z.object({ role: z.literal('system'), data: SystemContentSchema })
])
export type MessageContent = z.infer<typeof MessageContentSchema>

export const AttachmentSnapshotSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('inline_note'),
    title: z.string(),
    contentMarkdown: z.string(),
    truncated: z.boolean()
  }),
  z.object({
    mode: z.literal('inline_journal'),
    date: z.string(),
    contentMarkdown: z.string(),
    truncated: z.boolean()
  }),
  z.object({
    mode: z.literal('inline_task'),
    title: z.string(),
    status: z.string(),
    due: z.string().optional(),
    project: z.string().optional(),
    notes: z.string().optional()
  }),
  z.object({
    mode: z.literal('inline_project'),
    name: z.string(),
    status: z.string().optional(),
    taskCount: z.number().optional()
  }),
  z.object({
    mode: z.literal('reference_only'),
    path: z.string().optional(),
    id: z.string().optional()
  })
])

export const MessageAttachmentSchema = z.object({
  kind: z.enum([
    'note',
    'folder',
    'task',
    'project',
    'journal',
    'current_note',
    'inbox',
    'calendar_event'
  ]),
  refId: z.string(),
  label: z.string(),
  snapshotAt: z.number(),
  snapshot: AttachmentSnapshotSchema
})
export type MessageAttachment = z.infer<typeof MessageAttachmentSchema>

export interface Conversation {
  id: string
  vaultId: string
  title: string
  backend: AgentBackendId
  backendModel: string | null
  trustList: string[]
  pinned: boolean
  vectorClock: VectorClock
  fieldClocks: FieldClocks
  createdAt: number
  updatedAt: number
  deletedAt: number | null
  lastSyncedAt: number | null
}

export const ConversationSchema = z.object({
  id: z.string(),
  vaultId: z.string(),
  title: z.string(),
  backend: AgentBackendIdSchema,
  backendModel: z.string().nullable(),
  trustList: z.array(z.string()),
  pinned: z.boolean(),
  vectorClock: VectorClockSchema,
  fieldClocks: FieldClocksSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
  deletedAt: z.number().nullable(),
  lastSyncedAt: z.number().nullable()
})

export interface Message {
  id: string
  conversationId: string
  role: MessageRole
  content: MessageContent
  toolCallId: string | null
  attachments: MessageAttachment[]
  status: MessageStatus
  vectorClock: VectorClock
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export const MessageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: MessageRoleSchema,
  content: MessageContentSchema,
  toolCallId: z.string().nullable(),
  attachments: z.array(MessageAttachmentSchema),
  status: MessageStatusSchema,
  vectorClock: VectorClockSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
  deletedAt: z.number().nullable()
})

export const SendTurnRequestSchema = z.object({
  conversationId: z.string(),
  sourceWindowId: z.string(),
  text: z.string(),
  attachments: z.array(AttachmentInputSchema),
  backendOptions: AgentBackendOptionsSchema,
  permissions: AgentTurnPermissionsSchema.optional()
})
export type SendTurnRequest = z.infer<typeof SendTurnRequestSchema>

/** `null` means the window has Agent Chat open but no conversation selected. */
export const AgentStreamTargetRequestSchema = z.object({
  conversationId: z.string().nullable()
})
export type AgentStreamTargetRequest = z.infer<typeof AgentStreamTargetRequestSchema>

export const SendTurnResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  /** The id the started turn's events carry. Absent from older main builds. */
  turnId: z.string().optional(),
  /** Set when the refusal is another turn still holding the conversation. */
  reason: z.literal('turn_in_flight').optional()
})
export type SendTurnResponse = z.infer<typeof SendTurnResponseSchema>

/**
 * How far a standing "always allow" reaches.
 *
 * `conversation` dies with the chat, which is the only scope that existed
 * before and stays the default so an older renderer's `allow_always` keeps
 * meaning exactly what it used to. `vault` outlives it and is therefore
 * revocable in Settings; nothing may grant one without offering that.
 */
export const AlwaysAllowScopeSchema = z.enum(['conversation', 'vault'])
export type AlwaysAllowScope = z.infer<typeof AlwaysAllowScopeSchema>

export const ApproveToolDecisionSchema = z.union([
  z.object({ kind: z.literal('allow') }),
  z.object({
    kind: z.literal('allow_always'),
    scope: AlwaysAllowScopeSchema.default('conversation')
  }),
  z.object({ kind: z.literal('edit_allow'), editedArgs: z.unknown() }),
  z.object({ kind: z.literal('deny') })
])
export type ApproveToolDecision = z.infer<typeof ApproveToolDecisionSchema>

export const EditTrustListRequestSchema = z.object({
  /** Absent only for a vault-scoped edit, which no conversation owns. */
  conversationId: z.string().optional(),
  add: z.array(z.string()).optional(),
  remove: z.array(z.string()).optional(),
  scope: AlwaysAllowScopeSchema.default('conversation')
})
export type EditTrustListRequest = z.infer<typeof EditTrustListRequestSchema>

/** The vault-scoped standing grants, for the Settings list that revokes them. */
export const AgentToolGrantsSchema = z.object({
  tools: z.array(z.string())
})
export type AgentToolGrants = z.infer<typeof AgentToolGrantsSchema>

export const ApproveToolRequestSchema = z.object({
  conversationId: z.string(),
  toolCallId: z.string(),
  decision: ApproveToolDecisionSchema
})
export type ApproveToolRequest = z.infer<typeof ApproveToolRequestSchema>

export const PreviewDiffRequestSchema = z.object({
  conversationId: z.string(),
  toolCallId: z.string()
})
export type PreviewDiffRequest = z.infer<typeof PreviewDiffRequestSchema>

/**
 * Which shape the approval card should draw for a pending write.
 *
 * `fields` and `body` are not two renderings of one thing: a task moving its
 * due date and a note gaining three paragraphs are different pictures, and a
 * two-column text diff is the wrong primitive for `due 12 Oct -> 15 Oct`.
 * `loss` is for deletes, which have no "after" to show at all — only what the
 * user is about to stop having.
 */
export const ChangePreviewKindSchema = z.enum(['none', 'fields', 'body', 'loss'])
export type ChangePreviewKind = z.infer<typeof ChangePreviewKindSchema>

export const ChangePreviewItemTypeSchema = z.enum([
  'note',
  'folder',
  'task',
  'journal',
  'inbox',
  'project',
  'status',
  'canvas'
])
export type ChangePreviewItemType = z.infer<typeof ChangePreviewItemTypeSchema>

export const ChangePreviewIntentSchema = z.enum(['create', 'update', 'delete', 'move', 'reorder'])
export type ChangePreviewIntent = z.infer<typeof ChangePreviewIntentSchema>

/**
 * One metadata change. `key` is a stable identifier (`due_date`, `status`),
 * never a sentence: the label is localized in the renderer, because main has no
 * locale. `null` means the field was or becomes unset, which the card has to
 * distinguish from the empty string.
 */
export const ChangePreviewFieldSchema = z.object({
  key: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable()
})
export type ChangePreviewField = z.infer<typeof ChangePreviewFieldSchema>

export const ChangePreviewBodySchema = z.object({
  current: z.string(),
  candidate: z.string()
})
export type ChangePreviewBody = z.infer<typeof ChangePreviewBodySchema>

export const ChangePreviewSchema = z.object({
  kind: ChangePreviewKindSchema,
  item: z.object({
    type: ChangePreviewItemTypeSchema,
    /** `null` for a create, which has no id until the write lands. */
    id: z.string().nullable(),
    title: z.string(),
    /** Where the item lives — folder path, project name, journal date. */
    context: z.string().nullable()
  }),
  intent: ChangePreviewIntentSchema,
  fields: z.array(ChangePreviewFieldSchema),
  body: ChangePreviewBodySchema.nullable(),
  /** What a delete takes with it, as already-humanized counts. */
  loss: z.array(z.string()),
  destructive: z.boolean()
})
export type ChangePreview = z.infer<typeof ChangePreviewSchema>

export const PreviewDiffResponseSchema = z.object({
  /**
   * The legacy note-body triple. Superseded by `preview`, which describes every
   * item type rather than only a markdown body, and kept populated so a window
   * running an older renderer bundle still has something it can draw.
   */
  title: z.string(),
  current: z.string(),
  candidate: z.string(),
  preview: ChangePreviewSchema
})
export type PreviewDiffResponse = z.infer<typeof PreviewDiffResponseSchema>

/**
 * The page that reviews a pending body edit in place, instead of the agent pane.
 *
 * A note is addressed by id. A journal is addressed by date, because that is
 * what both the tool and the journal page key on, and the entry may not exist
 * yet when the agent asks to write it.
 */
export const AgentReviewTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('note'), id: z.string() }),
  z.object({ kind: z.literal('journal'), date: z.string() })
])
export type AgentReviewTarget = z.infer<typeof AgentReviewTargetSchema>

/**
 * Body edits the user reviews inside the note or journal itself. These always
 * ask: a standing approval (conversation or vault) is ignored for them, so the
 * user sees every rewrite of their own writing before it lands. Only the global
 * `always_accept` preference skips the review.
 */
export const IN_PAGE_REVIEW_TOOL_NAMES = [
  'vault_update_note',
  'vault_update_journal_entry'
] as const

export function isInPageReviewTool(toolName: string): boolean {
  return (IN_PAGE_REVIEW_TOOL_NAMES as readonly string[]).includes(toolName)
}

export const BinaryStatusSchema = z.object({
  detected: z.boolean(),
  version: z.string().nullable(),
  meetsMinimum: z.boolean(),
  minimumRequired: z.string(),
  installHint: z.string().nullable()
})
export type BinaryStatus = z.infer<typeof BinaryStatusSchema>

export const AgentEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('message_upserted'),
    message: MessageSchema
  }),
  z.object({
    kind: z.literal('conversation_updated'),
    conversation: ConversationSchema
  }),
  z.object({
    kind: z.literal('assistant_text_delta'),
    conversationId: z.string(),
    messageId: z.string(),
    text: z.string()
  }),
  /** Per-token like `assistant_text_delta`, and addressed the same way. */
  z.object({
    kind: z.literal('assistant_reasoning_delta'),
    conversationId: z.string(),
    messageId: z.string(),
    text: z.string()
  }),
  z.object({
    kind: z.literal('tool_call_started'),
    conversationId: z.string(),
    toolCallId: z.string(),
    name: z.string(),
    args: z.unknown()
  }),
  z.object({
    kind: z.literal('tool_call_pending_approval'),
    conversationId: z.string(),
    toolCallId: z.string(),
    name: z.string(),
    args: z.unknown(),
    /**
     * True whenever `previewKind` is not `none`. Redundant on purpose: it is
     * what the shipped renderer branches on, and dropping it would make an
     * older window render no preview at all rather than a coarser one.
     */
    requiresDiff: z.boolean(),
    previewKind: ChangePreviewKindSchema,
    /**
     * Set when the edit is reviewed in the note or journal page rather than in
     * the agent pane. Optional so events from an older main still parse; absent
     * or null means the pane keeps showing the full approval card.
     */
    reviewTarget: AgentReviewTargetSchema.nullable().optional(),
    /**
     * Tauri only (#3551): whether the card offers "Allow always", false for a
     * call the gate never trusts (a delete, a file export, an in-page review).
     * Electron's main never sets it and its renderer never reads it.
     */
    canAlwaysAllow: z.boolean().optional()
  }),
  z.object({
    kind: z.literal('tool_call_completed'),
    conversationId: z.string(),
    toolCallId: z.string(),
    result: z.unknown()
  }),
  z.object({
    kind: z.literal('tool_call_failed'),
    conversationId: z.string(),
    toolCallId: z.string(),
    error: z.object({ code: z.string(), message: z.string() })
  }),
  z.object({ kind: z.literal('turn_completed'), conversationId: z.string(), turnId: z.string() }),
  z.object({ kind: z.literal('turn_cancelled'), conversationId: z.string(), turnId: z.string() }),
  z.object({
    kind: z.literal('turn_error'),
    conversationId: z.string(),
    turnId: z.string(),
    message: z.string()
  })
])
export type AgentEvent = z.infer<typeof AgentEventSchema>
