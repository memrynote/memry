import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { AISettingsProvider } from '@/contexts/ai-settings-context'
import { commands, events } from '../../../generated/bindings'
import { QuickCapture } from './quick-capture'

const mocks = vi.hoisted(() => ({
  captureText: vi.fn(),
  captureLink: vi.fn(),
  captureImage: vi.fn(),
  captureVoice: vi.fn(),
  ensureVoiceReady: vi.fn(),
  prepareAudio: vi.fn(),
  previewLink: vi.fn(),
  windowClose: vi.fn(),
  resize: vi.fn(),
  clipboardReadText: vi.fn(),
  readBinary: vi.fn(),
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  openSettings: vi.fn()
}))

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

// jsdom's Blob has no `arrayBuffer`; FileReader reads it.
function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(new Uint8Array(reader.result as ArrayBuffer)))
    reader.addEventListener('error', () => reject(new Error('the blob was not read')))
    reader.readAsArrayBuffer(blob)
  })
}

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({
    getFixedT: () => (key: string) => key
  })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => mocks.log
}))

vi.mock('@/lib/ipc-binary', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readBinary: mocks.readBinary
}))

vi.mock('@/hooks/use-inbox', () => ({
  useCaptureText: () => ({ mutateAsync: mocks.captureText }),
  useCaptureLink: () => ({ mutateAsync: mocks.captureLink }),
  useCaptureImage: () => ({ mutateAsync: mocks.captureImage }),
  useCaptureVoice: () => ({ mutateAsync: mocks.captureVoice })
}))

vi.mock('@/lib/voice-recording-readiness', () => ({
  ensureVoiceRecordingReady: mocks.ensureVoiceReady,
  getVoiceRecordingSettingsTarget: (readiness: { reason?: string }) =>
    readiness.reason === 'missing-model' ? 'ai:voice-local-model' : 'ai'
}))

vi.mock('@/lib/voice-memo-audio', () => ({
  prepareVoiceMemoAudio: mocks.prepareAudio
}))

vi.mock('./quick-capture-input', () => ({
  QuickCaptureInput: ({
    value,
    onChange,
    onSubmit,
    onStartRecording,
    onPaste,
    detectedType,
    isCapturing,
    hasAttachment,
    textareaRef
  }: {
    value: string
    onChange: (value: string) => void
    onSubmit: () => void
    onStartRecording: () => void
    onPaste: (event: React.ClipboardEvent) => void
    detectedType: string
    isCapturing: boolean
    hasAttachment: boolean
    textareaRef: React.RefObject<HTMLTextAreaElement | null>
  }) => (
    <div>
      <textarea
        ref={textareaRef}
        aria-label="quick input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onPaste={onPaste}
      />
      <span data-testid="detected-type">{detectedType}</span>
      <span data-testid="capture-flags">
        {isCapturing ? 'capturing' : 'idle'}:{hasAttachment ? 'attachment' : 'empty'}
      </span>
      <button type="button" onClick={onSubmit}>
        submit
      </button>
      <button type="button" onClick={onStartRecording}>
        record
      </button>
    </div>
  )
}))

vi.mock('./voice-recorder', async () => {
  const React = await import('react')
  return {
    VoiceRecorder: React.forwardRef(
      (
        {
          onRecordingComplete,
          onCancel
        }: {
          onRecordingComplete: (blob: Blob, duration: number) => void
          onCancel: () => void
        },
        ref
      ) => {
        React.useImperativeHandle(ref, () => ({ start: vi.fn() }))
        return (
          <div data-testid="voice-recorder">
            <button
              type="button"
              onClick={() => onRecordingComplete(new Blob(['voice'], { type: 'audio/webm' }), 7)}
            >
              complete recording
            </button>
            <button type="button" onClick={onCancel}>
              cancel recording
            </button>
          </div>
        )
      }
    )
  }
})

vi.mock('./quick-capture-footer', () => ({
  QuickCaptureFooter: () => <div data-testid="footer">footer</div>
}))

vi.mock('./quick-capture-states', () => ({
  CaptureSuccess: ({ onAutoClose }: { onAutoClose: () => void }) => (
    <button type="button" onClick={onAutoClose}>
      captured
    </button>
  ),
  CaptureError: ({ message, onDismiss }: { message: string; onDismiss: () => void }) => (
    <div role="alert">
      {message}
      <button type="button" onClick={onDismiss}>
        dismiss
      </button>
    </div>
  ),
  CaptureDuplicate: ({
    title,
    onForce,
    onClose
  }: {
    title: string
    onForce: () => void
    onClose: () => void
  }) => (
    <div>
      duplicate {title}
      <button type="button" onClick={onForce}>
        force
      </button>
      <button type="button" onClick={onClose}>
        close duplicate
      </button>
    </div>
  )
}))

vi.mock('./quick-capture-link-preview', () => ({
  LinkPreviewCard: ({
    title,
    domain,
    loading
  }: {
    title: string
    domain: string
    loading: boolean
  }) => <div data-testid="link-preview">{loading ? 'loading' : `${title}:${domain}`}</div>
}))

vi.mock('./quick-capture-image-preview', () => ({
  formatFileSize: (size: number) => `${size} B`,
  FilePreviewCard: ({
    variant,
    title,
    subtitle,
    onClear
  }: {
    variant: string
    title: string
    subtitle: string
    onClear: () => void
  }) => (
    <div data-testid={`file-${variant}`}>
      {title}:{subtitle}
      <button type="button" onClick={onClear}>
        clear file
      </button>
    </div>
  )
}))

describe('QuickCapture', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.captureText.mockResolvedValue({ success: true })
    mocks.captureLink.mockResolvedValue({ success: true })
    mocks.captureImage.mockResolvedValue({ success: true })
    mocks.captureVoice.mockResolvedValue({ success: true })
    mocks.ensureVoiceReady.mockResolvedValue(true)
    mocks.prepareAudio.mockResolvedValue({
      data: new ArrayBuffer(4),
      duration: 8,
      format: 'webm'
    })
    mocks.previewLink.mockResolvedValue({ title: 'Preview', domain: 'example.com' })
    mocks.clipboardReadText.mockResolvedValue('')
    mocks.readBinary.mockResolvedValue(new Uint8Array())
    mocks.windowClose.mockResolvedValue(null)
    mocks.resize.mockResolvedValue(null)
    mocks.openSettings.mockResolvedValue(null)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:test'),
      revokeObjectURL: vi.fn()
    })
    vi.spyOn(commands, 'inboxPreviewLink').mockImplementation(mocks.previewLink)
    vi.spyOn(commands, 'windowClose').mockImplementation(mocks.windowClose)
    vi.spyOn(commands, 'shellClipboardReadText').mockImplementation(mocks.clipboardReadText)
    vi.spyOn(commands, 'quickCaptureResize').mockImplementation(mocks.resize)
    vi.spyOn(commands, 'quickCaptureOpenSettings').mockImplementation(mocks.openSettings)
  })

  it('asks the shell to fit the window to the measured card', async () => {
    let measure: ResizeObserverCallback = () => undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          measure = callback
        }
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )
    render(<QuickCapture />)

    act(() => {
      measure([{ contentRect: { height: 97.2 } } as ResizeObserverEntry], {} as ResizeObserver)
    })

    expect(mocks.resize).toHaveBeenCalledWith(100)
  })

  it('reads the clipboard image through the shell and attaches it as a PNG', async () => {
    mocks.readBinary.mockResolvedValue(PNG_BYTES)
    mocks.clipboardReadText.mockResolvedValue('ignored text')

    render(<QuickCapture />)
    await act(async () => {
      vi.runOnlyPendingTimers()
      await Promise.resolve()
    })

    expect(mocks.readBinary).toHaveBeenCalledWith('clipboard_read_image')
    expect(screen.getByTestId('detected-type')).toHaveTextContent('image')
    const attached = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Blob
    expect(attached.type).toBe('image/png')
    vi.useRealTimers()
    expect(await bytesOf(attached)).toEqual(PNG_BYTES)
    expect(mocks.clipboardReadText).not.toHaveBeenCalled()
  })

  it('logs a refused clipboard image read at warn and still prefills the text', async () => {
    const refused = new Error('clipboard_read_image failed')
    mocks.readBinary.mockRejectedValue(refused)
    mocks.clipboardReadText.mockResolvedValue('fallback text')

    render(<QuickCapture />)
    await act(async () => {
      vi.runOnlyPendingTimers()
      await Promise.resolve()
    })

    expect(mocks.log.warn).toHaveBeenCalledWith('Failed to read the clipboard image', refused)
    expect(screen.getByLabelText('quick input')).toHaveValue('fallback text')
    expect(screen.getByTestId('detected-type')).toHaveTextContent('note')
  })

  it('prefills clipboard text and captures notes', async () => {
    mocks.clipboardReadText.mockResolvedValue('Ship coverage\nwith focused tests')

    render(<QuickCapture />)
    await act(async () => {
      vi.runOnlyPendingTimers()
      await Promise.resolve()
    })

    expect(screen.getByLabelText('quick input')).toHaveValue('Ship coverage\nwith focused tests')

    fireEvent.click(screen.getByText('submit'))
    await waitFor(() =>
      expect(mocks.captureText).toHaveBeenCalledWith({
        content: 'Ship coverage\nwith focused tests',
        title: 'Ship coverage...',
        force: false,
        source: 'quick-capture'
      })
    )

    fireEvent.click(await screen.findByText('captured'))
    expect(mocks.windowClose).toHaveBeenCalledTimes(1)
  })

  it('closes the window from the duplicate close button', async () => {
    mocks.captureText.mockResolvedValue({
      duplicate: true,
      existingItem: { id: 'dup', title: 'Existing note', createdAt: '2026-01-01' }
    })

    render(<QuickCapture />)
    fireEvent.change(screen.getByLabelText('quick input'), { target: { value: 'a thought' } })
    fireEvent.click(screen.getByText('submit'))
    fireEvent.click(await screen.findByText('close duplicate'))

    expect(mocks.windowClose).toHaveBeenCalledTimes(1)
  })

  it('captures links, shows preview, and handles duplicate force capture', async () => {
    mocks.captureLink
      .mockResolvedValueOnce({
        duplicate: true,
        existingItem: { id: 'dup', title: 'Existing link', createdAt: '2026-01-01' }
      })
      .mockResolvedValueOnce({ success: true })

    render(<QuickCapture />)
    fireEvent.change(screen.getByLabelText('quick input'), { target: { value: 'example.com' } })

    expect(screen.getByTestId('detected-type')).toHaveTextContent('link')
    await act(async () => {
      vi.advanceTimersByTime(500)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('link-preview')).toHaveTextContent('Preview'))

    fireEvent.click(screen.getByText('submit'))
    await screen.findByText(/duplicate Existing link/)
    fireEvent.click(screen.getByText('force'))

    await waitFor(() =>
      expect(mocks.captureLink).toHaveBeenLastCalledWith({
        url: 'https://example.com',
        force: true,
        source: 'quick-capture'
      })
    )
  })

  it('captures pasted images and dropped PDFs, and reports unsupported drops', async () => {
    const { unmount } = render(<QuickCapture />)
    const image = Object.assign(new File(['image'], 'shot.png', { type: 'image/png' }), {
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(5))
    })

    fireEvent.paste(screen.getByLabelText('quick input'), {
      clipboardData: {
        items: [{ type: 'image/png', getAsFile: () => image }]
      }
    })

    expect(screen.getByTestId('detected-type')).toHaveTextContent('image')
    expect(screen.getByTestId('file-image')).toHaveTextContent('clipboard-')

    fireEvent.click(screen.getByText('submit'))
    await waitFor(() =>
      expect(mocks.captureImage).toHaveBeenCalledWith(
        expect.objectContaining({ filename: expect.stringContaining('clipboard-') })
      )
    )

    unmount()
    const fresh = render(<QuickCapture />)

    const pdf = new File(['pdf'], 'brief.pdf', { type: 'application/pdf' })
    fireEvent.drop(fresh.container.firstElementChild as Element, {
      dataTransfer: { files: [pdf] }
    })
    expect(screen.getByTestId('detected-type')).toHaveTextContent('pdf')
    expect(screen.getByTestId('file-pdf')).toHaveTextContent('brief.pdf')

    const unsupported = new File(['x'], 'bad.txt', { type: 'text/plain' })
    fireEvent.drop(fresh.container.firstElementChild as Element, {
      dataTransfer: { files: [unsupported] }
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported file type: text/plain')
    fireEvent.click(screen.getByText('dismiss'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // Local 00:30 is the previous UTC day east of UTC; local 23:30 is the next UTC day west of
  // it. The renderer project cannot move TZ in-process (see run-in-tz.ts), so both edges run
  // and whichever one crosses the UTC date in the host zone catches a UTC-dated name.
  it.each([
    ['00:30', 0, 30],
    ['23:30', 23, 30]
  ])('names a pasted image with the local date at local %s', (_label, hour, minute) => {
    vi.setSystemTime(new Date(2026, 5, 15, hour, minute))
    render(<QuickCapture />)
    const image = new File(['image'], 'shot.png', { type: 'image/png' })

    fireEvent.paste(screen.getByLabelText('quick input'), {
      clipboardData: {
        items: [{ type: 'image/png', getAsFile: () => image }]
      }
    })

    expect(screen.getByLabelText('quick input')).toHaveValue('clipboard-2026-06-15.png')

    // With the text cleared, the card falls back to the attachment's default name.
    fireEvent.change(screen.getByLabelText('quick input'), { target: { value: '' } })
    expect(screen.getByTestId('file-image')).toHaveTextContent('clipboard-2026-06-15.png')
  })

  it.each([
    ['00:30', 0, 30],
    ['23:30', 23, 30]
  ])(
    'names a clipboard image loaded on mount with the local date at local %s',
    async (_label, hour, minute) => {
      vi.setSystemTime(new Date(2026, 5, 15, hour, minute))
      mocks.readBinary.mockResolvedValue(PNG_BYTES)

      render(<QuickCapture />)
      await act(async () => {
        vi.runOnlyPendingTimers()
        await Promise.resolve()
      })

      expect(screen.getByLabelText('quick input')).toHaveValue('clipboard-2026-06-15.png')
    }
  )

  it('loads clipboard images on mount, clears attachments, and reports image capture failures', async () => {
    mocks.readBinary.mockResolvedValue(PNG_BYTES)
    // jsdom's Blob has no `arrayBuffer`, which the capture reads.
    Object.defineProperty(Blob.prototype, 'arrayBuffer', {
      configurable: true,
      value: () => Promise.resolve(new ArrayBuffer(6))
    })
    onTestFinished(() => {
      delete (Blob.prototype as { arrayBuffer?: unknown }).arrayBuffer
    })
    mocks.captureImage.mockResolvedValue({ success: false, error: new Error('upload failed') })

    render(<QuickCapture />)
    await act(async () => {
      vi.runOnlyPendingTimers()
      await Promise.resolve()
    })

    expect(screen.getByTestId('detected-type')).toHaveTextContent('image')
    expect(screen.getByTestId('file-image')).toHaveTextContent('clipboard-')

    fireEvent.click(screen.getByText('submit'))
    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('upload failed')

    fireEvent.click(screen.getByText('dismiss'))
    fireEvent.click(screen.getByText('clear file'))
    expect(screen.getByTestId('detected-type')).toHaveTextContent('note')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test')
  })

  it('handles text, link, recording, and preview failures without leaving stale errors', async () => {
    mocks.previewLink.mockRejectedValue(new Error('preview failed'))
    mocks.captureText.mockResolvedValueOnce({ success: false, error: 'note failed' })
    mocks.captureLink.mockResolvedValueOnce({ success: false, error: 'link failed' })
    mocks.captureVoice.mockResolvedValueOnce({ success: false, error: 'voice failed' })

    render(<QuickCapture />)

    fireEvent.change(screen.getByLabelText('quick input'), { target: { value: 'plain note' } })
    fireEvent.click(screen.getByText('submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('note failed')

    fireEvent.change(screen.getByLabelText('quick input'), { target: { value: 'example.org' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(500)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.queryByTestId('link-preview')).not.toBeInTheDocument())

    fireEvent.click(screen.getByText('submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('link failed')

    await act(async () => {
      fireEvent.click(screen.getByText('record'))
      await Promise.resolve()
    })
    await screen.findByTestId('voice-recorder')
    fireEvent.click(screen.getByText('cancel recording'))
    expect(screen.queryByTestId('voice-recorder')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByText('record'))
      await Promise.resolve()
    })
    await screen.findByTestId('voice-recorder')
    fireEvent.click(screen.getByText('complete recording'))
    expect(await screen.findByRole('alert')).toHaveTextContent('voice failed')
  })

  it('handles selected and dropped audio readiness plus capture errors', async () => {
    mocks.ensureVoiceReady
      .mockImplementationOnce(async (openSettings: (readiness: unknown) => void) => {
        openSettings({
          ready: false,
          provider: 'local',
          reason: 'missing-model'
        })
        return false
      })
      .mockResolvedValueOnce(true)
    mocks.captureVoice.mockResolvedValueOnce({ success: false, error: 'audio failed' })

    const { container } = render(<QuickCapture />)

    const selectedAudio = new File(['audio'], 'memo.webm', { type: 'audio/webm' })
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('quick-capture:file-selected', { detail: selectedAudio })
      )
    })
    await waitFor(() => expect(screen.getByTestId('detected-type')).toHaveTextContent('voice'))

    await act(async () => {
      fireEvent.click(screen.getByText('submit'))
      await Promise.resolve()
    })
    await waitFor(() => expect(mocks.ensureVoiceReady).toHaveBeenCalledTimes(1))
    expect(mocks.openSettings).toHaveBeenCalledWith('ai:voice-local-model')
    expect(mocks.captureVoice).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('capture-flags')).toHaveTextContent('idle'))

    await act(async () => {
      fireEvent.click(screen.getByText('submit'))
      await Promise.resolve()
    })
    await waitFor(() => expect(mocks.captureVoice).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toHaveTextContent('audio failed')

    mocks.ensureVoiceReady.mockResolvedValue(true)
    mocks.captureVoice.mockResolvedValue({ success: true })
    const droppedAudio = new File(['audio'], 'memo.mp3', { type: 'audio/mp3' })
    fireEvent.drop(container.firstElementChild as Element, {
      dataTransfer: { files: [droppedAudio] }
    })
    fireEvent.click(screen.getByText('submit'))
    await waitFor(() => expect(mocks.captureVoice).toHaveBeenCalledTimes(2))
  })

  it('records voice, captures social URLs, and closes on Escape', async () => {
    render(<QuickCapture />)

    fireEvent.change(screen.getByLabelText('quick input'), {
      target: { value: 'https://x.com/kaan' }
    })
    await waitFor(() => expect(screen.getByTestId('detected-type')).toHaveTextContent('social'))
    expect(screen.getByTestId('file-social')).toHaveTextContent('@kaan')

    await act(async () => {
      fireEvent.click(screen.getByText('record'))
      await Promise.resolve()
    })
    await screen.findByTestId('voice-recorder')
    fireEvent.click(screen.getByText('complete recording'))
    await waitFor(() =>
      expect(mocks.captureVoice).toHaveBeenCalledWith(
        expect.objectContaining({ duration: 7, format: 'webm', transcribe: true })
      )
    )

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(mocks.windowClose).toHaveBeenCalledTimes(1)
  })

  it('blocks quick capture audio paths when AI is disabled', async () => {
    const ai = {
      enabled: true,
      imageEmbeddings: false,
      summarizeAgent: 'auto',
      summarizeLongNotes: false
    } as const
    vi.mocked(commands.settingsGetAi).mockResolvedValue(ai)

    const { container } = render(
      <AISettingsProvider>
        <QuickCapture />
      </AISettingsProvider>
    )

    await waitFor(() => expect(commands.settingsGetAi).toHaveBeenCalled())
    await waitFor(() => expect(events.settingsChangedEvent.listen).toHaveBeenCalled())
    const notify = vi.mocked(events.settingsChangedEvent.listen).mock.lastCall![0]
    const changeAi = () =>
      notify({
        event: 'settings-changed-event',
        id: 1,
        payload: { key: 'ai', fields: ['enabled'] }
      })
    await act(async () => changeAi())

    const audio = new File(['audio'], 'memo.webm', { type: 'audio/webm' })
    fireEvent.drop(container.firstElementChild as Element, {
      dataTransfer: { files: [audio] }
    })
    await waitFor(() => expect(screen.getByTestId('detected-type')).toHaveTextContent('voice'))

    vi.mocked(commands.settingsGetAi).mockResolvedValue({ ...ai, enabled: false })
    await act(async () => changeAi())

    fireEvent.click(screen.getByText('submit'))
    await waitFor(() => expect(screen.getByTestId('capture-flags')).toHaveTextContent('idle'))
    expect(mocks.captureVoice).not.toHaveBeenCalled()

    fireEvent.drop(container.firstElementChild as Element, {
      dataTransfer: { files: [audio] }
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported file type: audio/webm')
    fireEvent.click(screen.getByText('dismiss'))

    act(() => {
      window.dispatchEvent(new CustomEvent('quick-capture:file-selected', { detail: audio }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported file type: audio/webm')
  })
})
