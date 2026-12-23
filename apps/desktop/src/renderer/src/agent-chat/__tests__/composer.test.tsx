import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { toast } from 'sonner'
import type * as Bindings from '../../../../generated/bindings'
import type * as IpcBinary from '@/lib/ipc-binary'

const mockUseAgentOptional = vi.hoisted(() => vi.fn())
const mockUseActiveTab = vi.hoisted(() => vi.fn())
const mockPrepareVoiceMemoAudio = vi.hoisted(() => vi.fn())
// Dictation's `inbox_transcribe_audio` is a binary command, sent through `invokeBinary`.
const mockInvokeBinary = vi.hoisted(() => vi.fn())
const localProvider = vi.hoisted(() => ({
  agentGetLocalProviderSettings: vi.fn(),
  agentListLocalModels: vi.fn(),
  agentGetPreferences: vi.fn(),
  agentSetPreferences: vi.fn(),
  agentListBackendModels: vi.fn(),
  searchQuery: vi.fn()
}))
const mockConnectProvider = vi.hoisted(() => vi.fn())
const mockCalendarListEvents = vi.hoisted(() => vi.fn())
const mockGetProviderStatus = vi.hoisted(() => vi.fn())
const mockGetVoiceRecordingReadiness = vi.hoisted(() => vi.fn())

vi.mock('../agent-context', () => ({
  useAgentOptional: mockUseAgentOptional
}))

vi.mock('@/contexts/tabs', () => ({
  // The transcript keeps its scroll position in tab state; these tests render
  // it outside a tab, where that degrades to no persistence at all.
  useTabActionsOptional: () => null,
  useActiveTab: mockUseActiveTab
}))

vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      ...localProvider,
      calendarConnectProvider: mockConnectProvider,
      calendarListEvents: mockCalendarListEvents,
      calendarGetProviderStatus: mockGetProviderStatus,
      settingsGetVoiceRecordingReadiness: mockGetVoiceRecordingReadiness
    }
  }
})

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() }
}))

vi.mock('@/lib/ipc-binary', async (importOriginal) => ({
  ...(await importOriginal<typeof IpcBinary>()),
  invokeBinary: mockInvokeBinary
}))

vi.mock('@/lib/voice-memo-audio', () => ({
  prepareVoiceMemoAudio: mockPrepareVoiceMemoAudio
}))

vi.mock(
  '@/lib/pcm-capture',
  async () => (await import('@tests/utils/fake-pcm-capture')).pcmCaptureModule
)

import { SettingsModalProvider } from '@/contexts/settings-modal-context'
import { persistAgentModelPreference } from '../agent-model-preference'
import { Composer, type ComposerHandle } from '../composer'

const mockSendTurn = vi.fn()
const mockCancelTurn = vi.fn()
const mockCreateConversation = vi.fn()
const mockSearchQuery = vi.fn()
const mockGetUserMedia = vi.fn()
const readyBackendStatuses = {
  claude_cli: { backend: 'claude_cli', available: true },
  codex_cli: { backend: 'codex_cli', available: true },
  // Left unavailable on purpose: these cases assert what the Claude and Codex
  // sections show, and a third detected CLI would add a second model list to
  // every by-name query here.
  antigravity_cli: { backend: 'antigravity_cli', available: false, reason: 'missing_binary' },
  local_openai_compatible: { backend: 'local_openai_compatible', available: true }
}

function renderComposer(conversationId: string | null): ReturnType<typeof render> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <SettingsModalProvider>
        <Composer conversationId={conversationId} sourceWindowId="window-1" />
      </SettingsModalProvider>
    </QueryClientProvider>
  )
}

async function setPromptText(text: string): Promise<HTMLElement> {
  const textbox = screen.getByRole('textbox')
  await userEvent.click(textbox)
  await userEvent.keyboard('{Control>}a{/Control}{Backspace}')
  if (text) {
    await userEvent.type(textbox, text)
  }
  return textbox
}

async function submitPrompt(): Promise<void> {
  await act(async () => {
    await userEvent.keyboard('{Enter}')
    await Promise.resolve()
  })
}

async function openSettingsMenu(): Promise<void> {
  // The composer schedules an editor focus on mount; let it land before the
  // menu opens, or it fires mid-interaction and Radix closes the submenu.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  fireEvent.pointerDown(screen.getByTestId('agent-model-trigger'))
  await screen.findByRole('menuitem', { name: /web search/i })
  // Opening also kicks off the model/local-provider loads; settle them before
  // touching submenus so data landing mid-interaction can't detach content.
  await act(async () => {})
}

// Radix SubTrigger opens on click when the event carries no mouse pointerType,
// which is exactly what jsdom produces (same trick as dropdown-menu.test.tsx).
function openSubmenu(trigger: HTMLElement): void {
  fireEvent.click(trigger)
}

async function openModelSubmenu(): Promise<void> {
  await openSettingsMenu()
  openSubmenu(screen.getByTestId('agent-model-submenu-trigger'))
  await screen.findByPlaceholderText('Search models…')
}

function closeMenus(): void {
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.keyDown(document, { key: 'Escape' })
}

describe('Composer', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.mocked(toast.error).mockReset()
    mockGetUserMedia.mockReset()
    mockGetUserMedia.mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: mockGetUserMedia }
    })
    mockPrepareVoiceMemoAudio.mockReset()
    mockPrepareVoiceMemoAudio.mockResolvedValue({
      data: new ArrayBuffer(8),
      duration: 1.5,
      format: 'wav',
      waveform: []
    })
    mockGetVoiceRecordingReadiness.mockResolvedValue({
      ready: true,
      provider: 'local'
    })
    mockInvokeBinary.mockReset()
    mockSendTurn.mockReset()
    mockCancelTurn.mockReset()
    mockCreateConversation.mockReset()
    mockCreateConversation.mockResolvedValue({ id: 'conversation-2' })
    mockSearchQuery.mockReset()
    mockSearchQuery.mockResolvedValue({
      groups: [],
      totalCount: 0,
      queryTimeMs: 0
    })
    mockCalendarListEvents.mockReset()
    mockCalendarListEvents.mockResolvedValue({ events: [] })
    mockUseActiveTab.mockReturnValue(null)
    mockUseAgentOptional.mockReturnValue({
      state: {
        inFlight: {},
        conversations: {},
        backendStatuses: readyBackendStatuses
      },
      createConversation: mockCreateConversation,
      sendTurn: mockSendTurn,
      cancelTurn: mockCancelTurn
    })
    localProvider.searchQuery.mockImplementation(mockSearchQuery)
    mockGetProviderStatus.mockReset()
    mockGetProviderStatus.mockResolvedValue({ provider: 'google', connected: true })
    mockConnectProvider.mockReset()
    mockConnectProvider.mockResolvedValue({ success: true })
    localProvider.agentListBackendModels.mockImplementation(async ({ backend }) => ({
      backend,
      supportsCustomModel: true,
      models:
        backend === 'claude_cli'
          ? [
              { id: 'fable', label: 'Fable' },
              { id: 'opus', label: 'Opus' },
              { id: 'sonnet', label: 'Sonnet' },
              { id: 'haiku', label: 'Haiku' }
            ]
          : [
              { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
              { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }
            ]
    }))
    localProvider.agentGetPreferences.mockResolvedValue({
      accessMode: 'vault_only',
      toolApprovalMode: 'always_accept'
    })
    localProvider.agentGetLocalProviderSettings.mockResolvedValue({
      preset: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      apiKeyConfigured: false,
      allowNonLoopback: false,
      thinking: 'default'
    })
    localProvider.agentListLocalModels.mockResolvedValue({ models: [] })
  })

  it('submits on Enter', async () => {
    renderComposer('conversation-1')

    await setPromptText('hello')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'hello',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('sends a message through its handle without touching the draft', async () => {
    const handle = createRef<ComposerHandle>()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <SettingsModalProvider>
          <Composer ref={handle} conversationId="conversation-1" sourceWindowId="window-1" />
        </SettingsModalProvider>
      </QueryClientProvider>
    )
    const textbox = await setPromptText('half typed')

    await act(async () => {
      await handle.current?.send('Continue')
    })

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'Continue',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
    expect(textbox).toHaveTextContent('half typed')
  })

  it('submits from pointer down on the send button', async () => {
    renderComposer('conversation-1')

    await setPromptText('hello')
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => {
      expect(mockSendTurn).toHaveBeenCalledWith({
        conversationId: 'conversation-1',
        sourceWindowId: 'window-1',
        text: 'hello',
        attachments: [],
        backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
      })
    })
  })

  it('renders the agent composer surface', () => {
    const { container } = renderComposer('conversation-1')

    expect(container.firstElementChild).not.toHaveClass('border-t')
    expect(screen.getByRole('textbox')).toHaveClass('!min-h-9')
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Opus · Extra High')
    expect(screen.getByRole('button', { name: 'Mention a note, task, or event' })).toHaveClass(
      'size-7'
    )
    // The send button only appears once the prompt has text; the mic owns the
    // slot at rest.
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start voice dictation' })).toBeInTheDocument()
    expect(screen.queryByText('Agent')).not.toBeInTheDocument()
  })

  it('offers the connected-tools tray only while Google Calendar is unlinked', async () => {
    mockGetProviderStatus.mockResolvedValue({ provider: 'google', connected: false })
    renderComposer('conversation-1')

    const connectButton = await screen.findByRole('button', { name: 'Connect Google Calendar' })
    expect(screen.getByText('Connected tools')).toBeInTheDocument()

    // Same hand-off as the calendar toolbar: the icon opens the consent dialog
    // rather than firing OAuth straight from the tray.
    fireEvent.click(connectButton)

    const dialog = await screen.findByTestId('google-calendar-connect-prompt')
    expect(mockConnectProvider).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue with Google' }))

    await waitFor(() => expect(mockConnectProvider).toHaveBeenCalledWith({ provider: 'google' }))
  })

  it('hides the connected-tools tray once Google Calendar is linked', async () => {
    renderComposer('conversation-1')

    await waitFor(() => expect(mockGetProviderStatus).toHaveBeenCalled())
    expect(screen.queryByText('Connected tools')).not.toBeInTheDocument()
  })

  it('offers voice dictation from an idle mic button', () => {
    renderComposer('conversation-1')

    const mic = screen.getByRole('button', { name: 'Start voice dictation' })
    expect(mic).toBeEnabled()
    expect(mic).toHaveClass('size-7')
    expect(mic).toHaveClass('text-muted-foreground')
    expect(mic).not.toHaveClass('text-destructive')
  })

  it('swaps the mic for send once the prompt has text, and back when cleared', async () => {
    renderComposer('conversation-1')

    expect(screen.getByRole('button', { name: 'Start voice dictation' })).toBeInTheDocument()

    await setPromptText('hello')

    expect(screen.queryByRole('button', { name: 'Start voice dictation' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()

    await setPromptText('')

    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start voice dictation' })).toBeInTheDocument()
  })

  it('records, transcribes, and inserts the transcript into the prompt', async () => {
    let resolveTranscription: (value: { success: boolean; text: string }) => void = () => {}
    mockInvokeBinary.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTranscription = resolve
        })
    )
    renderComposer('conversation-1')

    await userEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }))

    const recordingMic = await screen.findByRole('button', { name: 'Stop voice dictation' })
    expect(recordingMic).toHaveClass('size-7')
    expect(recordingMic).toHaveClass('text-destructive')

    await userEvent.click(recordingMic)

    const transcribingMic = await screen.findByRole('button', {
      name: 'Transcribing voice input'
    })
    expect(transcribingMic).toHaveClass('size-7')
    expect(mockInvokeBinary).toHaveBeenCalledWith(
      'inbox_transcribe_audio',
      expect.any(Uint8Array),
      {
        duration: 1.5,
        format: 'wav'
      }
    )

    await act(async () => {
      resolveTranscription({ success: true, text: 'call the vet' })
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveTextContent('call the vet'))
    // The transcript filled the prompt, so the slot now shows send.
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
  })

  it('returns to idle and surfaces the error when the microphone is blocked', async () => {
    mockGetUserMedia.mockRejectedValue(new DOMException('blocked', 'NotAllowedError'))
    renderComposer('conversation-1')

    await userEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Microphone access denied'))
    expect(screen.getByRole('button', { name: 'Start voice dictation' })).toBeInTheDocument()
  })

  it('returns to idle and surfaces the error when transcription fails', async () => {
    mockInvokeBinary.mockResolvedValue({
      success: false,
      text: '',
      error: 'Whisper is unavailable'
    })
    renderComposer('conversation-1')

    await userEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Stop voice dictation' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Whisper is unavailable'))
    expect(await screen.findByRole('button', { name: 'Start voice dictation' })).toBeInTheDocument()
  })

  it('opens the composer settings menu from the model summary', async () => {
    renderComposer('conversation-1')

    const trigger = screen.getByTestId('agent-model-trigger')
    expect(trigger).not.toHaveClass('border')
    expect(trigger).toHaveClass('hover:bg-accent')
    expect(trigger).toHaveClass('rounded-md')
    expect(trigger).toHaveClass('data-[state=open]:bg-accent')

    await openSettingsMenu()

    expect(screen.getByRole('menuitem', { name: /web search/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /include current note/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /^access/i })).toHaveTextContent('Vault only')
    expect(screen.getByRole('menuitem', { name: /^effort/i })).toHaveTextContent('Extra High')
    expect(screen.getByTestId('agent-model-submenu-trigger')).toHaveTextContent('Opus')
    expect(screen.queryByText('Provider')).not.toBeInTheDocument()
  })

  it('passes selected access mode and web search intent with the prompt', async () => {
    renderComposer('conversation-1')

    await openSettingsMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /web search/i }))
    openSubmenu(screen.getByRole('menuitem', { name: /^access/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Computer access' }))
    closeMenus()

    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: /web search/i })).not.toBeInTheDocument()
    )

    await setPromptText('check the launch page')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'check the launch page',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' },
      permissions: { accessMode: 'computer_access', webSearchEnabled: true }
    })
  })

  it('shows Claude effort options in the effort submenu and updates the summary', async () => {
    renderComposer('conversation-1')

    await openSettingsMenu()
    openSubmenu(screen.getByRole('menuitem', { name: /^effort/i }))

    expect(
      await screen.findByRole('menuitem', { name: 'Extra High (default)' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Ultrathink' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Low' }))
    closeMenus()

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Opus · Low')
    )
  })

  it('passes the selected Claude effort with the prompt', async () => {
    renderComposer('conversation-1')

    await openSettingsMenu()
    openSubmenu(screen.getByRole('menuitem', { name: /^effort/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Low' }))
    closeMenus()

    await setPromptText('quick answer')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'quick answer',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'low', model: 'opus' }
    })
  })

  it('persists the effort pick across composer instances', async () => {
    const first = renderComposer('conversation-1')

    await openSettingsMenu()
    openSubmenu(screen.getByRole('menuitem', { name: /^effort/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Low' }))
    closeMenus()
    first.unmount()

    renderComposer('conversation-1')

    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Opus · Low')
  })

  it('passes the selected Claude model with the prompt', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()
    expect(screen.queryByRole('menuitem', { name: 'Default' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sonnet' }))

    await setPromptText('deep answer')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'deep answer',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'sonnet' }
    })
  })

  it('shows a setup row instead of models for an unavailable CLI provider', async () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        inFlight: {},
        conversations: {},
        backendStatuses: {
          ...readyBackendStatuses,
          codex_cli: {
            backend: 'codex_cli',
            available: false,
            reason: 'missing_binary',
            detail: 'Install Codex CLI.'
          }
        }
      },
      createConversation: mockCreateConversation,
      sendTurn: mockSendTurn,
      cancelTurn: mockCancelTurn
    })
    renderComposer('conversation-1')

    await openModelSubmenu()

    expect(await screen.findByRole('menuitem', { name: 'Sonnet' })).toBeInTheDocument()
    expect(screen.getByText('Codex')).toBeInTheDocument()
    // One row per undetected CLI: Codex here, plus Antigravity from the shared
    // fixture.
    expect(
      screen.getAllByRole('menuitem', { name: 'Not detected — set up in Settings…' })
    ).toHaveLength(2)
    expect(screen.queryByRole('menuitem', { name: 'GPT-6.3-Astra' })).not.toBeInTheDocument()
  })

  it('names the real cause when the agent runtime, not the CLI, is unavailable', async () => {
    const agentUnavailable = {
      available: false,
      reason: 'agent_unavailable',
      detail: 'Agent runtime unavailable: Current master key does not match this vault'
    }
    mockUseAgentOptional.mockReturnValue({
      state: {
        inFlight: {},
        conversations: {},
        backendStatuses: {
          ...readyBackendStatuses,
          claude_cli: { backend: 'claude_cli', ...agentUnavailable },
          codex_cli: { backend: 'codex_cli', ...agentUnavailable },
          // A runtime that cannot start takes every CLI backend with it, which
          // is what main reports when the vault key is unavailable.
          antigravity_cli: { backend: 'antigravity_cli', ...agentUnavailable }
        }
      },
      createConversation: mockCreateConversation,
      sendTurn: mockSendTurn,
      cancelTurn: mockCancelTurn
    })
    renderComposer('conversation-1')

    await openModelSubmenu()

    expect(
      await screen.findAllByRole('menuitem', {
        name: 'Agent unavailable — open Settings…'
      })
    ).toHaveLength(3)
    expect(
      screen.queryByRole('menuitem', { name: 'Not detected — set up in Settings…' })
    ).not.toBeInTheDocument()
  })

  it('passes Codex backend options when a Codex model is picked', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'GPT-6.3-Astra' }))

    await setPromptText('create a task')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'create a task',
      attachments: [],
      backendOptions: { backend: 'codex_cli', reasoningEffort: 'medium', model: 'gpt-6.3-astra' }
    })
  })

  it('shows supported Codex reasoning options once a Codex model is selected', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'GPT-6.3-Astra' }))
    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('GPT-6.3-Astra · Medium')
    )

    await openSettingsMenu()
    openSubmenu(screen.getByRole('menuitem', { name: /^effort/i }))

    expect(await screen.findByRole('menuitem', { name: 'Medium (default)' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Low' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'High' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Extra High' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Max' })).not.toBeInTheDocument()
  })

  it('passes the selected Codex reasoning with the prompt', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'GPT-6.3-Astra' }))
    await openSettingsMenu()
    openSubmenu(screen.getByRole('menuitem', { name: /^effort/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'High' }))
    closeMenus()

    await setPromptText('create a task')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'create a task',
      attachments: [],
      backendOptions: { backend: 'codex_cli', reasoningEffort: 'high', model: 'gpt-6.3-astra' }
    })
  })

  it('sends an Antigravity model with no effort field, and offers no effort control', async () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        inFlight: {},
        conversations: {},
        backendStatuses: {
          ...readyBackendStatuses,
          antigravity_cli: { backend: 'antigravity_cli', available: true }
        }
      },
      createConversation: mockCreateConversation,
      sendTurn: mockSendTurn,
      cancelTurn: mockCancelTurn
    })
    localProvider.agentListBackendModels.mockImplementation(async ({ backend }) => ({
      backend,
      supportsCustomModel: true,
      models:
        backend === 'antigravity_cli'
          ? [{ id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' }]
          : []
    }))
    renderComposer('conversation-1')

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Gemini 3.1 Pro (High)' }))

    // The model id names its own reasoning tier, so a separate effort row
    // would contradict the pick.
    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Gemini 3.1 Pro (High)')
    )
    expect(screen.getByTestId('agent-model-trigger')).not.toHaveTextContent('·')
    await openSettingsMenu()
    expect(screen.queryByRole('menuitem', { name: /^effort/i })).not.toBeInTheDocument()
    closeMenus()

    await setPromptText('summarise my week')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarise my week',
      attachments: [],
      backendOptions: { backend: 'antigravity_cli', model: 'gemini-3.1-pro-high' }
    })
  })

  it('omits --model when Codex has no explicit model pick so the CLI uses the account default (#7369)', async () => {
    localStorage.setItem(
      'memry:agent-model-preference',
      JSON.stringify({ provider: 'codex_cli', models: {} })
    )
    renderComposer('conversation-1')

    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Codex default · Medium')

    await setPromptText('create a task')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'create a task',
      attachments: [],
      backendOptions: { backend: 'codex_cli', reasoningEffort: 'medium' }
    })
  })

  it('lets the user switch back to Codex default and refresh the live model list', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Codex default' }))

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Codex default · Medium')
    )

    await openModelSubmenu()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }))
    await waitFor(() =>
      expect(localProvider.agentListBackendModels).toHaveBeenCalledWith({
        backend: 'codex_cli',
        refresh: true
      })
    )
    closeMenus()

    await setPromptText('use account default')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'use account default',
      attachments: [],
      backendOptions: { backend: 'codex_cli', reasoningEffort: 'medium' }
    })
  })

  it('guides the user to pick another model when a model-rejection error reaches the composer (#7369)', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        inFlight: {},
        conversations: {},
        backendStatuses: readyBackendStatuses,
        error: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account."
      },
      createConversation: mockCreateConversation,
      sendTurn: mockSendTurn,
      cancelTurn: mockCancelTurn
    })
    renderComposer('conversation-1')

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(
      "This model isn't available for your current account. Choose another model from the model menu and try again."
    )
    expect(alert).toHaveTextContent('gpt-5.5')
  })

  it('syncs an open empty composer when Default agent changes in Settings', async () => {
    renderComposer(null)
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Opus · Extra High')

    act(() => {
      persistAgentModelPreference({ provider: 'codex_cli', models: {} })
    })

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Codex default · Medium')
    )
  })

  it('lists configured local models and passes the pick with the prompt', async () => {
    localProvider.agentListLocalModels.mockResolvedValue({
      models: ['llama3', 'qwen2.5']
    })
    renderComposer('conversation-1')

    await openModelSubmenu()

    expect(await screen.findByRole('menuitem', { name: 'llama3' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'llama3' }))

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('llama3')
    )

    await setPromptText('summarize offline')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize offline',
      attachments: [],
      backendOptions: { backend: 'local_openai_compatible', toolsEnabled: true, model: 'llama3' }
    })
  })

  it('offers Default, High and Max depth for an OpenAI-compatible endpoint and sends the pick', async () => {
    localProvider.agentGetLocalProviderSettings.mockResolvedValue({
      preset: 'custom',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKeyConfigured: true,
      allowNonLoopback: true,
      thinking: 'default'
    })
    localProvider.agentListLocalModels.mockResolvedValue({ models: ['deepseek-chat'] })
    renderComposer('conversation-1')

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'deepseek-chat' }))
    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent(
        'deepseek-chat · Default depth'
      )
    )

    await openSettingsMenu()
    openSubmenu(screen.getByRole('menuitem', { name: /^effort/i }))
    expect(await screen.findByRole('menuitem', { name: 'Default' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'High' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Low' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Max' }))
    closeMenus()

    await setPromptText('plan my week')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'plan my week',
      attachments: [],
      backendOptions: {
        backend: 'local_openai_compatible',
        toolsEnabled: true,
        reasoningEffort: 'max',
        model: 'deepseek-chat'
      }
    })
  })

  it('sends the saved built-in depth before the settings menu was ever opened', async () => {
    localStorage.setItem(
      'memry:agent-model-preference',
      JSON.stringify({
        provider: 'local_openai_compatible',
        models: {},
        efforts: { local_openai_compatible: 'max' },
        localModel: 'deepseek-chat'
      })
    )
    renderComposer('conversation-1')

    await setPromptText('plan my week')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        backendOptions: {
          backend: 'local_openai_compatible',
          toolsEnabled: true,
          reasoningEffort: 'max',
          model: 'deepseek-chat'
        }
      })
    )
  })

  it('shows computer access and web search as unavailable on the built-in backend and sends vault-only', async () => {
    localProvider.agentGetPreferences.mockResolvedValue({
      accessMode: 'computer_access',
      toolApprovalMode: 'always_accept'
    })
    localProvider.agentListLocalModels.mockResolvedValue({ models: ['deepseek-chat'] })
    renderComposer('conversation-1')

    await openSettingsMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /web search/i }))
    expect(screen.getByRole('menuitem', { name: /^access/i })).toHaveTextContent('Computer access')
    closeMenus()

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'deepseek-chat' }))
    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('deepseek-chat')
    )

    await openSettingsMenu()
    const webSearch = screen.getByRole('menuitem', { name: /web search/i })
    expect(webSearch).toHaveAttribute('aria-disabled', 'true')
    expect(webSearch).toHaveTextContent('Vault tools only with this model')
    expect(screen.getByRole('switch', { name: /web search/i })).not.toBeChecked()
    openSubmenu(screen.getByRole('menuitem', { name: /^access/i }))
    const computerAccess = await screen.findByRole('menuitem', { name: /computer access/i })
    expect(computerAccess).toHaveAttribute('aria-disabled', 'true')
    expect(computerAccess).toHaveTextContent('Vault tools only with this model')
    expect(screen.getByRole('menuitem', { name: /^access/i })).toHaveTextContent('Vault only')
    closeMenus()

    await setPromptText('read the log in Downloads')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'read the log in Downloads',
      attachments: [],
      backendOptions: {
        backend: 'local_openai_compatible',
        toolsEnabled: true,
        model: 'deepseek-chat'
      }
    })
    expect(localProvider.agentSetPreferences).not.toHaveBeenCalled()
  })

  it('offers Settings from the local section when no local setup exists', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()

    expect(await screen.findByRole('menuitem', { name: 'Set up in Settings…' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'llama3' })).not.toBeInTheDocument()
  })

  it('filters models and offers the query as a custom model id', async () => {
    renderComposer('conversation-1')

    await openModelSubmenu()
    const search = screen.getByPlaceholderText('Search models…')

    fireEvent.change(search, { target: { value: 'sonn' } })
    expect(screen.getByRole('menuitem', { name: 'Sonnet' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Opus' })).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'opus-6' } })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Use "opus-6"' }))

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('opus-6 · Extra High')
    )

    await setPromptText('try the new model')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'try the new model',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus-6' }
    })
  })

  it('creates a conversation before sending the first empty-chat prompt', async () => {
    renderComposer(null)

    await setPromptText('draft a plan')
    await submitPrompt()

    expect(mockCreateConversation).toHaveBeenCalledWith({
      backend: 'claude_cli',
      backendModel: 'opus'
    })
    await waitFor(() => {
      expect(mockSendTurn).toHaveBeenCalledWith({
        conversationId: 'conversation-2',
        sourceWindowId: 'window-1',
        text: 'draft a plan',
        attachments: [],
        backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
      })
    })
  })

  it('creates a new conversation with selected backend model metadata', async () => {
    renderComposer(null)

    await openModelSubmenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sonnet' }))

    await setPromptText('draft a plan')
    await submitPrompt()

    expect(mockCreateConversation).toHaveBeenCalledWith({
      backend: 'claude_cli',
      backendModel: 'sonnet'
    })
  })

  it('keeps the first prompt on the send control while the conversation is being created', async () => {
    mockCreateConversation.mockReturnValue(new Promise(() => {}))
    renderComposer(null)

    await setPromptText('draft a plan')
    await userEvent.keyboard('{Enter}')

    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('allows Shift+Enter to create a newline without submitting', async () => {
    renderComposer('conversation-1')

    await setPromptText('hello')
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}')

    expect(mockSendTurn).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveTextContent('hello')
  })

  it('focuses the prompt editor when the blank input surface is clicked', async () => {
    renderComposer('conversation-1')

    const textbox = screen.getByRole('textbox')
    const promptSurface = textbox.parentElement?.parentElement
    expect(promptSurface).toBeInstanceOf(HTMLElement)

    fireEvent.pointerDown(promptSurface!)

    await waitFor(() => expect(textbox).toHaveFocus())
    await userEvent.keyboard('hello')

    expect(textbox).toHaveTextContent('hello')
  })

  it('submits inline picked refs as readable text and structured attachments', async () => {
    mockSearchQuery.mockResolvedValue({
      groups: [
        {
          type: 'note',
          totalInGroup: 1,
          results: [
            {
              id: 'note-1',
              type: 'note',
              title: 'Planning note',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Planning note', tags: [] }
            }
          ]
        }
      ],
      totalCount: 1,
      queryTimeMs: 1
    })
    renderComposer('conversation-1')

    await setPromptText('summarize @plan')
    fireEvent.click(await screen.findByRole('option', { name: /planning note/i }))
    // `findBy`, not `getBy`: the mention is a tiptap React node view, and
    // from @tiptap/react 3.31 its portal renders on a later tick than the
    // transaction that inserted the node.
    expect(await screen.findByTestId('agent-mention-note-note-1')).toHaveTextContent(
      '@Planning note'
    )
    expect(screen.queryByRole('button', { name: /remove.*planning note/i })).not.toBeInTheDocument()
    await submitPrompt()

    expect(mockSearchQuery).toHaveBeenCalledWith({ text: 'plan', limit: 20 })
    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize @Planning note',
      attachments: [{ kind: 'note', ref_id: 'note-1', label: 'Planning note' }],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('selects the first mention result and supports arrow-key navigation', async () => {
    mockSearchQuery.mockResolvedValue({
      groups: [
        {
          type: 'note',
          totalInGroup: 3,
          results: [
            {
              id: 'note-1',
              type: 'note',
              title: 'Alpha note',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Alpha note', tags: [] }
            },
            {
              id: 'note-2',
              type: 'note',
              title: 'Beta note',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Beta note', tags: [] }
            },
            {
              id: 'note-3',
              type: 'note',
              title: 'Gamma note',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Gamma note', tags: [] }
            }
          ]
        }
      ],
      totalCount: 3,
      queryTimeMs: 1
    })
    renderComposer('conversation-1')

    await setPromptText('summarize @')

    const alphaOption = await screen.findByRole('option', { name: /alpha note/i })
    const betaOption = screen.getByRole('option', { name: /beta note/i })
    const gammaOption = screen.getByRole('option', { name: /gamma note/i })
    expect(alphaOption).toHaveAttribute('aria-selected', 'true')

    await userEvent.keyboard('{ArrowDown}')
    expect(betaOption).toHaveAttribute('aria-selected', 'true')

    await userEvent.keyboard('{ArrowUp}')
    expect(alphaOption).toHaveAttribute('aria-selected', 'true')

    await userEvent.keyboard('{ArrowUp}')
    expect(gammaOption).toHaveAttribute('aria-selected', 'true')

    await userEvent.keyboard('{Enter}')

    expect(mockSendTurn).not.toHaveBeenCalled()
    expect(await screen.findByTestId('agent-mention-note-note-3')).toHaveTextContent('@Gamma note')
    expect(mockSearchQuery).toHaveBeenCalledWith({ text: '', limit: 20 })
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize @Gamma note',
      attachments: [{ kind: 'note', ref_id: 'note-3', label: 'Gamma note' }],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('renders soft inline mention tags for note, task, journal, inbox, and calendar refs', async () => {
    mockSearchQuery.mockResolvedValue({
      groups: [
        {
          type: 'note',
          totalInGroup: 1,
          results: [
            {
              id: 'note-1',
              type: 'note',
              title: 'Star Wars Note',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'prefix',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Planning note', tags: [], emoji: '🔥' }
            }
          ]
        },
        {
          type: 'task',
          totalInGroup: 1,
          results: [
            {
              id: 'task-1',
              type: 'task',
              title: 'Star Wars Task',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'prefix',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: {
                type: 'task',
                projectId: 'project-1',
                projectName: 'Work',
                projectColor: '#111111',
                statusId: 'todo',
                statusName: 'Todo',
                dueDate: null,
                priority: 0,
                completedAt: null
              }
            }
          ]
        },
        {
          type: 'journal',
          totalInGroup: 1,
          results: [
            {
              id: '2026-05-10',
              type: 'journal',
              title: 'Star Wars Journal',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'prefix',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'journal', date: '2026-05-10', path: '/journal', tags: [] }
            }
          ]
        },
        {
          type: 'inbox',
          totalInGroup: 1,
          results: [
            {
              id: 'inbox-1',
              type: 'inbox',
              title: 'Star Wars Link',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'prefix',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: {
                type: 'inbox',
                itemType: 'link',
                sourceUrl: 'https://example.com',
                sourceTitle: 'Example',
                filedAt: null
              }
            }
          ]
        }
      ],
      totalCount: 4,
      queryTimeMs: 1
    })
    mockCalendarListEvents.mockResolvedValue({
      events: [
        {
          id: 'event-1',
          title: 'Star Wars Sync',
          description: 'Roadmap',
          location: 'Office',
          startAt: '2026-05-11T09:00:00.000Z',
          endAt: '2026-05-11T09:30:00.000Z',
          timezone: 'UTC',
          isAllDay: false,
          recurrenceRule: null,
          recurrenceExceptions: null,
          attendees: null,
          reminders: null,
          visibility: null,
          colorId: null,
          conferenceData: null,
          parentEventId: null,
          originalStartTime: null,
          targetCalendarId: null,
          archivedAt: null,
          syncedAt: null,
          createdAt: '2026-05-10T00:00:00.000Z',
          modifiedAt: '2026-05-10T00:00:00.000Z'
        },
        {
          id: 'event-2',
          title: 'Unrelated sync',
          description: null,
          location: null,
          startAt: '2026-05-11T10:00:00.000Z',
          endAt: null,
          timezone: 'UTC',
          isAllDay: false,
          recurrenceRule: null,
          recurrenceExceptions: null,
          attendees: null,
          reminders: null,
          visibility: null,
          colorId: null,
          conferenceData: null,
          parentEventId: null,
          originalStartTime: null,
          targetCalendarId: null,
          archivedAt: null,
          syncedAt: null,
          createdAt: '2026-05-10T00:00:00.000Z',
          modifiedAt: '2026-05-10T00:00:00.000Z'
        }
      ]
    })
    renderComposer('conversation-1')

    const textbox = await setPromptText('summarize @star wars')

    const noteOption = await screen.findByRole('option', { name: /star wars note/i })
    expect(noteOption).toHaveTextContent('🔥')
    expect(
      screen.getByRole('option', { name: /star wars task/i }).querySelector('svg')
    ).toBeTruthy()
    expect(
      screen.getByRole('option', { name: /star wars journal/i }).querySelector('svg')
    ).toBeTruthy()
    expect(
      screen.getByRole('option', { name: /star wars link/i }).querySelector('svg')
    ).toBeTruthy()
    expect(
      screen.getByRole('option', { name: /star wars sync/i }).querySelector('svg')
    ).toBeTruthy()
    expect(screen.queryByRole('option', { name: /unrelated sync/i })).not.toBeInTheDocument()

    fireEvent.click(noteOption)
    for (const label of [
      'Star Wars Task',
      'Star Wars Journal',
      'Star Wars Link',
      'Star Wars Sync'
    ]) {
      await userEvent.type(textbox, '@star wars')
      fireEvent.click(await screen.findByRole('option', { name: new RegExp(label, 'i') }))
    }

    expect(await screen.findByTestId('agent-mention-note-note-1')).toHaveClass('bg-sky-500/10')
    expect(screen.getByTestId('agent-mention-task-task-1')).toHaveClass('bg-emerald-500/10')
    expect(screen.getByTestId('agent-mention-journal-2026-05-10')).toHaveClass('bg-rose-500/10')
    expect(screen.getByTestId('agent-mention-inbox-inbox-1')).toHaveClass('bg-amber-500/10')
    expect(screen.getByTestId('agent-mention-calendar_event-event-1')).toHaveClass(
      'bg-violet-500/10'
    )
    expect(screen.queryByRole('button', { name: /remove.*star wars/i })).not.toBeInTheDocument()
    expect(mockSearchQuery).toHaveBeenCalledWith({ text: 'star wars', limit: 20 })
    await submitPrompt()

    expect(mockCalendarListEvents).toHaveBeenCalledWith({ includeArchived: false })
    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize @Star Wars Note @Star Wars Task @Star Wars Journal @Star Wars Link @Star Wars Sync',
      attachments: [
        { kind: 'note', ref_id: 'note-1', label: 'Star Wars Note' },
        { kind: 'task', ref_id: 'task-1', label: 'Star Wars Task' },
        { kind: 'journal', ref_id: '2026-05-10', label: 'Star Wars Journal' },
        { kind: 'inbox', ref_id: 'inbox-1', label: 'Star Wars Link' },
        { kind: 'calendar_event', ref_id: 'event-1', label: 'Star Wars Sync' }
      ],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('removes inline mention tags as atomic nodes', async () => {
    mockSearchQuery.mockResolvedValue({
      groups: [
        {
          type: 'note',
          totalInGroup: 1,
          results: [
            {
              id: 'note-1',
              type: 'note',
              title: 'Star Wars Movies',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Star Wars Movies', tags: [] }
            }
          ]
        }
      ],
      totalCount: 1,
      queryTimeMs: 1
    })
    renderComposer('conversation-1')

    await setPromptText('summarize @star wars')
    fireEvent.click(await screen.findByRole('option', { name: /star wars movies/i }))
    expect(await screen.findByTestId('agent-mention-note-note-1')).toBeInTheDocument()

    await userEvent.keyboard('{Backspace}{Backspace}')

    expect(screen.queryByTestId('agent-mention-note-note-1')).not.toBeInTheDocument()
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('removes inline mention tags with Delete as one unit', async () => {
    mockSearchQuery.mockResolvedValue({
      groups: [
        {
          type: 'note',
          totalInGroup: 1,
          results: [
            {
              id: 'note-1',
              type: 'note',
              title: 'Star Wars Movies',
              snippet: '',
              score: 1,
              normalizedScore: 1,
              matchType: 'title',
              modifiedAt: '2026-05-10T00:00:00.000Z',
              metadata: { type: 'note', path: '/Star Wars Movies', tags: [] }
            }
          ]
        }
      ],
      totalCount: 1,
      queryTimeMs: 1
    })
    renderComposer('conversation-1')

    await setPromptText('@star wars')
    fireEvent.click(await screen.findByRole('option', { name: /star wars movies/i }))
    const mention = await screen.findByTestId('agent-mention-note-note-1')
    expect(mention).toBeInTheDocument()

    fireEvent.mouseDown(mention)
    await userEvent.keyboard('{Delete}')

    expect(screen.queryByTestId('agent-mention-note-note-1')).not.toBeInTheDocument()
  })

  it('auto-attaches the current note', async () => {
    mockUseActiveTab.mockReturnValue({
      id: 'tab-1',
      type: 'note',
      title: 'Current brief',
      entityId: 'note-2'
    })
    renderComposer('conversation-1')

    await setPromptText('summarize')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize',
      attachments: [{ kind: 'current_note', ref_id: '__current__', label: 'Current brief' }],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('drops the current note attachment when the toggle is off', async () => {
    mockUseActiveTab.mockReturnValue({
      id: 'tab-1',
      type: 'note',
      title: 'Current brief',
      entityId: 'note-2'
    })
    renderComposer('conversation-1')

    await openSettingsMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /include current note/i }))
    closeMenus()

    await setPromptText('summarize')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })
  })

  it('replaces send with stop while a turn is in flight', () => {
    mockUseAgentOptional.mockReturnValue({
      state: {
        inFlight: { 'conversation-1': true },
        conversations: {},
        backendStatuses: readyBackendStatuses
      },
      sendTurn: mockSendTurn,
      cancelTurn: mockCancelTurn
    })

    renderComposer('conversation-1')

    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))

    expect(mockCancelTurn).toHaveBeenCalledWith('conversation-1')
    expect(mockSendTurn).not.toHaveBeenCalled()
  })

  it('sends an attached text file as a labelled block after the prompt', async () => {
    renderComposer('conversation-1')

    await userEvent.upload(
      screen.getByTestId('agent-file-input'),
      new File(['ERROR disk full\n'], 'app.log', { type: 'text/plain' })
    )
    expect(await screen.findByText('app.log')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove app.log' })).toBeInTheDocument()

    await setPromptText('what failed?')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'what failed?\n\n```memry-file name="app.log" bytes=16\nERROR disk full\n\n```',
        attachments: []
      })
    )
    expect(screen.queryByText('app.log')).not.toBeInTheDocument()
  })

  it('sends only the files left after removing a chip', async () => {
    renderComposer('conversation-1')

    await userEvent.upload(screen.getByTestId('agent-file-input'), [
      new File(['one'], 'a.txt', { type: 'text/plain' }),
      new File(['two'], 'b.txt', { type: 'text/plain' })
    ])
    await userEvent.click(await screen.findByRole('button', { name: 'Remove a.txt' }))
    await setPromptText('compare')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'compare\n\n```memry-file name="b.txt" bytes=3\ntwo\n```' })
    )
  })

  it('accepts a text file dropped onto the composer', async () => {
    renderComposer('conversation-1')

    fireEvent.drop(screen.getByTestId('agent-composer-box'), {
      dataTransfer: {
        files: [new File(['a,b\n'], 'data.csv', { type: 'text/csv' })],
        types: ['Files']
      }
    })

    expect(await screen.findByText('data.csv')).toBeInTheDocument()
  })

  it('refuses a binary or too-large file with a visible reason', async () => {
    renderComposer('conversation-1')
    const input = screen.getByTestId('agent-file-input')

    await userEvent.upload(input, new File([new Uint8Array([0x89, 0x50, 0x00])], 'app.log'))
    expect(await screen.findByRole('alert')).toHaveTextContent('app.log is not a UTF-8 text file')

    await userEvent.upload(input, new File(['a'.repeat(100 * 1024 + 1)], 'big.txt'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'big.txt would take this message over the 100 KB limit'
    )
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument()
  })
})
