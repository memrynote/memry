import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Activity, useState, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { BackendStatusesResponse, Conversation } from '@memry/contracts/ipc-agent'

import type * as Bindings from '../../../../generated/bindings'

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
  calendarGetProviderStatus: vi.fn(),
  searchQuery: vi.fn(),
  calendarListEvents: vi.fn()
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
  useTabs: () => ({ openTab: vi.fn() }),
  useTabActions: () => ({ openTab: vi.fn() })
}))

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => ({ close: vi.fn() })
}))

vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: () => ({ enabled: true, isLoading: false, reload: async () => {} })
}))

import { SettingsModalProvider } from '@/contexts/settings-modal-context'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { AgentProvider, useAgentActions } from '../agent-context'
import { AgentConversationTab } from '../agent-conversation-tab'
import { AgentPane } from '../agent-pane'
import { SidebarTabs } from '../sidebar-tabs'

const readyBackendStatuses: BackendStatusesResponse = {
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

function makeConversation(id: string, title: string, vaultId = 'vault-a'): Conversation {
  return {
    id,
    vaultId,
    title,
    backend: 'claude_cli',
    backendModel: 'opus',
    trustList: [],
    pinned: false,
    vectorClock: {},
    fieldClocks: {},
    createdAt: 100,
    updatedAt: 100,
    deletedAt: null,
    lastSyncedAt: null
  }
}

function VaultShell({
  vaultPath,
  children
}: {
  vaultPath: string
  children: ReactNode
}): React.JSX.Element {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  )
  return (
    <QueryClientProvider client={queryClient}>
      <VaultScopeProvider vaultPath={vaultPath}>
        <SettingsModalProvider>
          <AgentProvider>{children}</AgentProvider>
        </SettingsModalProvider>
      </VaultScopeProvider>
    </QueryClientProvider>
  )
}

async function typeIntoComposer(text: string): Promise<HTMLElement> {
  const textbox = await screen.findByTestId('agent-composer-input')
  await userEvent.click(textbox)
  await userEvent.type(textbox, text)
  return textbox
}

async function clearComposer(): Promise<void> {
  const textbox = await screen.findByTestId('agent-composer-input')
  await userEvent.click(textbox)
  await userEvent.keyboard('{Control>}a{/Control}{Backspace}')
}

describe('Agent chat draft persistence (#8088)', () => {
  const conv1 = makeConversation('conv-1', 'Planning')
  const conv2 = makeConversation('conv-2', 'Review')
  const conversationsById: Record<string, Conversation> = {
    'conv-1': conv1,
    'conv-2': conv2
  }

  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()

    agentServiceMock.getWindowId.mockResolvedValue({ windowId: 'window-1' })
    agentServiceMock.getBackendStatuses.mockResolvedValue(readyBackendStatuses)
    agentServiceMock.getDisclosureState.mockResolvedValue({ accepted: true })
    agentServiceMock.listConversations.mockResolvedValue([conv1, conv2])
    agentServiceMock.loadConversation.mockImplementation(async ({ id }: { id: string }) => ({
      conversation: conversationsById[id] ?? null,
      messages: []
    }))
    agentServiceMock.createConversation.mockResolvedValue(makeConversation('conv-new', 'New chat'))
    agentServiceMock.sendTurn.mockResolvedValue({ ok: true, turnId: 'turn-1' })
    agentServiceMock.cancelTurn.mockResolvedValue({ ok: true })
    agentServiceMock.setStreamTarget.mockResolvedValue({ ok: true })
    agentServiceMock.onEvent.mockReturnValue(() => {})
    agentServiceMock.onConversationsChanged.mockReturnValue(() => {})

    commandsMock.agentGetPreferences.mockResolvedValue({
      accessMode: 'vault_only',
      toolApprovalMode: 'always_accept'
    })
    commandsMock.agentGetLocalProviderSettings.mockResolvedValue({
      preset: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      apiKeyConfigured: false,
      allowNonLoopback: false,
      thinking: 'default'
    })
    commandsMock.agentListLocalModels.mockResolvedValue({ models: [] })
    commandsMock.agentListBackendModels.mockResolvedValue({
      backend: 'claude_cli',
      supportsCustomModel: true,
      models: [{ id: 'opus', label: 'Opus' }]
    })
    commandsMock.calendarGetProviderStatus.mockResolvedValue({
      provider: 'google',
      connected: true
    })
    commandsMock.searchQuery.mockResolvedValue({
      groups: [],
      totalCount: 0,
      queryTimeMs: 0
    })
    commandsMock.calendarListEvents.mockResolvedValue({ events: [] })
  })

  it('preserves unsent text when navigating to another workspace tab and returning', async () => {
    function WorkspaceHost(): React.JSX.Element {
      const [view, setView] = useState<'chat' | 'note'>('chat')
      return (
        <div>
          <button type="button" onClick={() => setView('note')}>
            Go to Note
          </button>
          <button type="button" onClick={() => setView('chat')}>
            Back to Chat
          </button>
          {view === 'chat' ? (
            <AgentConversationTab conversationId="conv-1" />
          ) : (
            <div>Note view</div>
          )}
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <WorkspaceHost />
      </VaultShell>
    )

    await typeIntoComposer('Remember to check Q4 goals')
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(
      'Remember to check Q4 goals'
    )

    await userEvent.click(screen.getByRole('button', { name: 'Go to Note' }))
    expect(screen.getByText('Note view')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-composer-input')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Back to Chat' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent(
      'Remember to check Q4 goals'
    )
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('preserves unsent text when switching right sidebar views (Agent -> Day -> Agent)', async () => {
    render(
      <VaultShell vaultPath="/vault/a">
        <SidebarTabs defaultTab="agent">
          {{
            day: <div>Day panel</div>,
            agent: <AgentPane />
          }}
        </SidebarTabs>
      </VaultShell>
    )

    await typeIntoComposer('Unsent sidebar thought')
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('Unsent sidebar thought')

    await userEvent.click(screen.getByRole('tab', { name: 'Day' }))
    expect(screen.getByText('Day panel')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Agent' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent(
      'Unsent sidebar thought'
    )
  })

  it('keeps drafts isolated per conversation and never leaks them into another chat', async () => {
    function ConversationSwitcher(): React.JSX.Element {
      const { loadConversation, clearActiveConversation } = useAgentActions()
      return (
        <div>
          <button type="button" onClick={() => void loadConversation('conv-1')}>
            Open conv-1
          </button>
          <button type="button" onClick={() => void loadConversation('conv-2')}>
            Open conv-2
          </button>
          <button type="button" onClick={() => clearActiveConversation()}>
            Open new chat
          </button>
          <AgentPane />
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <ConversationSwitcher />
      </VaultShell>
    )

    await typeIntoComposer('Draft for brand new chat')

    await userEvent.click(screen.getByRole('button', { name: 'Open conv-1' }))
    await waitFor(() => expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(''))

    await typeIntoComposer('Draft for chat one')
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('Draft for chat one')

    await userEvent.click(screen.getByRole('button', { name: 'Open conv-2' }))
    await waitFor(() => expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(''))

    await typeIntoComposer('Draft for chat two')

    await userEvent.click(screen.getByRole('button', { name: 'Open conv-1' }))
    await waitFor(() =>
      expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('Draft for chat one')
    )

    await userEvent.click(screen.getByRole('button', { name: 'Open conv-2' }))
    await waitFor(() =>
      expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('Draft for chat two')
    )

    await userEvent.click(screen.getByRole('button', { name: 'Open new chat' }))
    await waitFor(() =>
      expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(
        'Draft for brand new chat'
      )
    )
  })

  it('carries a sidebar conversation draft over when opened in a workspace tab', async () => {
    function SidebarToTabHost(): React.JSX.Element {
      const { loadConversation } = useAgentActions()
      const [mode, setMode] = useState<'sidebar' | 'tab'>('sidebar')
      return (
        <div>
          <button type="button" onClick={() => void loadConversation('conv-1')}>
            Load conv-1
          </button>
          <button type="button" onClick={() => setMode('tab')}>
            Open in tab
          </button>
          {mode === 'sidebar' ? <AgentPane /> : <AgentConversationTab conversationId="conv-1" />}
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <SidebarToTabHost />
      </VaultShell>
    )

    await userEvent.click(screen.getByRole('button', { name: 'Load conv-1' }))
    await typeIntoComposer('Move me to a tab')

    await userEvent.click(screen.getByRole('button', { name: 'Open in tab' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('Move me to a tab')
  })

  it('isolates drafts per vault and syncs Vault A across Activity vault switches without resurrecting cleared drafts', async () => {
    function MultiVaultHost(): React.JSX.Element {
      const [activeVault, setActiveVault] = useState<'/vault/a' | '/vault/b'>('/vault/a')
      const [vaultAView, setVaultAView] = useState<'chat' | 'note'>('chat')
      return (
        <div>
          <button type="button" onClick={() => setActiveVault('/vault/a')}>
            Switch to Vault A
          </button>
          <button type="button" onClick={() => setActiveVault('/vault/b')}>
            Switch to Vault B
          </button>
          <button
            type="button"
            onClick={() => setVaultAView((v) => (v === 'chat' ? 'note' : 'chat'))}
          >
            Toggle Vault A view
          </button>
          <Activity mode={activeVault === '/vault/a' ? 'visible' : 'hidden'}>
            <div data-testid="vault-a">
              <VaultShell vaultPath="/vault/a">
                {vaultAView === 'chat' ? (
                  <AgentConversationTab conversationId="conv-1" />
                ) : (
                  <div>Vault A note</div>
                )}
              </VaultShell>
            </div>
          </Activity>
          <Activity mode={activeVault === '/vault/b' ? 'visible' : 'hidden'}>
            <div data-testid="vault-b">
              <VaultShell vaultPath="/vault/b">
                <AgentConversationTab conversationId="conv-1" />
              </VaultShell>
            </div>
          </Activity>
        </div>
      )
    }

    const queryVaultInput = (testId: string): HTMLElement | null =>
      screen.getByTestId(testId).querySelector<HTMLElement>('[data-testid="agent-composer-input"]')
    const waitActivityDestroy = async (): Promise<void> => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25))
      })
    }

    render(<MultiVaultHost />)

    const vaultAInput = await waitFor(() => {
      const input = queryVaultInput('vault-a')
      expect(input).not.toBeNull()
      return input!
    })
    await userEvent.click(vaultAInput)
    await userEvent.type(vaultAInput, 'Vault A private draft')
    expect(vaultAInput).toHaveTextContent('Vault A private draft')

    // Switch to Vault B and let Tiptap's scheduled destroy (1ms) run for hidden Vault A.
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Vault B' }))
    await waitActivityDestroy()

    await waitFor(() => expect(queryVaultInput('vault-b')).toHaveTextContent(''))

    // Switch back to Vault A: Vault A's draft is restored even after Activity hide/reveal.
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Vault A' }))
    await waitFor(() =>
      expect(queryVaultInput('vault-a')).toHaveTextContent('Vault A private draft')
    )

    // Remount Composer in Vault A so it mounts with a non-empty `initialDoc`, then send it.
    await userEvent.click(screen.getByRole('button', { name: 'Toggle Vault A view' }))
    await userEvent.click(screen.getByRole('button', { name: 'Toggle Vault A view' }))
    const remountedInput = await waitFor(() => {
      const input = queryVaultInput('vault-a')
      expect(input).toHaveTextContent('Vault A private draft')
      return input!
    })
    await userEvent.click(remountedInput)
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    await waitFor(() => expect(queryVaultInput('vault-a')).toHaveTextContent(''))

    // Hide and reveal Vault A again: stale `initialDoc` must NOT resurrect the sent draft.
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Vault B' }))
    await waitActivityDestroy()
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Vault A' }))
    await waitActivityDestroy()
    expect(queryVaultInput('vault-a')).toHaveTextContent('')
  })

  it('clears the draft after sending or discarding so it does not return on remount', async () => {
    function WorkspaceHost(): React.JSX.Element {
      const [view, setView] = useState<'chat' | 'note'>('chat')
      return (
        <div>
          <button type="button" onClick={() => setView('note')}>
            Go to Note
          </button>
          <button type="button" onClick={() => setView('chat')}>
            Back to Chat
          </button>
          {view === 'chat' ? (
            <AgentConversationTab conversationId="conv-1" />
          ) : (
            <div>Note view</div>
          )}
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <WorkspaceHost />
      </VaultShell>
    )

    // 1. Discard path: type -> switch away -> return -> delete all -> switch away -> return (empty).
    await typeIntoComposer('Will discard this')
    await userEvent.click(screen.getByRole('button', { name: 'Go to Note' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to Chat' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('Will discard this')

    await clearComposer()
    await userEvent.click(screen.getByRole('button', { name: 'Go to Note' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to Chat' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('')

    // 2. Send path: type -> send -> switch away -> return (empty).
    await typeIntoComposer('Ship it')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    await waitFor(() => expect(agentServiceMock.sendTurn).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('')

    await userEvent.click(screen.getByRole('button', { name: 'Go to Note' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to Chat' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('')
  })

  it('clears the new-chat draft after creating a conversation and sending, and keeps it on send failure', async () => {
    function NewChatHost(): React.JSX.Element {
      const { clearActiveConversation } = useAgentActions()
      const [visible, setVisible] = useState(true)
      return (
        <div>
          <button type="button" onClick={() => setVisible((v) => !v)}>
            Toggle view
          </button>
          <button type="button" onClick={() => clearActiveConversation()}>
            Back to new chat
          </button>
          {visible ? <AgentPane /> : <div>Other view</div>}
        </div>
      )
    }

    // Fail first send after createConversation succeeds: draft stays on the created conversation, not new chat.
    agentServiceMock.sendTurn.mockRejectedValueOnce(new Error('network blip'))

    render(
      <VaultShell vaultPath="/vault/a">
        <NewChatHost />
      </VaultShell>
    )

    await typeIntoComposer('First message in new chat')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })

    await waitFor(() => expect(agentServiceMock.createConversation).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(
        'First message in new chat'
      )
    )

    // New chat slot itself was cleared when moved to the created conversation.
    await userEvent.click(screen.getByRole('button', { name: 'Back to new chat' }))
    await waitFor(() => expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(''))

    // Now send successfully from a fresh new chat and verify toggling views leaves it empty.
    await typeIntoComposer('Second attempt')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    await waitFor(() => expect(agentServiceMock.sendTurn).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('')

    await userEvent.click(screen.getByRole('button', { name: 'Toggle view' }))
    await userEvent.click(screen.getByRole('button', { name: 'Toggle view' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('')
  })

  it('preserves attached files across view switches and isolates them per conversation', async () => {
    function FileDraftHost(): React.JSX.Element {
      const [conv, setConv] = useState<'conv-1' | 'conv-2' | null>('conv-1')
      return (
        <div>
          <button type="button" onClick={() => setConv(null)}>
            Leave chat
          </button>
          <button type="button" onClick={() => setConv('conv-1')}>
            Show conv-1
          </button>
          <button type="button" onClick={() => setConv('conv-2')}>
            Show conv-2
          </button>
          {conv ? <AgentConversationTab conversationId={conv} /> : <div>Settings view</div>}
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <FileDraftHost />
      </VaultShell>
    )

    await typeIntoComposer('Summarize this file')
    const box = screen.getByTestId('agent-composer-box')
    const file = new File(['hello world'], 'notes.md', { type: 'text/markdown' })
    fireEvent.drop(box, {
      dataTransfer: {
        types: ['Files'],
        files: Object.assign([file], { item: (index: number) => (index === 0 ? file : null) }),
        getData: () => ''
      }
    })
    expect(await screen.findByText('notes.md')).toBeInTheDocument()

    // Switch to another view and return -> both text and file chip survive.
    await userEvent.click(screen.getByRole('button', { name: 'Leave chat' }))
    expect(screen.getByText('Settings view')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show conv-1' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent(
      'Summarize this file'
    )
    expect(screen.getByText('notes.md')).toBeInTheDocument()

    // Switch to conv-2 -> neither text nor file chip leaks.
    await userEvent.click(screen.getByRole('button', { name: 'Show conv-2' }))
    await waitFor(() => expect(screen.getByTestId('agent-composer-input')).toHaveTextContent(''))
    expect(screen.queryByText('notes.md')).not.toBeInTheDocument()

    // Return to conv-1, send with attached file, switch away & return -> both text and file cleared.
    await userEvent.click(screen.getByRole('button', { name: 'Show conv-1' }))
    expect(await screen.findByText('notes.md')).toBeInTheDocument()
    const textbox = screen.getByTestId('agent-composer-input')
    await userEvent.click(textbox)
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    await waitFor(() => expect(agentServiceMock.sendTurn).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('notes.md')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Leave chat' }))
    await userEvent.click(screen.getByRole('button', { name: 'Show conv-1' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('')
    expect(screen.queryByText('notes.md')).not.toBeInTheDocument()
  })

  it('preserves inline mention chips across view switches and submits their attachments', async () => {
    commandsMock.searchQuery.mockResolvedValue({
      groups: [
        {
          type: 'note',
          totalInGroup: 1,
          results: [
            {
              id: 'note-1',
              type: 'note',
              title: 'Roadmap',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Roadmap', tags: [] }
            }
          ]
        }
      ],
      totalCount: 1,
      queryTimeMs: 1
    })

    function MentionDraftHost(): React.JSX.Element {
      const [view, setView] = useState<'chat' | 'tasks'>('chat')
      return (
        <div>
          <button type="button" onClick={() => setView('tasks')}>
            Go to Tasks
          </button>
          <button type="button" onClick={() => setView('chat')}>
            Back to Chat
          </button>
          {view === 'chat' ? (
            <AgentConversationTab conversationId="conv-1" />
          ) : (
            <div>Tasks view</div>
          )}
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <MentionDraftHost />
      </VaultShell>
    )

    await typeIntoComposer('Review @Road')
    const option = await screen.findByRole('option', { name: /Roadmap/i })
    await userEvent.click(option)
    expect(await screen.findByTestId('agent-mention-note-note-1')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Go to Tasks' }))
    expect(screen.getByText('Tasks view')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Back to Chat' }))
    expect(await screen.findByTestId('agent-mention-note-note-1')).toBeInTheDocument()
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('Review @Roadmap')

    await userEvent.click(screen.getByTestId('agent-composer-input'))
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(agentServiceMock.sendTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv-1',
          text: 'Review @Roadmap',
          attachments: [{ kind: 'note', ref_id: 'note-1', label: 'Roadmap' }]
        })
      )
    )
  })

  it('clears the draft when queuing a follow-up while a turn is in flight', async () => {
    function QueueHost(): React.JSX.Element {
      const [view, setView] = useState<'chat' | 'note'>('chat')
      return (
        <div>
          <button type="button" onClick={() => setView('note')}>
            Go to Note
          </button>
          <button type="button" onClick={() => setView('chat')}>
            Back to Chat
          </button>
          {view === 'chat' ? (
            <AgentConversationTab conversationId="conv-1" />
          ) : (
            <div>Note view</div>
          )}
        </div>
      )
    }

    render(
      <VaultShell vaultPath="/vault/a">
        <QueueHost />
      </VaultShell>
    )

    // Resolving sendTurn starts the turn; conv-1 stays inFlight until a turn_completed event arrives.
    await typeIntoComposer('First turn')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    await waitFor(() => expect(agentServiceMock.sendTurn).toHaveBeenCalledTimes(1))

    // Type a follow-up while in flight and queue it.
    await typeIntoComposer('Queued follow-up')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    expect(await screen.findByText('Queued follow-up')).toBeInTheDocument()
    expect(screen.getByTestId('agent-composer-input')).toHaveTextContent('')

    // Switch away and return -> composer stays empty (queued turn is not resurrected in the input).
    await userEvent.click(screen.getByRole('button', { name: 'Go to Note' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to Chat' }))
    expect(await screen.findByTestId('agent-composer-input')).toHaveTextContent('')
    expect(screen.getByText('Queued follow-up')).toBeInTheDocument()
  })

  it('clears a second mounted composer for the same conversation when the first sends', async () => {
    render(
      <VaultShell vaultPath="/vault/a">
        <div data-testid="pane-1">
          <AgentConversationTab conversationId="conv-1" />
        </div>
        <div data-testid="pane-2">
          <AgentConversationTab conversationId="conv-1" />
        </div>
      </VaultShell>
    )

    const [firstInput, secondInput] = await screen.findAllByTestId('agent-composer-input')
    await userEvent.click(firstInput)
    await userEvent.type(firstInput, 'Shared conversation draft')
    await waitFor(() => expect(secondInput).toHaveTextContent('Shared conversation draft'))

    await act(async () => {
      await userEvent.keyboard('{Enter}')
      await Promise.resolve()
    })
    await waitFor(() => expect(agentServiceMock.sendTurn).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(firstInput).toHaveTextContent('')
      expect(secondInput).toHaveTextContent('')
    })
  })
})
