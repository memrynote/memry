import { createContext, useContext, useMemo } from 'react'

import type {
  AgentBackendId,
  AgentBackendOptions,
  AgentTurnPermissions,
  ApproveToolRequest,
  AttachmentInput,
  Conversation,
  Message
} from '@memry/contracts/ipc-agent'

import type { AgentDraftStore } from './agent-draft-store'
import type { AgentAction, AgentState, PendingToolApproval } from './agent-context.reducer'

export interface AgentActionsContextValue {
  drafts: AgentDraftStore
  dispatch: React.Dispatch<AgentAction>
  refreshConversations: () => Promise<void>
  createConversation: (input?: {
    backend?: AgentBackendId
    backendModel?: string | null
  }) => Promise<Conversation>
  loadConversation: (id: string, options?: { activate?: boolean }) => Promise<void>
  clearActiveConversation: () => void
  sendTurn: (input: {
    conversationId: string
    sourceWindowId: string
    text: string
    backendOptions: AgentBackendOptions
    permissions?: AgentTurnPermissions
    attachments?: AttachmentInput[]
  }) => Promise<void>
  cancelTurn: (conversationId: string) => Promise<void>
  approveTool: (input: ApproveToolRequest) => Promise<void>
  editTrustList: (input: {
    conversationId: string
    add?: string[]
    remove?: string[]
  }) => Promise<void>
  acceptDisclosure: () => Promise<void>
}

export type AgentMetaState = Pick<
  AgentState,
  | 'backendStatuses'
  | 'disclosureAccepted'
  | 'sourceWindowId'
  | 'activeConversationId'
  | 'conversations'
  | 'conversationIds'
  | 'hydratedConversationIds'
  | 'inFlight'
  | 'queuedTurns'
  | 'hasStreamingMessage'
  | 'error'
>

export type AgentMessagesByConversation = Record<string, Message[]>

export interface AgentContextValue extends AgentActionsContextValue {
  state: AgentState
}

export const AgentActionsContext = createContext<AgentActionsContextValue | null>(null)
export const AgentMetaContext = createContext<AgentMetaState | null>(null)
export const AgentApprovalsContext = createContext<PendingToolApproval[] | null>(null)
export const AgentMessagesContext = createContext<AgentMessagesByConversation | null>(null)

export function useAgentActions(): AgentActionsContextValue {
  const context = useContext(AgentActionsContext)
  if (!context) throw new Error('useAgentActions must be used within AgentProvider')
  return context
}

export function useAgentActionsOptional(): AgentActionsContextValue | null {
  return useContext(AgentActionsContext)
}

export function useAgentMeta(): AgentMetaState {
  const context = useContext(AgentMetaContext)
  if (!context) throw new Error('useAgentMeta must be used within AgentProvider')
  return context
}

export function useAgentMetaOptional(): AgentMetaState | null {
  return useContext(AgentMetaContext)
}

export function useAgentApprovals(): PendingToolApproval[] {
  const context = useContext(AgentApprovalsContext)
  if (!context) throw new Error('useAgentApprovals must be used within AgentProvider')
  return context
}

export function useAgentApprovalsOptional(): PendingToolApproval[] | null {
  return useContext(AgentApprovalsContext)
}

export function useAgentMessages(): AgentMessagesByConversation {
  const context = useContext(AgentMessagesContext)
  if (!context) throw new Error('useAgentMessages must be used within AgentProvider')
  return context
}

export function useAgentMessagesOptional(): AgentMessagesByConversation | null {
  return useContext(AgentMessagesContext)
}

export function useAgent(): AgentContextValue {
  const actions = useAgentActionsOptional()
  const meta = useAgentMetaOptional()
  const pendingApprovals = useAgentApprovalsOptional()
  const messagesByConversation = useAgentMessagesOptional()
  if (!actions || !meta || !pendingApprovals || !messagesByConversation) {
    throw new Error('useAgent must be used within AgentProvider')
  }
  return useMemo<AgentContextValue>(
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
