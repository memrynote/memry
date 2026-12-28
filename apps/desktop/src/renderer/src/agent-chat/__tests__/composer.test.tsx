import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getI18n } from 'react-i18next'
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
  useAgentActionsOptional: () => mockUseAgentOptional(),
  useAgentMetaOptional: () => mockUseAgentOptional()?.state ?? null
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

// The composer schedules an editor focus on mount; let it land before a panel
// opens, or it fires mid-interaction and Radix closes the panel.
async function settleMountFocus(): Promise<void> {
  await waitFor(() => expect(document.body).not.toHaveFocus())
}

async function openAddMenu(): Promise<void> {
  await settleMountFocus()
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Add to message' }))
  await screen.findByRole('menuitemcheckbox', { name: /web search/i })
}

async function openModelPicker(): Promise<void> {
  await settleMountFocus()
  fireEvent.click(screen.getByTestId('agent-model-trigger'))
  await screen.findByTestId('agent-model-picker')
  // Opening also loads the live catalogues; settle them before touching rows.
  await act(async () => {})
}

function pickProvider(name: string): void {
  // Radix tabs select on mouse down.
  fireEvent.mouseDown(screen.getByRole('tab', { name }))
}

function pickModel(name: string): void {
  fireEvent.click(screen.getByRole('radio', { name }))
}

function setEffort(...keys: string[]): void {
  const slider = screen.getByRole('slider', { name: 'Effort' })
  for (const key of keys) fireEvent.keyDown(slider, { key })
}

function closePanel(): void {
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
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('OpusExtra High')
    expect(screen.getByRole('button', { name: 'Add to message' })).toBeEnabled()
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

  it('shows only the content of the next message at rest', () => {
    renderComposer('conversation-1')

    expect(screen.queryByTestId('agent-composer-chips')).not.toBeInTheDocument()
    expect(screen.queryByText('Computer access')).not.toBeInTheDocument()
    expect(screen.queryByText('Web search')).not.toBeInTheDocument()
  })

  it('shows granted access as chips, sends it, and takes it back from the chip', async () => {
    renderComposer('conversation-1')

    await openAddMenu()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /web search/i }))
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    await openAddMenu()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /computer access/i }))
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    await setPromptText('check the launch page')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenLastCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'check the launch page',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' },
      permissions: { accessMode: 'computer_access', webSearchEnabled: true }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Remove Web search' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Computer access' }))
    await setPromptText('stay in the vault')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'stay in the vault', permissions: undefined })
    )
  })

  it('opens the mention picker from the add menu', async () => {
    renderComposer('conversation-1')

    await openAddMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mention a note, task, or event' }))

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveTextContent('@'))
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus())
  })

  it('names the Claude effort on the slider and in the summary, and sends it', async () => {
    const first = renderComposer('conversation-1')

    await openModelPicker()
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute(
      'aria-valuetext',
      'Extra High'
    )
    setEffort('Home')
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuetext', 'Low')
    closePanel()

    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('OpusLow')
    await setPromptText('quick answer')
    await submitPrompt()
    expect(mockSendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        backendOptions: { backend: 'claude_cli', claudeEffort: 'low', model: 'opus' }
      })
    )

    first.unmount()
    renderComposer('conversation-1')
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('OpusLow')
  })

  it('passes the selected Claude model with the prompt', async () => {
    renderComposer('conversation-1')

    await openModelPicker()
    expect(screen.getByRole('radio', { name: 'Opus' })).toBeChecked()
    pickModel('Sonnet')
    expect(screen.getByRole('radio', { name: 'Sonnet' })).toBeChecked()
    closePanel()

    await setPromptText('deep answer')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'sonnet' }
      })
    )
  })

  it('anchors the model picker to the composer box, so it opens above the draft', async () => {
    renderComposer('conversation-1')
    vi.spyOn(screen.getByTestId('agent-composer-box'), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(700, 500, 304, 136)
    )

    await openModelPicker()

    const positioned = screen.getByTestId('agent-model-picker').parentElement
    await waitFor(() =>
      expect(positioned?.style.getPropertyValue('--radix-popper-anchor-width')).toBe('304px')
    )
  })

  it('leaves an unavailable CLI out of the tabs and offers to connect it', async () => {
    renderComposer('conversation-1')

    await openModelPicker()

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Claude', 'Codex'])
    expect(screen.getByRole('button', { name: 'Connect another provider' })).toBeInTheDocument()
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
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Choose model')

    await openModelPicker()

    expect(screen.getByText('Agent unavailable — open Settings…')).toBeInTheDocument()
    expect(screen.queryByText('Not detected — set up in Settings…')).not.toBeInTheDocument()
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
  })

  it('shows only the newest Codex releases and sends the picked one with its effort', async () => {
    localProvider.agentListBackendModels.mockImplementation(async ({ backend }) => ({
      backend,
      supportsCustomModel: true,
      models:
        backend === 'codex_cli'
          ? [
              { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
              { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
              { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }
            ]
          : []
    }))
    renderComposer('conversation-1')

    await openModelPicker()
    pickProvider('Codex')
    expect(screen.getAllByRole('radio').map((row) => row.textContent)).toEqual([
      'GPT-6.3-Astra',
      'GPT-6.2-Sol',
      'Codex default'
    ])
    pickModel('GPT-6.3-Astra')
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('GPT-6.3-AstraMedium')
    setEffort('ArrowRight')
    closePanel()

    await setPromptText('create a task')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        backendOptions: { backend: 'codex_cli', reasoningEffort: 'high', model: 'gpt-6.3-astra' }
      })
    )
  })

  it('goes back to the model last used with a provider when its tab is picked', async () => {
    renderComposer('conversation-1')

    await openModelPicker()
    pickModel('Sonnet')
    pickProvider('Codex')
    pickModel('GPT-6.2-Sol')
    pickProvider('Claude')

    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('SonnetExtra High')
  })

  describe('with Antigravity', () => {
    beforeEach(() => {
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
    })

    const listAntigravity = (...models: Array<{ id: string; label: string }>): void => {
      localProvider.agentListBackendModels.mockImplementation(async ({ backend }) => ({
        backend,
        supportsCustomModel: true,
        models: backend === 'antigravity_cli' ? models : []
      }))
    }

    it('moves the effort of a model from its name to the slider, and sends the matching id', async () => {
      listAntigravity(
        { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
        { id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
        { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)' }
      )
      renderComposer('conversation-1')

      await openModelPicker()
      pickProvider('Antigravity')
      expect(screen.queryByRole('slider')).not.toBeInTheDocument()
      pickModel('Gemini Neon')
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Gemini NeonMedium')
      setEffort('ArrowRight')
      closePanel()

      await setPromptText('summarise my week')
      await submitPrompt()

      expect(mockSendTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          backendOptions: { backend: 'antigravity_cli', model: 'gemini-4-neon-high' }
        })
      )
    })

    it('offers no effort for a model with a single one', async () => {
      listAntigravity({ id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' })
      renderComposer('conversation-1')

      await openModelPicker()
      pickProvider('Antigravity')
      pickModel('Gemini 3.1 Pro (High)')

      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Gemini 3.1 Pro (High)')
      expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    })
  })

  it('omits --model when Codex has no explicit model pick so the CLI uses the account default (#7369)', async () => {
    localStorage.setItem(
      'memry:agent-model-preference',
      JSON.stringify({ provider: 'codex_cli', models: {} })
    )
    renderComposer('conversation-1')

    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Codex defaultMedium')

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

    await openModelPicker()
    pickProvider('Codex')
    pickModel('GPT-6.3-Astra')
    pickModel('Codex default')

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Codex defaultMedium')
    )

    fireEvent.click(screen.getByRole('button', { name: 'Search models…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }))
    await waitFor(() =>
      expect(localProvider.agentListBackendModels).toHaveBeenCalledWith({
        backend: 'codex_cli',
        refresh: true
      })
    )
    closePanel()
    closePanel()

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
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('OpusExtra High')

    act(() => {
      persistAgentModelPreference({ provider: 'codex_cli', models: {} })
    })

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Codex defaultMedium')
    )
  })

  it('lists configured local models and passes the pick with the prompt', async () => {
    localProvider.agentListLocalModels.mockResolvedValue({
      models: ['llama3', 'qwen2.5']
    })
    renderComposer('conversation-1')

    await openModelPicker()
    await screen.findByRole('tab', { name: 'Local' })
    pickProvider('Local')
    pickModel('llama3')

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

    await openModelPicker()
    await screen.findByRole('tab', { name: 'Local' })
    pickProvider('Local')
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent(
      'deepseek-chatDefault depth'
    )
    setEffort('ArrowRight')
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuetext', 'High')
    setEffort('End')
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuetext', 'Max')
    closePanel()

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

    await openAddMenu()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /web search/i }))
    expect(screen.getByRole('button', { name: 'Remove Computer access' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    await openModelPicker()
    await screen.findByRole('tab', { name: 'Local' })
    pickProvider('Local')
    closePanel()
    expect(screen.queryByTestId('agent-composer-chips')).not.toBeInTheDocument()

    await openAddMenu()
    for (const name of [/web search/i, /computer access/i]) {
      const item = screen.getByRole('menuitemcheckbox', { name })
      expect(item).toHaveAttribute('aria-disabled', 'true')
      expect(item).not.toBeChecked()
      expect(item).toHaveTextContent('Vault tools only with this model')
    }
    closePanel()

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

  it('filters models and offers the query as a custom model id', async () => {
    renderComposer('conversation-1')

    await openModelPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Search models…' }))
    const search = screen.getByPlaceholderText('Search models…')

    // Every provider is searched, not only the open tab.
    fireEvent.change(search, { target: { value: 'so' } })
    expect(screen.getAllByRole('radio').map((row) => row.textContent)).toEqual([
      'SonnetClaude',
      'GPT-6.2-SolCodex'
    ])

    fireEvent.change(search, { target: { value: 'opus-6' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    closePanel()

    await waitFor(() =>
      expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('opus-6Extra High')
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

  it('keeps focus in the model picker when Escape leaves its search', async () => {
    renderComposer('conversation-1')

    await openModelPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Search models…' }))
    expect(screen.getByPlaceholderText('Search models…')).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByPlaceholderText('Search models…')).not.toBeInTheDocument()
    expect(screen.getByTestId('agent-model-picker')).toHaveFocus()
  })

  it('switches to a connected provider when the saved one is no longer detected', async () => {
    persistAgentModelPreference({ provider: 'antigravity_cli', models: {} })
    renderComposer('conversation-1')

    await openModelPicker()
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('Choose model')
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    pickProvider('Claude')

    expect(screen.getByRole('tab', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('agent-model-trigger')).toHaveTextContent('OpusExtra High')
  })

  it('fills the effort slider from the right in a right-to-left language', async () => {
    await act(async () => {
      await getI18n().changeLanguage('ar')
    })
    try {
      renderComposer('conversation-1')
      fireEvent.click(screen.getByTestId('agent-model-trigger'))
      const slider = await screen.findByRole('slider')

      // Claude's extra high is the fourth of five stops.
      expect(slider).toHaveAttribute('aria-valuenow', '3')
      fireEvent.keyDown(slider, { key: 'ArrowRight' })
      expect(slider).toHaveAttribute('aria-valuenow', '2')
    } finally {
      await act(async () => {
        await getI18n().changeLanguage('en')
      })
    }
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

    await openModelPicker()
    pickModel('Sonnet')
    closePanel()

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

  it('drops the current note attachment when its chip is removed', async () => {
    mockUseActiveTab.mockReturnValue({
      id: 'tab-1',
      type: 'note',
      title: 'Current brief',
      entityId: 'note-2'
    })
    renderComposer('conversation-1')

    fireEvent.click(screen.getByRole('button', { name: 'Remove Current brief' }))

    await setPromptText('summarize')
    await submitPrompt()

    expect(mockSendTurn).toHaveBeenCalledWith({
      conversationId: 'conversation-1',
      sourceWindowId: 'window-1',
      text: 'summarize',
      attachments: [],
      backendOptions: { backend: 'claude_cli', claudeEffort: 'xhigh', model: 'opus' }
    })

    await openAddMenu()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Current note' }))
    expect(screen.getByRole('button', { name: 'Remove Current brief' })).toBeInTheDocument()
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
