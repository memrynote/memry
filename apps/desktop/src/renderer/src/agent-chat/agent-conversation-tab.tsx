import { useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'

import { ConversationView } from './conversation-view'
import { useAgentActionsOptional, useAgentMetaOptional } from './agent-context'

interface AgentConversationTabProps {
  conversationId?: string
}

export function AgentConversationTab({
  conversationId
}: AgentConversationTabProps): React.JSX.Element {
  const { t } = useT('common')
  const meta = useAgentMetaOptional()
  const actions = useAgentActionsOptional()
  const loadConversation = actions?.loadConversation
  const [settledLoadId, setSettledLoadId] = useState<string | null>(null)
  const hasConversation = conversationId ? Boolean(meta?.conversations[conversationId]) : false
  const hasMessages = conversationId
    ? Boolean(meta?.hydratedConversationIds?.includes(conversationId))
    : false
  // A loaded conversation clears the marker, so a later reload (the list refresh
  // dropped it) shows the loading text again until that load settles.
  if (hasConversation && settledLoadId !== null) setSettledLoadId(null)

  useEffect(() => {
    // Depends on the stable loadConversation, not the context value: the value
    // changes on every dispatch, so a failed load's set_error would reload forever.
    if (!loadConversation || !conversationId || (hasConversation && hasMessages)) {
      return undefined
    }
    // agent-context reports the failure itself (error tracking, state.error); the
    // tab only needs to know the load is over so it stops showing the loading text.
    // A load superseded by a newer one (id change, eviction reload) never settles.
    let current = true
    const settle = (): void => {
      if (current) setSettledLoadId(conversationId)
    }
    loadConversation(conversationId, { activate: false }).then(settle, settle)
    return () => {
      current = false
    }
  }, [loadConversation, conversationId, hasConversation, hasMessages])

  if (conversationId && settledLoadId === conversationId && !hasConversation) {
    return (
      <div role="alert" className="flex h-full items-start p-5 text-sm text-destructive">
        {t('agentChat.errors.loadConversation')}
      </div>
    )
  }

  return <ConversationView conversationId={conversationId ?? null} layout="workspace" />
}
