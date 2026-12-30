import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { settingsService } from '@/services/settings-service'
import { AISettings } from './ai-section'

type EmbeddingProgressEvent = {
  phase: string
  progress?: number
  current?: number
  total?: number
  status?: string
}

const bindings = vi.hoisted(() => ({
  foldGetAgentStatus: vi.fn(),
  foldGetLastRun: vi.fn(),
  foldRetry: vi.fn(),
  aiGetModelStatus: vi.fn(),
  aiLoadModel: vi.fn(),
  aiReindexEmbeddings: vi.fn(),
  embeddingCallbacks: [] as Array<(event: EmbeddingProgressEvent) => void>,
  voiceCallbacks: [] as Array<(event: EmbeddingProgressEvent) => void>
}))

vi.mock('../../../../generated/bindings', async () => {
  const shared = await import('@tests/utils/binding-mocks')
  return {
    ...shared,
    commands: {
      ...shared.commands,
      foldGetAgentStatus: bindings.foldGetAgentStatus,
      foldGetLastRun: () => bindings.foldGetLastRun(),
      foldRetry: (noteId: string | null) => bindings.foldRetry(noteId),
      aiGetModelStatus: () => bindings.aiGetModelStatus(),
      aiLoadModel: () => bindings.aiLoadModel(),
      aiReindexEmbeddings: () => bindings.aiReindexEmbeddings()
    },
    events: {
      ...shared.events,
      noteFoldUpdatedEvent: { listen: vi.fn(async () => () => {}) },
      aiEmbeddingProgressEvent: {
        listen: (handler: (event: { payload: EmbeddingProgressEvent }) => void) => {
          bindings.embeddingCallbacks.push((payload) => handler({ payload }))
          return Promise.resolve(() => {})
        }
      },
      voiceModelProgressEvent: {
        listen: (handler: (event: { payload: EmbeddingProgressEvent }) => void) => {
          bindings.voiceCallbacks.push((payload) => handler({ payload }))
          return Promise.resolve(() => {})
        }
      }
    }
  }
})

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn()
  }
}))

vi.mock('./ai-inline-section', () => ({
  AIInlineSettings: () => <div>Inline AI panel</div>
}))

vi.mock('./agent-providers-section', () => ({
  AgentProvidersSection: ({ inlineSlot }: { inlineSlot?: React.ReactNode }) => (
    <div data-testid="agent-providers-panel">{inlineSlot}</div>
  )
}))

vi.mock('./command-line-section', () => ({
  CommandLineSettings: () => <div data-testid="command-line-panel" />
}))
vi.mock('./agent-mcp-section', () => ({
  AgentMcpSection: () => <div data-testid="agent-mcp-panel" />
}))

const aiDefaults = {
  enabled: true,
  imageEmbeddings: true,
  summarizeLongNotes: false,
  summarizeAgent: 'auto'
} as const

describe('AISettings', () => {
  const embeddingCallbacks = bindings.embeddingCallbacks
  const voiceCallbacks = bindings.voiceCallbacks

  beforeEach(() => {
    vi.clearAllMocks()
    embeddingCallbacks.length = 0
    voiceCallbacks.length = 0

    if (!HTMLElement.prototype.hasPointerCapture) {
      HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
    }
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn()
    }

    bindings.foldGetLastRun = vi
      .fn()
      .mockResolvedValue({ status: 'idle', noteId: null, pauseReason: null, pauseDetail: null })
    bindings.foldRetry = vi.fn().mockResolvedValue(null)
    vi.spyOn(settingsService, 'getAISettings').mockResolvedValue(aiDefaults)
    vi.spyOn(settingsService, 'setAISettings').mockResolvedValue({ success: true })
    bindings.aiGetModelStatus = vi
      .fn()
      .mockResolvedValueOnce({
        name: 'MiniLM',
        dimension: 384,
        loaded: false,
        loading: false,
        error: null,
        embeddingCount: 12
      })
      .mockResolvedValue({
        name: 'MiniLM',
        dimension: 384,
        loaded: true,
        loading: false,
        error: null,
        embeddingCount: 24
      })
    bindings.aiLoadModel = vi.fn().mockResolvedValue({ success: true, message: 'ready' })
    bindings.aiReindexEmbeddings = vi.fn().mockResolvedValue({
      success: true,
      computed: 3,
      skipped: 1
    })
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'local',
      memoNameMode: 'transcript'
    })
    vi.spyOn(settingsService, 'setVoiceTranscriptionSettings').mockResolvedValue({ success: true })
    vi.spyOn(settingsService, 'getVoiceModelStatus').mockResolvedValue({
      name: 'TinyASR',
      packs: [
        { languages: ['en', 'ru', 'uk'], downloaded: false, downloadBytes: 39215800 },
        { languages: ['tr', 'az'], downloaded: false, downloadBytes: 37128353 }
      ],
      downloaded: false,
      loaded: false,
      loading: false,
      error: null,
      redownload: false
    })
    vi.spyOn(settingsService, 'downloadVoiceModel').mockResolvedValue({ success: true })
    vi.spyOn(settingsService, 'getVoiceTranscriptionOpenAIKeyStatus').mockResolvedValue({
      hasApiKey: false
    })
    vi.spyOn(settingsService, 'setVoiceTranscriptionOpenAIKey').mockResolvedValue({ success: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('turns image search off without touching the AI switch', async () => {
    render(<AISettings />)
    await waitFor(() => expect(screen.getByText('Search images by content')).toBeInTheDocument())

    await userEvent.click(screen.getAllByRole('switch')[2])

    expect(settingsService.setAISettings).toHaveBeenCalledWith({ imageEmbeddings: false })
    expect(toast.success).toHaveBeenCalledWith('Image search disabled')
  })

  it('shows the stored AI switches when another part of the page fails to load', async () => {
    vi.mocked(settingsService.getAISettings).mockResolvedValue({
      ...aiDefaults,
      summarizeLongNotes: true
    })
    bindings.aiGetModelStatus = vi.fn().mockRejectedValue(new Error('not ported'))
    render(<AISettings />)

    expect(await screen.findByRole('switch', { name: 'Summarize long notes' })).toBeChecked()
  })

  it('shows Summarize long notes only while AI is on and saves it on its own', async () => {
    vi.mocked(settingsService.getAISettings).mockResolvedValue({ ...aiDefaults, enabled: false })
    const { unmount } = render(<AISettings />)
    await waitFor(() => expect(screen.getByText('Enable AI Features')).toBeInTheDocument())
    expect(screen.queryByText('Summarize long notes')).not.toBeInTheDocument()
    unmount()

    vi.mocked(settingsService.getAISettings).mockResolvedValue(aiDefaults)
    render(<AISettings />)
    const toggle = await screen.findByRole('switch', { name: 'Summarize long notes' })
    expect(toggle).not.toBeChecked()

    await userEvent.click(toggle)

    expect(settingsService.setAISettings).toHaveBeenCalledWith({ summarizeLongNotes: true })
    expect(toggle).toBeChecked()
  })

  it('keeps Summarize long notes free of a duplicate agent chooser and opens Providers when none is detected', async () => {
    vi.mocked(settingsService.getAISettings).mockResolvedValue({
      ...aiDefaults,
      summarizeLongNotes: true
    })
    bindings.foldGetAgentStatus.mockResolvedValue({ choice: 'auto', available: [], resolved: null })
    render(<AISettings initialTab="on-device" />)

    expect(await screen.findByText(/No agent found/)).toBeInTheDocument()
    expect(
      screen.queryByRole('combobox', { name: 'Agent that writes summaries' })
    ).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-providers-panel')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Open Providers' }))
    expect(await screen.findByTestId('agent-providers-panel')).toBeInTheDocument()
    expect(screen.getByText('Inline AI panel')).toBeInTheDocument()
  })

  it('shows paused status and Resume action when unattended folding tripped its breaker', async () => {
    vi.mocked(settingsService.getAISettings).mockResolvedValue({
      ...aiDefaults,
      summarizeLongNotes: true
    })
    bindings.foldGetAgentStatus.mockResolvedValue({
      choice: 'auto',
      available: [{ id: 'claude_cli', label: 'Claude' }],
      resolved: 'Claude'
    })
    bindings.foldGetLastRun.mockResolvedValue({
      status: 'paused',
      noteId: 'note-1',
      pauseReason: 'rate_limit',
      pauseDetail: "You've hit your limit · resets 5am"
    })
    render(<AISettings initialTab="on-device" />)

    expect(await screen.findByText(/Paused \(agent limit reached\)/)).toBeInTheDocument()
    expect(screen.getByTestId('summarize-pause-detail')).toHaveTextContent(
      "You've hit your limit · resets 5am"
    )
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(bindings.foldRetry).toHaveBeenCalledWith(null)
  })

  it('hides pause detail for non-rate-limit pause reasons', async () => {
    vi.mocked(settingsService.getAISettings).mockResolvedValue({
      ...aiDefaults,
      summarizeLongNotes: true
    })
    bindings.foldGetAgentStatus.mockResolvedValue({
      choice: 'auto',
      available: [{ id: 'claude_cli', label: 'Claude' }],
      resolved: 'Claude'
    })
    bindings.foldGetLastRun.mockResolvedValue({
      status: 'paused',
      noteId: 'note-1',
      pauseReason: 'failures',
      pauseDetail: 'should not show'
    })
    render(<AISettings initialTab="on-device" />)

    expect(await screen.findByText(/Paused after repeated errors/)).toBeInTheDocument()
    expect(screen.queryByTestId('summarize-pause-detail')).not.toBeInTheDocument()
  })

  it('loads settings, toggles AI, loads the embedding model, and rebuilds embeddings', async () => {
    vi.mocked(settingsService.getAISettings).mockResolvedValue({ ...aiDefaults, enabled: false })
    render(<AISettings />)

    expect(screen.getByText('Loading settings...')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('Enable AI Features')).toBeInTheDocument())
    expect(screen.queryByTestId('embedding-model-row')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('switch'))
    expect(settingsService.setAISettings).toHaveBeenCalledWith({ enabled: true })
    expect(toast.success).toHaveBeenCalledWith('AI features enabled')

    await userEvent.click(await screen.findByRole('tab', { name: 'On-device' }))
    await waitFor(() => expect(screen.getByTestId('embedding-model-row')).toBeInTheDocument())

    await userEvent.click(screen.getByRole('button', { name: 'Download & Load Model' }))
    expect(bindings.aiLoadModel).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('Loaded')).toBeInTheDocument())

    await userEvent.click(screen.getByRole('button', { name: 'Rebuild Index' }))
    expect(bindings.aiReindexEmbeddings).toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Embeddings reindexed: 3 computed, 1 skipped')
  })

  it('splits AI settings into Providers, On-device and Connect tabs', async () => {
    render(<AISettings />)

    await waitFor(() => expect(screen.getByRole('tab', { name: 'Providers' })).toBeInTheDocument())
    expect(screen.getByRole('tab', { name: 'Providers' })).toHaveAttribute('data-state', 'active')
    expect(screen.getByTestId('agent-providers-panel')).toBeInTheDocument()
    expect(screen.getByText('Inline AI panel')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'On-device' }))
    expect(screen.getByTestId('embedding-model-row')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-providers-panel')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Connect' }))
    expect(screen.getByTestId('agent-mcp-panel')).toBeInTheDocument()
    expect(screen.getByTestId('command-line-panel')).toBeInTheDocument()
  })

  it('opens the requested tab for legacy agent settings sections', async () => {
    render(<AISettings initialTab="connect" />)

    await waitFor(() => expect(screen.getByTestId('agent-mcp-panel')).toBeInTheDocument())
    expect(screen.queryByTestId('agent-providers-panel')).not.toBeInTheDocument()
  })

  it('highlights the voice local model row when focused from voice capture', async () => {
    render(<AISettings focusTarget="voice-local-model" focusRequestId={1} />)

    await waitFor(() =>
      expect(screen.getByTestId('voice-local-model-row')).toHaveClass('settings-focus-heartbeat')
    )
  })

  it('handles voice OpenAI key saving, model download, and progress events', async () => {
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'openai',
      memoNameMode: 'transcript'
    })
    vi.spyOn(settingsService, 'getVoiceTranscriptionOpenAIKeyStatus').mockResolvedValue({
      hasApiKey: true
    })
    vi.spyOn(settingsService, 'getVoiceModelStatus')
      .mockResolvedValueOnce({
        name: 'TinyASR',
        packs: [
          { languages: ['en', 'ru', 'uk'], downloaded: false, downloadBytes: 39215800 },
          { languages: ['tr', 'az'], downloaded: false, downloadBytes: 37128353 }
        ],
        downloaded: false,
        loaded: false,
        loading: false,
        error: null,
        redownload: false
      })
      .mockResolvedValue({
        name: 'TinyASR',
        packs: [
          { languages: ['en', 'ru', 'uk'], downloaded: true, downloadBytes: 39215800 },
          { languages: ['tr', 'az'], downloaded: false, downloadBytes: 37128353 }
        ],
        downloaded: true,
        loaded: true,
        loading: false,
        error: null,
        redownload: false
      })

    render(<AISettings initialTab="on-device" />)

    await waitFor(() =>
      expect(screen.getByPlaceholderText('Replace saved OpenAI key')).toBeInTheDocument()
    )

    await userEvent.type(screen.getByPlaceholderText('Replace saved OpenAI key'), 'sk-test')
    await userEvent.click(screen.getByRole('button', { name: 'Save Key' }))
    expect(settingsService.setVoiceTranscriptionOpenAIKey).toHaveBeenCalledWith('sk-test')
    expect(toast.success).toHaveBeenCalledWith('OpenAI key saved')

    await act(async () => {
      voiceCallbacks[0]({ phase: 'downloading', progress: 42, status: 'Fetching model' })
    })
    expect(screen.getByText('Fetching model')).toBeInTheDocument()
    expect(screen.getByText('42%')).toBeInTheDocument()

    await act(async () => {
      voiceCallbacks[0]({ phase: 'ready' })
    })
    await waitFor(() => expect(settingsService.getVoiceModelStatus).toHaveBeenCalledTimes(2))
  })

  it('allows another download after an in-flight install fails while settings is open', async () => {
    const status = await settingsService.getVoiceModelStatus()
    vi.mocked(settingsService.getVoiceModelStatus).mockResolvedValueOnce({
      ...status,
      loading: true
    })
    render(<AISettings initialTab="on-device" />)
    const row = within(await screen.findByTestId('voice-local-model-row'))
    expect(row.getByRole('combobox')).toBeDisabled()
    await act(async () => {
      voiceCallbacks[0]({ phase: 'error', status: 'Download interrupted' })
    })
    expect(row.getByRole('button', { name: 'Download TinyASR' })).toBeEnabled()
  })

  it('shows the re-download notice until the voice model is downloaded', async () => {
    const notice =
      'Download a language to use TinyASR. Your previous model will stay on this device.'
    vi.spyOn(settingsService, 'getVoiceModelStatus')
      .mockResolvedValueOnce({
        name: 'TinyASR',
        packs: [
          { languages: ['en', 'ru', 'uk'], downloaded: false, downloadBytes: 39215800 },
          { languages: ['tr', 'az'], downloaded: false, downloadBytes: 37128353 }
        ],
        downloaded: false,
        loaded: false,
        loading: false,
        error: null,
        redownload: true
      })
      .mockResolvedValue({
        name: 'TinyASR',
        packs: [
          { languages: ['en', 'ru', 'uk'], downloaded: true, downloadBytes: 39215800 },
          { languages: ['tr', 'az'], downloaded: false, downloadBytes: 37128353 }
        ],
        downloaded: true,
        loaded: false,
        loading: false,
        error: null,
        redownload: false
      })

    render(<AISettings initialTab="on-device" />)
    const row = await screen.findByTestId('voice-local-model-row')
    await waitFor(() => expect(within(row).getByText(notice)).toBeInTheDocument())

    await userEvent.click(within(row).getByRole('button', { name: 'Download TinyASR' }))

    expect(settingsService.downloadVoiceModel).toHaveBeenCalledWith('en')
    await waitFor(() => expect(within(row).queryByText(notice)).not.toBeInTheDocument())
    expect(within(row).getByText('Downloaded')).toBeInTheDocument()
  })

  it('saves the voice memo naming mode', async () => {
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'local',
      memoNameMode: 'timestamp'
    })

    render(<AISettings initialTab="on-device" />)

    await waitFor(() => expect(screen.getByText('Timestamp')).toBeInTheDocument())

    await userEvent.click(screen.getByRole('combobox', { name: 'Name memos by' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Transcript title' }))

    expect(settingsService.setVoiceTranscriptionSettings).toHaveBeenCalledWith({
      memoNameMode: 'transcript'
    })
  })

  it('downloads only the selected language from the highlighted row and returns after success', async () => {
    const onVoiceReady = vi.fn()
    const status = await settingsService.getVoiceModelStatus()
    vi.mocked(settingsService.downloadVoiceModel).mockImplementation(async () => {
      vi.mocked(settingsService.getVoiceModelStatus).mockResolvedValue({
        ...status,
        downloaded: true,
        packs: status.packs.map((pack) => ({ ...pack, downloaded: pack.languages.includes('tr') }))
      })
      return { success: true }
    })
    render(
      <AISettings focusTarget="voice-local-model" focusRequestId={1} onVoiceReady={onVoiceReady} />
    )
    const row = within(await screen.findByTestId('voice-local-model-row'))
    const selector = row.getByRole('combobox')
    expect(selector).toHaveTextContent('English')
    expect(settingsService.downloadVoiceModel).not.toHaveBeenCalled()
    await userEvent.click(selector)
    await userEvent.click(await screen.findByRole('option', { name: 'Turkish' }))
    expect(settingsService.downloadVoiceModel).not.toHaveBeenCalled()
    await userEvent.click(row.getByRole('button', { name: 'Download TinyASR' }))
    expect(settingsService.downloadVoiceModel).toHaveBeenCalledWith('tr')
    await waitFor(() => expect(onVoiceReady).toHaveBeenCalledOnce())
    expect(settingsService.setVoiceTranscriptionSettings).not.toHaveBeenCalled()
  })

  it('saves the spoken language for OpenAI transcription', async () => {
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'openai',
      memoNameMode: 'transcript'
    })

    render(<AISettings initialTab="on-device" />)

    const languageSelect = await screen.findByRole('combobox', { name: 'Spoken language' })
    expect(languageSelect).toHaveTextContent('Default')

    await userEvent.click(languageSelect)
    await userEvent.click(await screen.findByRole('option', { name: 'German' }))

    expect(settingsService.setVoiceTranscriptionSettings).toHaveBeenCalledWith({ language: 'de' })
    await waitFor(() => expect(languageSelect).toHaveTextContent('German'))
  })

  it('turns voice memo sound search off and on, defaulting to on', async () => {
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'local',
      memoNameMode: 'transcript'
    })

    render(<AISettings initialTab="on-device" />)

    const toggle = await screen.findByRole('switch', { name: 'Search voice memos by sound' })
    expect(toggle).toBeChecked()

    await userEvent.click(toggle)
    expect(settingsService.setVoiceTranscriptionSettings).toHaveBeenCalledWith({
      audioSearch: false
    })
    await waitFor(() => expect(toggle).not.toBeChecked())

    await userEvent.click(toggle)
    expect(settingsService.setVoiceTranscriptionSettings).toHaveBeenLastCalledWith({
      audioSearch: true
    })
  })

  it('keeps the spoken language and shows an error when saving fails', async () => {
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'openai',
      memoNameMode: 'transcript'
    })
    vi.spyOn(settingsService, 'setVoiceTranscriptionSettings')
      .mockResolvedValueOnce({ success: false, error: 'language rejected' })
      .mockRejectedValueOnce(new Error('language exploded'))

    render(<AISettings initialTab="on-device" />)

    const languageSelect = await screen.findByRole('combobox', { name: 'Spoken language' })
    await userEvent.click(languageSelect)
    await userEvent.click(await screen.findByRole('option', { name: 'German' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('language rejected'))

    await userEvent.click(languageSelect)
    await userEvent.click(await screen.findByRole('option', { name: 'French' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('language exploded'))
    expect(languageSelect).toHaveTextContent('Default')
  })

  it('switches the voice provider with the segmented control', async () => {
    render(<AISettings initialTab="on-device" />)

    const localSegment = await screen.findByRole('button', { pressed: true })
    const openaiSegment = screen.getByRole('button', { pressed: false })

    await userEvent.click(localSegment)
    expect(settingsService.setVoiceTranscriptionSettings).not.toHaveBeenCalled()

    await userEvent.click(openaiSegment)
    expect(settingsService.setVoiceTranscriptionSettings).toHaveBeenCalledWith({
      provider: 'openai'
    })
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Enter OpenAI API key')).toBeInTheDocument()
    )
    expect(openaiSegment).toHaveAttribute('aria-pressed', 'true')
  })

  it('surfaces progress and errors from embedding callbacks', async () => {
    render(<AISettings initialTab="on-device" />)

    await waitFor(() => expect(screen.getByTestId('embedding-model-row')).toBeInTheDocument())

    await act(async () => {
      embeddingCallbacks[0]({ phase: 'downloading', progress: 30 })
    })

    expect(screen.getByText('Downloading model...')).toBeInTheDocument()
    expect(screen.getByText('30%')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Downloading model...' })).toHaveAttribute(
      'aria-valuenow',
      '30'
    )

    await act(async () => {
      embeddingCallbacks[0]({ phase: 'error', status: 'model failed' })
    })

    expect(screen.getByText('model failed')).toBeInTheDocument()
  })

  it('shows a downloaded but unloaded embedding model as Downloaded with a Load action (#3437)', async () => {
    bindings.aiGetModelStatus = vi.fn().mockResolvedValue({
      name: 'EmbeddingGemma 2',
      dimension: 256,
      loaded: false,
      downloaded: true,
      loading: false,
      error: null,
      embeddingCount: 204
    })

    render(<AISettings initialTab="on-device" />)

    const row = await screen.findByTestId('embedding-model-row')
    expect(await within(row).findByText('Downloaded')).toBeInTheDocument()
    expect(within(row).queryByText('Not downloaded')).not.toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Download & Load Model' })).toBeNull()
    await userEvent.click(within(row).getByRole('button', { name: 'Load Model' }))
    expect(bindings.aiLoadModel).toHaveBeenCalled()
  })

  it('surfaces failed setting, model, voice, key, and reindex mutations', async () => {
    bindings.aiGetModelStatus = vi.fn().mockResolvedValue({
      name: 'MiniLM',
      dimension: 384,
      loaded: false,
      loading: false,
      error: 'previous embedding error',
      embeddingCount: 0
    })
    vi.spyOn(settingsService, 'setAISettings').mockResolvedValue({
      success: false,
      error: 'toggle failed'
    })
    bindings.aiLoadModel = vi.fn().mockResolvedValue({ success: false, error: 'load failed' })
    bindings.aiReindexEmbeddings = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'reindex failed' })
      .mockRejectedValueOnce(new Error('reindex exploded'))
    vi.spyOn(settingsService, 'downloadVoiceModel').mockResolvedValue({
      success: false,
      error: 'voice download failed'
    })
    vi.spyOn(settingsService, 'getVoiceTranscriptionSettings').mockResolvedValue({
      provider: 'openai',
      memoNameMode: 'transcript'
    })
    vi.spyOn(settingsService, 'getVoiceTranscriptionOpenAIKeyStatus').mockResolvedValue({
      hasApiKey: true
    })
    vi.spyOn(settingsService, 'setVoiceTranscriptionOpenAIKey')
      .mockResolvedValueOnce({ success: false, error: 'key failed' })
      .mockRejectedValueOnce(new Error('key exploded'))

    render(<AISettings initialTab="on-device" />)
    await waitFor(() => expect(screen.getByText('previous embedding error')).toBeInTheDocument())

    await userEvent.click(screen.getAllByRole('switch')[0])
    expect(toast.error).toHaveBeenCalledWith('toggle failed')

    await userEvent.click(screen.getByRole('button', { name: 'Download & Load Model' }))
    expect(toast.error).toHaveBeenCalledWith('load failed')

    await userEvent.click(screen.getByRole('button', { name: 'Download TinyASR' }))
    expect(toast.error).toHaveBeenCalledWith('voice download failed')

    const keyInput = screen.getByPlaceholderText('Replace saved OpenAI key')
    await userEvent.type(keyInput, 'sk-fail')
    await userEvent.click(screen.getByRole('button', { name: 'Save Key' }))
    expect(toast.error).toHaveBeenCalledWith('key failed')

    await userEvent.clear(keyInput)
    await userEvent.type(keyInput, 'sk-throw')
    await userEvent.click(screen.getByRole('button', { name: 'Save Key' }))
    expect(toast.error).toHaveBeenCalledWith('key exploded')

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Rebuild Index' })).not.toBeInTheDocument()
    )
  })

  it('handles reindex progress completion and voice/embedding progress error fallbacks', async () => {
    bindings.aiGetModelStatus = vi.fn().mockResolvedValue({
      name: 'MiniLM',
      dimension: 384,
      loaded: true,
      loading: false,
      error: null,
      embeddingCount: 1
    })
    vi.spyOn(settingsService, 'getVoiceModelStatus').mockResolvedValue({
      name: 'TinyASR',
      packs: [
        { languages: ['en', 'ru', 'uk'], downloaded: true, downloadBytes: 39215800 },
        { languages: ['tr', 'az'], downloaded: false, downloadBytes: 37128353 }
      ],
      downloaded: true,
      loaded: false,
      loading: false,
      error: null,
      redownload: false
    })
    let resolveReindex!: (value: { success: boolean; computed: number; skipped: number }) => void
    bindings.aiReindexEmbeddings = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveReindex = resolve
        })
    )

    render(<AISettings initialTab="on-device" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rebuild Index' })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: 'Rebuild Index' }))
    await act(async () => {
      embeddingCallbacks[0]({ phase: 'embedding', current: 2, total: 5 })
    })
    expect(screen.getByText('2 / 5')).toBeInTheDocument()

    vi.useFakeTimers()
    await act(async () => {
      embeddingCallbacks[0]({ phase: 'complete', current: 5, total: 5 })
      vi.advanceTimersByTime(1000)
    })
    await waitFor(() => expect(bindings.aiGetModelStatus).toHaveBeenCalledTimes(2))

    await act(async () => {
      embeddingCallbacks[0]({ phase: 'ready' })
    })
    await waitFor(() => expect(bindings.aiGetModelStatus).toHaveBeenCalledTimes(3))

    await act(async () => {
      voiceCallbacks[0]({ phase: 'error' })
    })
    expect(screen.getByText('Unknown error')).toBeInTheDocument()

    await act(async () => {
      resolveReindex({ success: true, computed: 5, skipped: 0 })
    })

    vi.useRealTimers()
  })
})
