// Voice capture (#3541): the record page of the e2e build (`e2e/fixtures/record.html`) records
// through `useVoiceCapture`, the AudioWorklet capture every recorder uses, and makes the 16 kHz
// mono WAV the app stores and transcribes. The microphone is a fake one playing a committed WAV,
// never a real device. The local transcription case needs the ~490 MB Whisper model, which a run
// provides through `MEMRY_TEST_WHISPER_MODEL` (a ggml file) with a `memry-ml-worker` built with
// `transcribe` next to the binary; other runs skip them. Electron has no voice capture spec; the
// cases come from the #3541 work list, and the inbox voice memo case from Step 27 (#3544): the
// memo is stored under the vault, and its transcription job fills in the transcript.
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { appReady } from '../harness/app-ready'
import type { Page } from '../harness/pw-compat/page'
import { test, expect } from '../harness/test'
import type { TauriApp } from '../harness/tauri-lifecycle'
import { invoke } from '../harness/vault-commands'

const CLIP = readFileSync(
  fileURLToPath(
    new URL(
      '../../../../crates/memry-ml-worker/tests/fixtures/voice/quick-brown-fox.wav',
      import.meta.url
    )
  )
)

/** The clip's length in seconds, from its own header. */
function clipSeconds(wav: Buffer): number {
  const byteRate = wav.readUInt32LE(28)
  return wav.readUInt32LE(40) / byteRate
}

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

interface Outcome {
  wav: string | null
  transcript: string | null
  item: string | null
  error: string | null
}

/** The fields of `inbox_get`'s `InboxItemView` this spec reads. */
interface InboxItem {
  type: string
  attachmentPath: string | null
  transcription: string | null
  transcriptionStatus: string | null
}

type RecordWindow = Window & {
  __memryFakeMic: (wavBase64: string) => Promise<void>
}

const testId = (id: string) => `[data-testid="${id}"]`

function outcome(page: Page): Promise<Outcome> {
  return page.evaluate(() => {
    const text = (id: string) =>
      document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null
    return {
      wav: text('record-wav'),
      transcript: text('record-transcript'),
      item: text('record-item'),
      error: text('record-error')
    }
  })
}

/** Opens the record page in the main window with the fake microphone playing the clip. */
async function openRecordPage(page: Page): Promise<void> {
  await appReady(page)
  await page.goto('record.html')
  await page.evaluate(
    (clip: string) => (window as unknown as RecordWindow).__memryFakeMic(clip),
    CLIP.toString('base64')
  )
  await expect(page.locator(testId('fake-mic'))).toHaveAttribute('data-state', 'ready')
}

/** Records the whole clip and returns the WAV the page made of it. */
async function recordClip(page: Page): Promise<WavSummary> {
  await page.locator(testId('record-start')).click()
  await expect(page.locator(testId('record-state'))).toHaveText('recording')
  await expect(page.locator(testId('fake-mic'))).toHaveAttribute('data-state', 'ended', {
    timeout: 30_000
  })
  await page.locator(testId('record-stop')).click()
  await expect
    .poll(async () => {
      const { wav, error } = await outcome(page)
      return wav !== null || error !== null
    })
    .toBe(true)
  const { wav, error } = await outcome(page)
  expect(error).toBeNull()
  return JSON.parse(wav ?? '') as WavSummary
}

test('a recording becomes a 16 kHz mono PCM WAV of the whole clip', async ({ page }) => {
  await openRecordPage(page)

  const wav = await recordClip(page)

  expect(wav).toMatchObject({
    riff: 'RIFF',
    wave: 'WAVE',
    audioFormat: 1,
    channels: 1,
    sampleRate: 16_000,
    bitsPerSample: 16,
    dataBytes: wav.bytes - 44
  })
  expect(wav.dataBytes).toBe(Math.round(wav.duration * 16_000) * 2)
  // The capture starts once the worklet is up, a moment after the clip starts playing.
  expect(wav.duration).toBeGreaterThan(clipSeconds(CLIP) - 0.5)
  // Speech, not the silence of a graph that never pulled the stream.
  expect(wav.peak).toBeGreaterThan(1_000)
  await expect(page.locator(testId('record-state'))).toHaveText('idle')
})

const whisperModel = process.env.MEMRY_TEST_WHISPER_MODEL

/** Puts the model where the app's download leaves it (`services/voice/model.rs` `model_dir`). */
function seedWhisperModel(app: TauriApp, model: string): void {
  const dir = join(app.dirs.appDataDir, 'models', 'voice-transcription')
  mkdirSync(dir, { recursive: true })
  copyFileSync(model, join(dir, 'ggml-small.bin'), constants.COPYFILE_FICLONE)
  // The marker the app's download writes last (`services/voice/model.rs` `write_marker`): a
  // capture counts the model as downloaded, and transcribes the memo, only with it.
  writeFileSync(
    join(dir, 'ggml-small.json'),
    JSON.stringify({ model: 'ggml-small', downloadedAt: new Date().toISOString() })
  )
}

const TRANSCRIBES = 'the local model transcribes the recording'
const INBOX_MEMO = 'a voice memo lands in the inbox and is transcribed'

/** Expects `transcript` to hold the clip's words. */
function expectClipWords(transcript: string | null): void {
  const words = (transcript ?? '').toLowerCase()
  for (const word of ['quick', 'brown', 'fox', 'lazy', 'dog']) expect(words).toContain(word)
}

// Without a model the cases are registered as skipped, so they launch no app and touch no file.
if (!whisperModel) {
  test.skip(TRANSCRIBES, () => {})
  test.skip(INBOX_MEMO, () => {})
} else {
  test(TRANSCRIBES, async ({ app, page }) => {
    test.slow()
    seedWhisperModel(app, whisperModel)
    await openRecordPage(page)
    await recordClip(page)

    await page.locator(testId('record-transcribe')).click()
    await expect
      .poll(
        async () => {
          const { transcript, error } = await outcome(page)
          return transcript !== null || error !== null
        },
        { timeout: 180_000 }
      )
      .toBe(true)
    const { transcript, error } = await outcome(page)
    expect(error).toBeNull()
    expectClipWords(transcript)
  })

  test(INBOX_MEMO, async ({ app, page, testVaultPath }) => {
    test.slow()
    seedWhisperModel(app, whisperModel)
    await openRecordPage(page)
    await recordClip(page)

    await page.locator(testId('record-capture')).click()
    await expect
      .poll(async () => {
        const { item, error } = await outcome(page)
        return item !== null || error !== null
      })
      .toBe(true)
    const { item: id, error } = await outcome(page)
    expect(error).toBeNull()

    const memo = () => invoke<InboxItem | null>(page, 'inbox_get', { id })
    // Waits for the run to end either way, so a failed memo shows its reason.
    await expect
      .poll(
        async () => !['pending', 'processing'].includes((await memo())?.transcriptionStatus ?? ''),
        { timeout: 150_000 }
      )
      .toBe(true)
    const stored = await memo()
    expect({ status: stored?.transcriptionStatus, error: stored?.processingError ?? null }).toEqual(
      {
        status: 'complete',
        error: null
      }
    )
    expect(stored?.type).toBe('voice')
    expectClipWords(stored?.transcription ?? null)
    expect(stored?.attachmentPath).toMatch(/^attachments\/inbox\/.+-voice-memo\.wav$/)
    expect(existsSync(join(testVaultPath, stored?.attachmentPath ?? ''))).toBe(true)
  })
}
