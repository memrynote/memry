import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { History } from 'lucide-react'
import { useT } from '@memry/i18n/renderer'
import type { Conversation } from '@memry/contracts/ipc-agent'

import { useAISettingsContext } from '@/contexts/ai-settings-context'
import { useDayPanel } from '@/contexts/day-panel-context'
import { useTabActions } from '@/contexts/tabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Bot, CalendarDays, Expand, MoreHorizontal, PlusSignIcon, X } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useCaptionButtonsVisible } from '@/lib/window-chrome'
import {
  useAgentActionsOptional,
  useAgentApprovalsOptional,
  useAgentMetaOptional,
  type AgentMetaState
} from './agent-context'
import { selectOrderedConversations } from './agent-context.reducer'
import { preferredConversationDefaults } from './agent-model-preference'
import { ConversationList } from './conversation-list'

export type RightSidebarTab = 'day' | 'agent'

export const RIGHT_SIDEBAR_TAB_KEY = ['right', 'sidebar', 'tab'].join('-')
const RIGHT_SIDEBAR_TABS: ReadonlySet<string> = new Set(['day', 'agent'])

function isRightSidebarTab(value: string | null): value is RightSidebarTab {
  return value !== null && RIGHT_SIDEBAR_TABS.has(value)
}

interface SidebarTabsProps {
  children: { day: ReactNode; agent: ReactNode }
  defaultTab?: RightSidebarTab
  dayLabel?: string
  agentLabel?: string
  endAccessory?: ReactNode
}

function readInitialTab(defaultTab: RightSidebarTab): RightSidebarTab {
  try {
    const stored = localStorage.getItem(RIGHT_SIDEBAR_TAB_KEY)
    if (isRightSidebarTab(stored)) return stored
  } catch {
    // localStorage may be unavailable in tests or restricted renderer contexts.
  }
  return defaultTab
}

export function SidebarTabs({
  children,
  defaultTab = 'day',
  dayLabel,
  agentLabel,
  endAccessory
}: SidebarTabsProps): React.JSX.Element {
  const { t } = useT('common')
  const [active, setActive] = useState<RightSidebarTab>(() => readInitialTab(defaultTab))
  const { enabled: aiEnabled } = useAISettingsContext()
  const meta = useAgentMetaOptional()
  const pendingApprovals = useAgentApprovalsOptional()
  // Windows caption buttons take ~138px of this header. The full agent action row
  // no longer fits at the default panel width, so it folds into one menu; the
  // close button goes too, since the Day switch next to it does the same.
  const compactAgentActions = useCaptionButtonsVisible()
  const dayTabLabel = t('agentChat.sidebar.day')
  const agentTabLabel = t('agentChat.sidebar.agent')
  const resolvedActive = aiEnabled ? active : active === 'agent' ? 'day' : active
  const activeLabel =
    resolvedActive === 'day' ? (dayLabel ?? dayTabLabel) : (agentLabel ?? agentTabLabel)
  const visibleTabs: RightSidebarTab[] = aiEnabled ? ['day', 'agent'] : ['day']

  const selectTab = (tab: RightSidebarTab): void => {
    if (tab === 'agent') window.dispatchEvent(new Event('memry:agent-surface-opened'))
    setActive(tab)
  }

  // ARIA tabs: arrows move focus and selection (mirrored right-to-left), Home/End go to the ends.
  const onTablistKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
    const [prev, next] = rtl ? ['ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowRight']
    const count = visibleTabs.length
    const current = visibleTabs.indexOf(resolvedActive)
    const index =
      event.key === next
        ? (current + 1) % count
        : event.key === prev
          ? (current - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : -1
    const target = visibleTabs[index]
    if (!target) return
    event.preventDefault()
    selectTab(target)
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus()
  }

  useEffect(() => {
    try {
      localStorage.setItem(RIGHT_SIDEBAR_TAB_KEY, active)
    } catch {
      // localStorage may be unavailable in tests or restricted renderer contexts.
    }
  }, [active])

  const pendingApprovalCount = pendingApprovals?.length ?? 0
  const hasStreamingMessage = meta?.hasStreamingMessage ?? false
  const hasInFlightTurn = Object.values(meta?.inFlight ?? {}).some(Boolean)
  const hasBackgroundActivity =
    aiEnabled &&
    resolvedActive !== 'agent' &&
    (pendingApprovalCount > 0 || hasStreamingMessage || hasInFlightTurn)

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The header sits in the window title row (main.css), so its empty space drags the
          window; the controls opt out with no-drag. */}
      <div
        className="drag-region flex h-9 shrink-0 items-center gap-3 ps-3"
        // The panel owns the window's top-end corner, so it clears the Windows caption
        // buttons (--caption-reserve-end, 0 elsewhere; main.css).
        style={{
          paddingInlineEnd: endAccessory
            ? 'var(--caption-reserve-end)'
            : 'calc(0.75rem + var(--caption-reserve-end))'
        }}
      >
        {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- tablist container is not focusable by design; roving tabindex lives on the tabs */}
        <div
          role="tablist"
          aria-label={t('agentChat.sidebar.label')}
          onKeyDown={onTablistKeyDown}
          className="no-drag inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md border border-transparent bg-sidebar-surface p-0.5 hover:border-sidebar-border focus-within:border-sidebar-border"
        >
          <SidebarTabButton
            active={resolvedActive === 'day'}
            dataTour="rsb-day"
            label={dayTabLabel}
            onClick={() => selectTab('day')}
          >
            <CalendarDays className="size-4" aria-hidden="true" />
          </SidebarTabButton>
          {aiEnabled && (
            <SidebarTabButton
              active={resolvedActive === 'agent'}
              dataTour="rsb-agent"
              label={agentTabLabel}
              onClick={() => selectTab('agent')}
            >
              <Bot className="size-4" aria-hidden="true" />
              {hasBackgroundActivity && (
                <span
                  className="absolute end-1 top-1 size-1.5 rounded-full bg-primary"
                  aria-label={
                    pendingApprovalCount > 0
                      ? t('agentChat.sidebar.pendingApproval', { count: pendingApprovalCount })
                      : t('agentChat.sidebar.inProgress')
                  }
                />
              )}
            </SidebarTabButton>
          )}
        </div>
        <div
          data-slot="day-panel-header-actions"
          className="no-drag ms-auto flex min-w-0 items-center gap-2"
        >
          <div className="flex h-9 min-w-0 items-center gap-1.5 pt-0.5">
            {resolvedActive !== 'agent' ? (
              <span className="min-w-0 truncate text-[13px] font-medium tracking-[-0.01em] text-foreground transition-colors duration-150">
                {activeLabel}
              </span>
            ) : compactAgentActions ? (
              <AgentActionsMenu />
            ) : (
              <>
                <AgentConversationActions />
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t('agentChat.sidebar.close')}
                        title={t('agentChat.sidebar.close')}
                        onClick={() => setActive('day')}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="text-xs">
                      {t('agentChat.sidebar.close')}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </>
            )}
          </div>
          {endAccessory && (
            <div data-slot="day-panel-toggle-slot" className="flex shrink-0 items-center pe-[13px]">
              {endAccessory}
            </div>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {resolvedActive === 'day' ? children.day : children.agent}
      </div>
    </div>
  )
}

/** Opens the panel's active conversation as a tab and closes the panel. */
function useOpenActiveConversationInTab(): (() => void) | null {
  const { openTab } = useTabActions()
  const { close } = useDayPanel()
  const meta = useAgentMetaOptional()
  const actions = useAgentActionsOptional()
  const activeConversationId = meta?.activeConversationId
  const activeConversation =
    meta && activeConversationId ? meta.conversations[activeConversationId] : null
  if (!actions || !activeConversation) return null

  return () => {
    openTab({
      type: 'agent-chat',
      title: activeConversation.title,
      icon: 'bot',
      path: `/agent-chat/${activeConversation.id}`,
      entityId: activeConversation.id,
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
    close()
    actions.clearActiveConversation()
  }
}

function sortedConversations(meta: AgentMetaState): Conversation[] {
  return selectOrderedConversations(meta)
}

/** The conversation actions folded into one menu (Windows, see SidebarTabs). */
function AgentActionsMenu(): React.JSX.Element | null {
  const { t } = useT('common')
  const meta = useAgentMetaOptional()
  const actions = useAgentActionsOptional()
  const openActiveConversationInTab = useOpenActiveConversationInTab()

  if (meta?.disclosureAccepted !== true || !actions) return null

  const moreLabel = t('agentChat.sidebar.moreActions')
  const conversations = sortedConversations(meta)

  return (
    <TooltipProvider delayDuration={300}>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={moreLabel}
                title={moreLabel}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground"
              >
                <MoreHorizontal className="size-3.5" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            {moreLabel}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-56 p-1">
          <DropdownMenuItem
            className="text-xs"
            onSelect={() => void actions.createConversation(preferredConversationDefaults())}
          >
            <PlusSignIcon className="size-3.5" aria-hidden="true" />
            {t('agentChat.newConversation')}
          </DropdownMenuItem>
          {openActiveConversationInTab && (
            <DropdownMenuItem className="text-xs" onSelect={openActiveConversationInTab}>
              <Expand className="size-3.5" aria-hidden="true" />
              {t('agentChat.openInTab')}
            </DropdownMenuItem>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="text-xs" disabled={conversations.length === 0}>
              <History className="size-3.5" aria-hidden="true" />
              {t('agentChat.history')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-72 border-0 p-1">
              <ConversationList
                conversations={conversations}
                activeConversationId={meta.activeConversationId}
                onSelectConversation={(id) => void actions.loadConversation(id)}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

function AgentConversationActions(): React.JSX.Element | null {
  const { t } = useT('common')
  const meta = useAgentMetaOptional()
  const actions = useAgentActionsOptional()
  const openActiveConversationInTab = useOpenActiveConversationInTab()

  if (meta?.disclosureAccepted !== true || !actions) return null

  const currentActions = actions
  const newConversationLabel = t('agentChat.newConversation')
  const openInTabLabel = t('agentChat.openInTab')

  return (
    <div className="flex items-center gap-1">
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={newConversationLabel}
              title={newConversationLabel}
              onClick={() =>
                void currentActions.createConversation(preferredConversationDefaults())
              }
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <PlusSignIcon className="size-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            {newConversationLabel}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {openActiveConversationInTab && (
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={openInTabLabel}
                title={openInTabLabel}
                onClick={openActiveConversationInTab}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Expand className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="text-xs">
              {openInTabLabel}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      <AgentHistoryMenu />
    </div>
  )
}

function AgentHistoryMenu(): React.JSX.Element | null {
  const { t } = useT('common')
  const meta = useAgentMetaOptional()
  const actions = useAgentActionsOptional()

  if (meta?.disclosureAccepted !== true || !actions) return null

  const conversations = sortedConversations(meta)
  const historyLabel = t('agentChat.history')

  return (
    <TooltipProvider delayDuration={300}>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={historyLabel}
                title={historyLabel}
                disabled={conversations.length === 0}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground"
              >
                <History className="size-3.5" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">
            {historyLabel}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="w-72 border-0 p-1">
          <ConversationList
            conversations={conversations}
            activeConversationId={meta.activeConversationId}
            onSelectConversation={(id) => void actions.loadConversation(id)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

function SidebarTabButton({
  active,
  label,
  onClick,
  children,
  dataTour
}: {
  active: boolean
  label: string
  onClick: () => void
  children: ReactNode
  dataTour?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      data-tour={dataTour}
      aria-label={label}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      title={label}
      onClick={onClick}
      className={cn(
        'relative inline-flex size-6 items-center justify-center rounded-[5px] transition-colors',
        active
          ? 'bg-background text-foreground shadow-sm'
          : 'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}
