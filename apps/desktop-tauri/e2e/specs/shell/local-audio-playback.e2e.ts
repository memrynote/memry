import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import { expect, test } from '../../harness/test'

// One second of 440 Hz mono PCM, in the same 16-bit WAV format as a voice memo.
function tone(): Buffer {
  const rate = 16_000
  const bytes = Buffer.alloc(44 + rate * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  for (let i = 0; i < rate; i++) {
    bytes.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2)
  }
  return bytes
}

test('an embedded WAV plays to completion through the local media server', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  // Existing vault audio can play even though the note upload allowlist excludes WAV.
  const folder = join(testVaultPath, 'attachments', 'audio')
  mkdirSync(folder, { recursive: true })
  const bytes = tone()
  writeFileSync(join(folder, 'abc123-tone.wav'), bytes, { flag: 'wx' })
  const file = {
    url: '../attachments/audio/abc123-tone.wav',
    name: 'tone.wav',
    size: bytes.length,
    mimeType: 'audio/wav'
  }
  const note = await createNote(page, {
    title: 'Local audio playback',
    folder: 'notes',
    content: `<!-- file:${JSON.stringify(file)} -->`
  })
  await openFromSidebar(page, note)
  const player = page.locator('audio[aria-label="tone.wav"]')
  await expect(player).toBeVisible({ timeout: 20_000 })
  const start = await player.evaluate(async (audio: HTMLAudioElement) => {
    const origin = window.__MEMRY_SHELL__?.loopbackOrigin
    if (!origin || !audio.src.startsWith(`${origin}/m/`)) throw new Error('Expected local media')
    audio.muted = true
    const time = audio.currentTime
    await audio.play()
    return time
  })

  await expect
    .poll(
      () =>
        player.evaluate(
          (audio: HTMLAudioElement, initialTime: number) => ({
            ended: audio.ended,
            mediaError: audio.error?.code ?? null,
            advanced: audio.currentTime > initialTime
          }),
          start
        ),
      { timeout: 15_000 }
    )
    .toEqual({ ended: true, mediaError: null, advanced: true })
})
