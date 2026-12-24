// The record page of the e2e build (#3541): `useVoiceCapture` records, `prepareVoiceMemoAudio`
// makes the WAV the app stores, and `inboxService.transcribeAudio` (`inbox_transcribe_audio`)
// transcribes it, as the voice recorder and dictation do; `inboxService.captureVoice`
// (`inbox_capture_voice`) stores it as an inbox voice memo, as the voice recorder does. The page
// shows the WAV's header, the transcript and the captured item's id. It records the microphone, or the fake one `__memryFakeMic` installs:
// voice-capture.e2e.ts plays a committed WAV through it, so a spec never opens a real microphone.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'

import { useVoiceCapture, type VoiceCaptureError } from '@/hooks/use-voice-capture'
import { prepareVoiceMemoAudio } from '@/lib/voice-memo-audio'
import { inboxService } from '@/services/inbox-service'

type PreparedVoiceMemo = Awaited<ReturnType<typeof prepareVoiceMemoAudio>>

/** The header fields of a WAV and the loudest sample of its data. */
interface WavSummary {
  bytes: number
  riff: string
  wave: string
  audioFormat: number
  channels: number
  sampleRate: number
  bitsPerSample: number
  dataBytes: number
  duration: number
  peak: number
}

function summarize(memo: PreparedVoiceMemo): WavSummary {
  const view = new DataView(memo.data)
  const text = (offset: number): string =>
    String.fromCharCode(...new Uint8Array(memo.data, offset, 4))
  let peak = 0
  for (let offset = 44; offset + 1 < memo.data.byteLength; offset += 2) {
    peak = Math.max(peak, Math.abs(view.getInt16(offset, true)))
  }
  return {
    bytes: memo.data.byteLength,
    riff: text(0),
    wave: text(8),
    audioFormat: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    bitsPerSample: view.getUint16(34, true),
    dataBytes: view.getUint32(40, true),
    duration: memo.duration,
    peak
  }
}

const fakeMic = document.createElement('output')
fakeMic.dataset.testid = 'fake-mic'
fakeMic.dataset.state = 'off'

/**
 * Replaces the microphone with `wavBase64`: each `getUserMedia` starts playing it into the stream
 * it returns, and `fake-mic` turns `ended` when the clip has played out.
 */
async function installFakeMic(wavBase64: string): Promise<void> {
  const bytes = Uint8Array.from(atob(wavBase64), (char) => char.charCodeAt(0))
  const context = new AudioContext()
  const clip = await context.decodeAudioData(bytes.buffer)
  const getUserMedia = async (): Promise<MediaStream> => {
    const destination = context.createMediaStreamDestination()
    const source = context.createBufferSource()
    source.buffer = clip
    source.connect(destination)
    source.addEventListener('ended', () => {
      fakeMic.dataset.state = 'ended'
    })
    await context.resume()
    source.start()
    fakeMic.dataset.state = 'playing'
    return destination.stream
  }
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  fakeMic.dataset.state = 'ready'
}

Object.assign(window, { __memryFakeMic: installFakeMic })

function RecordPage(): React.JSX.Element {
  const [memo, setMemo] = useState<PreparedVoiceMemo | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<string | null>(null)
  const [itemId, setItemId] = useState<string | null>(null)

  const capture = useVoiceCapture({
    onComplete: (audio) => {
      prepareVoiceMemoAudio(audio).then(setMemo, (cause: unknown) => setFailure(String(cause)))
    },
    onError: (error: VoiceCaptureError) => setFailure(`${error.kind}: ${String(error.cause)}`)
  })

  const transcribe = async (): Promise<void> => {
    if (!memo) return
    const result = await inboxService
      .transcribeAudio({ data: memo.data, format: memo.format, duration: memo.duration })
      .catch((cause: unknown) => ({ success: false, text: '', error: JSON.stringify(cause) }))
    if (result.success) setTranscript(result.text)
    else setFailure(`transcription: ${result.error ?? 'no reason'}`)
  }

  const captureToInbox = async (): Promise<void> => {
    if (!memo) return
    const result = await inboxService
      .captureVoice({ data: memo.data, format: memo.format, duration: memo.duration })
      .catch((cause: unknown) => ({ success: false, item: null, error: JSON.stringify(cause) }))
    if (result.success && result.item) setItemId(result.item.id)
    else setFailure(`capture: ${result.error ?? 'no reason'}`)
  }

  return (
    <main>
      <output data-testid="record-state">{capture.state}</output>
      <button type="button" data-testid="record-start" onClick={() => void capture.start()}>
        Record
      </button>
      <button type="button" data-testid="record-stop" onClick={capture.stop}>
        Stop
      </button>
      <button
        type="button"
        data-testid="record-transcribe"
        disabled={!memo}
        onClick={() => void transcribe()}
      >
        Transcribe
      </button>
      <button
        type="button"
        data-testid="record-capture"
        disabled={!memo}
        onClick={() => void captureToInbox()}
      >
        Capture
      </button>
      {memo && <pre data-testid="record-wav">{JSON.stringify(summarize(memo))}</pre>}
      {transcript !== null && <p data-testid="record-transcript">{transcript}</p>}
      {itemId !== null && <p data-testid="record-item">{itemId}</p>}
      {failure && <p data-testid="record-error">{failure}</p>}
    </main>
  )
}

document.body.append(fakeMic)
const root = document.querySelector('#root')
if (root) createRoot(root).render(<RecordPage />)
