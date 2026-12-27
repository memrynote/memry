import { useCallback, useRef } from 'react'
import { History } from 'lucide-react'
import { useT } from '@memry/i18n/renderer'

import { Composer, type ComposerHandle } from './composer'
import { ConversationHeader } from './conversation-header'
import { useAgentOptional } from './agent-context'
import { MessageStream } from './message-stream'
import { cn } from '@/lib/utils'

interface ConversationViewProps {
  conversationId: string | null
  layout?: 'sidebar' | 'workspace'
}

const workspaceOuterClassName =
  'mx-auto w-full max-w-[64rem] px-8 transition-[max-width] duration-300 ease-in-out lg:px-24'
const workspaceColumnClassName = 'mx-auto w-full max-w-[640px]'
const workspaceMessageListClassName = cn(workspaceColumnClassName, 'px-2')

export function ConversationView({
  conversationId,
  layout = 'sidebar'
}: ConversationViewProps): React.JSX.Element {
  const { t } = useT('common')
  const agent = useAgentOptional()
  const isWorkspace = layout === 'workspace'
  const composerRef = useRef<ComposerHandle>(null)
  const continueTurn = useCallback(() => {
    void composerRef.current?.send(t('agentChat.stepLimit.continue'))
  }, [t])

  if (!agent) {
    return (
      <div className="flex h-full items-start p-5 text-sm text-muted-foreground">
        {t('agentChat.conversationLoading')}
      </div>
    )
  }

  const { state } = agent
  const conversation = conversationId ? state.conversations[conversationId] : null

  if (conversationId && !conversation) {
    return (
      <div className="flex h-full items-start p-5 text-sm text-muted-foreground">
        {t('agentChat.conversationLoading')}
      </div>
    )
  }

  const messages = conversationId ? (state.messagesByConversation[conversationId] ?? []) : []
  const inFlight = conversationId ? state.inFlight[conversationId] === true : false
  const recentConversations =
    conversationId === null
      ? Object.values(state.conversations)
          .toSorted((left, right) => right.updatedAt - left.updatedAt)
          .slice(0, 5)
      : []
  const currentAgent = agent

  function cancelTurn(): void {
    if (!conversationId) return
    void currentAgent.cancelTurn(conversationId)
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape-to-stop shortcut on the conversation region
    <section
      className="flex h-full min-h-0 flex-col bg-background"
      aria-label={t('agentChat.title')}
      tabIndex={-1}
      onKeyDown={(event) => {
        // The prompt stays editable during a turn, so an Escape that already
        // closed the mention picker must not also stop the turn.
        if (!inFlight || event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        cancelTurn()
      }}
    >
      {conversation && !isWorkspace && <ConversationHeader conversation={conversation} />}
      {state.backendStatuses?.historyPersisted === false && (
        <p
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- live-region wrapper; <output> carries form-result semantics and different default display
          role="status"
          className="shrink-0 border-b border-border/60 bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
        >
          {t('agentChat.historyNotSaved')}
        </p>
      )}
      {conversationId === null && recentConversations.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className={cn(isWorkspace ? cn(workspaceOuterClassName, 'pb-3 pt-6') : 'px-3 py-4')}>
            <nav
              aria-label={t('agentChat.history')}
              className={cn('flex flex-col gap-1', isWorkspace && workspaceColumnClassName)}
            >
              <div className="flex items-center gap-1.5 px-2 pb-1 text-xs font-medium text-muted-foreground">
                <History className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t('agentChat.history')}</span>
              </div>
              {recentConversations.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void currentAgent.loadConversation(item.id)}
                  className="flex w-full min-w-0 items-center rounded-md px-2 py-1.5 text-start text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                </button>
              ))}
            </nav>
          </div>
        </div>
      ) : (
        <MessageStream
          messages={messages}
          inFlight={inFlight}
          contentClassName={isWorkspace ? cn(workspaceOuterClassName, 'pb-3 pt-6') : undefined}
          messageListClassName={isWorkspace ? workspaceMessageListClassName : undefined}
          onContinue={continueTurn}
        />
      )}
      {isWorkspace ? (
        <div className={cn(workspaceOuterClassName, 'shrink-0 pb-10')}>
          <div className={workspaceColumnClassName}>
            <Composer
              ref={composerRef}
              conversationId={conversationId}
              sourceWindowId={state.sourceWindowId}
            />
          </div>
        </div>
      ) : (
        <Composer
          ref={composerRef}
          conversationId={conversationId}
          sourceWindowId={state.sourceWindowId}
        />
      )}
    </section>
  )
}
