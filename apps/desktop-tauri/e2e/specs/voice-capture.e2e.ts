// Voice capture (#3541): the record page of the e2e build (`e2e/fixtures/record.html`) records
// through `useVoiceCapture`, the AudioWorklet capture every recorder uses, and makes the 16 kHz
// mono WAV the app stores and transcribes. The microphone is a fake one playing a committed WAV,
// never a real device. The local transcription case needs the ~490 MB Whisper model, which a run
// provides through `MEMRY_TEST_WHISPER_MODEL` (a ggml file) with a `memry-ml-worker` built with
// `transcribe` next to the binary; other runs skip it. Electron has no voice capture spec; the
// cases come from the #3541 work list. The inbox voice memo cases arrive with Step 27 (#3544).
import { constants, copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { appReady } from '../harness/app-ready'
import type { Page } from '../harness/pw-compat/page'
import { test, expect } from '../harness/test'
import type { TauriApp } from '../harness/tauri-lifecycle'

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
  error: string | null
}

type RecordWindow = Window & {
  __memryFakeMic: (wavBase64: string) => Promise<void>
  __memryFakeMicSupported: boolean
}

const testId = (id: string) => `[data-testid="${id}"]`

function outcome(page: Page): Promise<Outcome> {
  return page.evaluate(() => {
    const text = (id: string) =>
      document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null
    return {
      wav: text('record-wav'),
      transcript: text('record-transcript'),
      error: text('record-error')
    }
  })
}

/** Opens the record page in the main window with the fake microphone playing the clip. */
async function openRecordPage(page: Page): Promise<boolean> {
  await appReady(page)
  await page.evaluate(() => location.assign('record.html'))
  await page.locator(testId('record-state')).waitFor({ state: 'visible' })
  const supported = await page.evaluate(
    () => (window as unknown as RecordWindow).__memryFakeMicSupported
  )
  if (!supported) return false
  await page.evaluate(
    (clip: string) => (window as unknown as RecordWindow).__memryFakeMic(clip),
    CLIP.toString('base64')
  )
  await expect(page.locator(testId('fake-mic'))).toHaveAttribute('data-state', 'ready')
  return true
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

const MEDIA_STREAM_MISSING =
  'this webview has no MediaStream API (WebKitGTK without enable-media-stream, #3541 G1)'

/**
 * Opens the record page. Only Linux may skip, until #6017 (G1) turns on WebKitGTK's media stream;
 * on macOS and Windows a missing MediaStream is a regression and fails the test.
 */
async function openRecordPageOrSkipOnLinux(page: Page): Promise<void> {
  const supported = await openRecordPage(page)
  test.skip(!supported && process.platform === 'linux', MEDIA_STREAM_MISSING)
  if (!supported) throw new Error(MEDIA_STREAM_MISSING)
}

test('a recording becomes a 16 kHz mono PCM WAV of the whole clip', async ({ page }) => {
  await openRecordPageOrSkipOnLinux(page)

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
}

test('the local model transcribes the recording', async ({ app, page }) => {
  test.skip(!whisperModel, 'MEMRY_TEST_WHISPER_MODEL is unset')
  test.slow()
  seedWhisperModel(app, whisperModel ?? '')
  await openRecordPageOrSkipOnLinux(page)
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
  const words = (transcript ?? '').toLowerCase()
  for (const word of ['quick', 'brown', 'fox', 'lazy', 'dog']) expect(words).toContain(word)
})
