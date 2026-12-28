import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { memo, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  AgentEvent,
  AgentReviewTarget,
  BackendStatusesResponse,
  Conversation,
  Message
} from '@memry/contracts/ipc-agent'

import type * as Bindings from '../../../../generated/bindings'

const t = (key: string) => key
const i18n = { language: 'en' }

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t, i18n })
}))

const agentServiceMock = vi.hoisted(() => ({
  listConversations: vi.fn(),
  createConversation: vi.fn(),
  loadConversation: vi.fn(),
  sendTurn: vi.fn(),
  cancelTurn: vi.fn(),
  approveTool: vi.fn(),
  editTrustList: vi.fn(),
  getBackendStatuses: vi.fn(),
  getDisclosureState: vi.fn(),
  acceptDisclosure: vi.fn(),
  getWindowId: vi.fn(),
  setStreamTarget: vi.fn(),
  onEvent: vi.fn(),
  onConversationsChanged: vi.fn()
}))

const commandsMock = vi.hoisted(() => ({
  agentGetPreferences: vi.fn(),
  agentGetLocalProviderSettings: vi.fn(),
  agentListLocalModels: vi.fn(),
  agentListBackendModels: vi.fn(),
  agentPreviewDiff: vi.fn(),
  calendarGetProviderStatus: vi.fn(),
  searchQuery: vi.fn(),
  calendarListEvents: vi.fn()
}))

const tabState = vi.hoisted(() => ({
  updateTabTitle: vi.fn(),
  openTab: vi.fn(),
  tabGroups: {
    main: {
      id: 'main',
      activeTabId: 'agent-tab-1',
      isActive: true,
      back: [],
      forward: [],
      tabs: [
        {
          id: 'agent-tab-1',
          type: 'agent-chat',
          title: 'Initial title',
          icon: 'bot',
          path: '/agent-chat/conv-1',
          entityId: 'conv-1',
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false,
          openedAt: 1,
          lastAccessedAt: 1
        }
      ]
    }
  }
}))

const tabsHookResult = vi.hoisted(() => ({
  state: { tabGroups: tabState.tabGroups },
  updateTabTitle: tabState.updateTabTitle
}))
const tabActionsHookResult = vi.hoisted(() => ({ openTab: tabState.openTab }))
const dayPanelHookResult = vi.hoisted(() => ({ close: vi.fn() }))
const aiSettingsHookResult = vi.hoisted(() => ({
  enabled: true,
  isLoading: false,
  reload: async () => {}
}))

vi.mock('@/services/agent-service', () => ({
  agentService: agentServiceMock
}))

vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      ...commandsMock
    }
  }
})

vi.mock('@/contexts/tabs', () => ({
  useTabActionsOptional: () => null,
  useActiveTab: () => null,
  useTabs: () => tabsHookResult,
  useTabActions: () => tabActionsHookResult
}))

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => dayPanelHookResult
}))

vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: () => aiSettingsHookResult
}))

vi.mock('@/lib/save-registry', () => ({
  flushAllPendingSaves: async () => undefined
}))

vi.mock('@/services/notes-service', () => ({
  onNoteUpdated: () => () => undefined,
  notesService: { get: vi.fn().mockResolvedValue(null) }
}))

vi.mock('@/services/journal-service', () => ({
  onJournalEntryUpdated: () => () => undefined,
  onJournalExternalChange: () => () => undefined
}))

import { SettingsModalProvider } from '@/contexts/settings-modal-context'
import { useAgentBodyReview } from '@/components/note/agent-review/use-agent-body-review'
import {
  AgentProvider,
  useAgentActions,
  useAgentActionsOptional,
  useAgentApprovals,
  useAgentApprovalsOptional,
  useAgentMessages,
  useAgentMessagesOptional,
  useAgentMeta,
  useAgentMetaOptional,
  type AgentActionsContextValue
} from '../agent-context'
import { AgentConversationTab } from '../agent-conversation-tab'
import { AgentPane } from '../agent-pane'
import { AgentTabTitleSync } from '../agent-tab-title-sync'
import { Composer } from '../composer'
import { ToolCallMessage } from '../messages/tool-call-message'
import { SidebarTabs } from '../sidebar-tabs'

const backendStatuses: BackendStatusesResponse = {
  claude_cli: {
    backend: 'claude_cli',
    available: true,
    version: '2.1.0',
    minimumRequired: '2.1.0',
    reason: null,
    detail: null
  },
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

const initialConversation: Conversation = {
  id: 'conv-1',
  vaultId: 'vault-1',
  title: 'Initial title',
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

const toolCallMessage: Message = {
  id: 'tool-call-msg-1',
  conversationId: 'conv-1',
  role: 'tool_call',
  content: {
    role: 'tool_call',
    data: {
      tool: 'vault_search_notes',
      args: { query: 'roadmap' },
      status: 'output-available',
      output: { hits: 3 }
    }
  },
  toolCallId: 'tool-1',
  attachments: [],
  status: 'completed',
  vectorClock: {},
  createdAt: 101,
  updatedAt: 101,
  deletedAt: null
}

const streamingAssistantMessage: Message = {
  id: 'assistant-1',
  conversationId: 'conv-1',
  role: 'assistant',
  content: { role: 'assistant', data: { text: '' } },
  toolCallId: null,
  attachments: [],
  status: 'streaming',
  vectorClock: {},
  createdAt: 102,
  updatedAt: 102,
  deletedAt: null
}

const noteTarget: AgentReviewTarget = { kind: 'note', id: 'note-1' }
const journalTarget: AgentReviewTarget = { kind: 'journal', date: '2026-04-10' }

describe('AgentContext streaming isolation', () => {
  let frames: Map<number, () => void>
  let nextFrameId: number
  let frameTime: number
  let emitEvent: (event: AgentEvent) => void

  beforeEach(() => {
    localStorage.clear()
    frames = new Map()
    nextFrameId = 1
    frameTime = 0
    emitEvent = () => {}
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextFrameId
      nextFrameId += 1
      frames.set(id, () => {
        frameTime += 100
        callback(frameTime)
      })
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
      frames.delete(handle)
    })

    tabState.updateTabTitle.mockReset()
    tabState.openTab.mockReset()
    commandsMock.agentGetPreferences.mockResolvedValue({ accessMode: 'vault_only' })
    commandsMock.agentGetLocalProviderSettings.mockResolvedValue({
      enabled: false,
      baseUrl: '',
      model: '',
      preset: 'ollama'
    })
    commandsMock.agentListLocalModels.mockResolvedValue({ models: [] })
    commandsMock.agentListBackendModels.mockResolvedValue({
      backend: 'claude_cli',
      supportsCustomModel: true,
      models: []
    })
    commandsMock.calendarGetProviderStatus.mockResolvedValue({
      connected: false,
      email: null
    })
    commandsMock.agentPreviewDiff.mockResolvedValue({
      title: 'Roadmap',
      current: 'Before',
      candidate: 'Before\nAfter',
      preview: {
        kind: 'body',
        item: { type: 'note', id: 'note-1', title: 'Roadmap', context: null },
        intent: 'update',
        fields: [],
        body: { current: 'Before', candidate: 'Before\nAfter' },
        loss: [],
        destructive: false
      }
    })

    agentServiceMock.listConversations.mockResolvedValue([initialConversation])
    agentServiceMock.loadConversation.mockResolvedValue({
      conversation: initialConversation,
      messages: [toolCallMessage, streamingAssistantMessage]
    })
    agentServiceMock.getBackendStatuses.mockResolvedValue(backendStatuses)
    agentServiceMock.getDisclosureState.mockResolvedValue({ accepted: true })
    agentServiceMock.getWindowId.mockResolvedValue({ windowId: 'window-1' })
    agentServiceMock.setStreamTarget.mockImplementation(
      async (_input: unknown, handler: (event: AgentEvent) => void) => {
        emitEvent = handler
        return { ok: true }
      }
    )
    agentServiceMock.onEvent.mockImplementation((handler: (event: AgentEvent) => void) => {
      emitEvent = handler
      return () => {}
    })
    agentServiceMock.onConversationsChanged.mockReturnValue(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function flushFrames(): void {
    const batch = Array.from(frames.values())
    frames.clear()
    for (const run of batch) run()
  }

  it('produces zero re-renders in non-stream consumers across 50 streamed tokens while updating MessageStream and propagating approvals and meta changes', async () => {
    const renders = {
      noteReview: vi.fn(),
      journalReview: vi.fn(),
      toolCallRow: vi.fn(),
      composer: vi.fn(),
      sidebarTabs: vi.fn(),
      agentPane: vi.fn(),
      tabTitleSync: vi.fn(),
      conversationTab: vi.fn(),
      messageStreamSubscriber: vi.fn()
    }
    const captured: {
      actions: AgentActionsContextValue | null
      assistantText: string
      assistantReasoning: string
    } = {
      actions: null,
      assistantText: '',
      assistantReasoning: ''
    }

    const NotePageReviewProbe = memo(function NotePageReviewProbe() {
      renders.noteReview()
      const review = useAgentBodyReview(noteTarget)
      return <div data-testid="note-review">{review ? review.pending.toolCallId : 'idle'}</div>
    })

    const JournalPageReviewProbe = memo(function JournalPageReviewProbe() {
      renders.journalReview()
      const review = useAgentBodyReview(journalTarget)
      return <div data-testid="journal-review">{review ? review.pending.toolCallId : 'idle'}</div>
    })

    // Wraps each real component function directly so the spy measures ONLY
    // that component's own re-renders and not descendant MessageStream updates.
    const TrackedToolCallMessage = memo(function TrackedToolCallMessage({
      message
    }: {
      message: Message
    }) {
      renders.toolCallRow()
      return ToolCallMessage({ message })
    })

    const TrackedComposer = memo(function TrackedComposer() {
      renders.composer()
      return Composer({ conversationId: 'conv-1', sourceWindowId: 'window-1' })
    })

    const TrackedAgentPane = memo(function TrackedAgentPane() {
      renders.agentPane()
      return AgentPane()
    })

    const daySlot = <div>Day content</div>
    const agentSlot = <TrackedAgentPane />
    const TrackedSidebarTabs = memo(function TrackedSidebarTabs() {
      renders.sidebarTabs()
      return SidebarTabs({
        defaultTab: 'agent',
        children: { day: daySlot, agent: agentSlot }
      })
    })

    const TrackedAgentTabTitleSync = memo(function TrackedAgentTabTitleSync() {
      renders.tabTitleSync()
      return AgentTabTitleSync()
    })

    const TrackedConversationTab = memo(function TrackedConversationTab() {
      renders.conversationTab()
      return AgentConversationTab({ conversationId: 'conv-1' })
    })

    const MessagesSubscriberProbe = memo(function MessagesSubscriberProbe() {
      renders.messageStreamSubscriber()
      const messagesByConversation = useAgentMessages()
      const assistant = messagesByConversation['conv-1']?.find((m) => m.id === 'assistant-1')
      const text = assistant?.content.role === 'assistant' ? assistant.content.data.text : ''
      const reasoning =
        assistant?.content.role === 'assistant' ? (assistant.content.data.reasoning ?? '') : ''
      useEffect(() => {
        captured.assistantText = text
        captured.assistantReasoning = reasoning
      }, [text, reasoning])
      return <div data-testid="stream-probe">{text}</div>
    })

    const ActionsCapture = memo(function ActionsCapture() {
      const actions = useAgentActions()
      useEffect(() => {
        captured.actions = actions
      }, [actions])
      return null
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={queryClient}>
        <SettingsModalProvider>
          <AgentProvider>
            <ActionsCapture />
            <MessagesSubscriberProbe />
            <NotePageReviewProbe />
            <JournalPageReviewProbe />
            <TrackedToolCallMessage message={toolCallMessage} />
            <TrackedComposer />
            <TrackedSidebarTabs />
            <TrackedAgentTabTitleSync />
            <TrackedConversationTab />
          </AgentProvider>
        </SettingsModalProvider>
      </QueryClientProvider>
    )

    await waitFor(() => expect(captured.actions).not.toBeNull())
    await act(async () => {
      await captured.actions!.loadConversation('conv-1')
    })
    await waitFor(() =>
      expect(agentServiceMock.setStreamTarget).toHaveBeenLastCalledWith(
        { conversationId: 'conv-1' },
        expect.any(Function)
      )
    )
    // Settle initial mount effects (Composer preferences, focus timer).
    await act(async () => {
      await Promise.resolve()
    })

    const baselineCounts = {
      noteReview: renders.noteReview.mock.calls.length,
      journalReview: renders.journalReview.mock.calls.length,
      toolCallRow: renders.toolCallRow.mock.calls.length,
      composer: renders.composer.mock.calls.length,
      sidebarTabs: renders.sidebarTabs.mock.calls.length,
      agentPane: renders.agentPane.mock.calls.length,
      tabTitleSync: renders.tabTitleSync.mock.calls.length,
      conversationTab: renders.conversationTab.mock.calls.length,
      messageStreamSubscriber: renders.messageStreamSubscriber.mock.calls.length
    }
    const actionsBeforeStream = captured.actions
    const editTrustListBeforeStream = captured.actions?.editTrustList

    // Emit 50 interleaved text and reasoning deltas on separate frames so every
    // single delta commits a real React update through AgentProvider.
    const expectedTextTokens: string[] = []
    const expectedReasoningTokens: string[] = []
    for (let i = 0; i < 50; i += 1) {
      const isReasoning = i % 2 === 1
      const chunk = isReasoning ? `r${i} ` : `tok${i} `
      if (isReasoning) expectedReasoningTokens.push(chunk)
      else expectedTextTokens.push(chunk)
      act(() => {
        emitEvent({
          kind: isReasoning ? 'assistant_reasoning_delta' : 'assistant_text_delta',
          conversationId: 'conv-1',
          messageId: 'assistant-1',
          text: chunk
        })
        flushFrames()
      })
    }

    // Drain any remaining typewriter animation frames from useStreamingText.
    act(() => {
      for (let step = 0; step < 20 && frames.size > 0; step += 1) {
        flushFrames()
      }
    })

    const expectedText = expectedTextTokens.join('')
    const expectedReasoning = expectedReasoningTokens.join('')

    // Messages subscriber updated on every single one of the 50 streamed deltas.
    expect(renders.messageStreamSubscriber).toHaveBeenCalledTimes(
      baselineCounts.messageStreamSubscriber + 50
    )
    expect(captured.assistantText).toBe(expectedText)
    expect(captured.assistantReasoning).toBe(expectedReasoning)
    expect(screen.getByTestId('stream-probe')).toHaveTextContent(expectedText.trim())

    // Every non-stream consumer had ZERO extra renders across all 50 streamed tokens.
    expect(renders.noteReview).toHaveBeenCalledTimes(baselineCounts.noteReview)
    expect(renders.journalReview).toHaveBeenCalledTimes(baselineCounts.journalReview)
    expect(renders.toolCallRow).toHaveBeenCalledTimes(baselineCounts.toolCallRow)
    expect(renders.composer).toHaveBeenCalledTimes(baselineCounts.composer)
    expect(renders.sidebarTabs).toHaveBeenCalledTimes(baselineCounts.sidebarTabs)
    expect(renders.agentPane).toHaveBeenCalledTimes(baselineCounts.agentPane)
    expect(renders.tabTitleSync).toHaveBeenCalledTimes(baselineCounts.tabTitleSync)
    expect(renders.conversationTab).toHaveBeenCalledTimes(baselineCounts.conversationTab)
    expect(captured.actions).toBe(actionsBeforeStream)
    expect(captured.actions?.editTrustList).toBe(editTrustListBeforeStream)

    // Completing a non-pending read tool call keeps pendingApprovals reference-identical
    // so open NotePage/JournalPage reviews still do not re-render.
    act(() => {
      emitEvent({
        kind: 'tool_call_completed',
        conversationId: 'conv-1',
        toolCallId: 'tool-read-only',
        result: { ok: true }
      })
    })
    expect(renders.noteReview).toHaveBeenCalledTimes(baselineCounts.noteReview)
    expect(renders.journalReview).toHaveBeenCalledTimes(baselineCounts.journalReview)

    // A pending approval for note-1 propagates immediately to useAgentBodyReview.
    act(() => {
      emitEvent({
        kind: 'tool_call_pending_approval',
        conversationId: 'conv-1',
        toolCallId: 'gate-note-1',
        name: 'vault_update_note',
        args: { id: 'note-1', mode: 'append', content_markdown: 'After' },
        requiresDiff: true,
        previewKind: 'body',
        canAlwaysAllow: false,
        reviewTarget: noteTarget
      })
    })
    await waitFor(() => expect(screen.getByTestId('note-review')).toHaveTextContent('gate-note-1'))

    // Meta updates propagate immediately to AgentTabTitleSync and Composer.
    act(() => {
      emitEvent({
        kind: 'conversation_updated',
        conversation: { ...initialConversation, title: 'Renamed Roadmap' }
      })
    })
    expect(tabState.updateTabTitle).toHaveBeenCalledWith('agent-tab-1', 'Renamed Roadmap', 'main')

    const noteRendersBeforeError = renders.noteReview.mock.calls.length
    act(() => {
      captured.actions!.dispatch({ type: 'set_error', error: 'Rate limit exceeded' })
    })
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Rate limit exceeded')
    expect(renders.noteReview).toHaveBeenCalledTimes(noteRendersBeforeError)
  })

  it('enforces provider boundaries for strict hooks and returns null when inactive', () => {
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

    const { result } = renderHook(
      () => ({
        actions: useAgentActionsOptional(),
        meta: useAgentMetaOptional(),
        approvals: useAgentApprovalsOptional(),
        messages: useAgentMessagesOptional()
      }),
      {
        wrapper: ({ children }) => <AgentProvider active={false}>{children}</AgentProvider>
      }
    )

    expect(result.current).toEqual({
      actions: null,
      meta: null,
      approvals: null,
      messages: null
    })
  })
})
