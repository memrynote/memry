import { closeSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from 'node:fs'
import { join } from 'node:path'

import { createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import { expect, test } from '../../harness/test'

const SIZE = 200_000_000

// Grow the parity clip's empty MP4 free box into a sparse hole. Both tracks' media
// chunks then live near 200 MB, not in the first range a player preloads.
function writeSeekFixture(path: string): void {
  const clip = readFileSync(
    new URL(
      '../../../../../crates/xtask/seed-data/demo/vault/attachments/p3h56icp44ni/parity-clip.mp4',
      import.meta.url
    )
  )
  const free = clip.readUInt32BE(0)
  expect(clip.toString('ascii', free + 4, free + 8)).toBe('free')
  const media = free + clip.readUInt32BE(free)
  expect(clip.toString('ascii', media + 4, media + 8)).toBe('mdat')
  const movie = media + clip.readUInt32BE(media)
  expect(clip.toString('ascii', movie + 4, movie + 8)).toBe('moov')
  const padding = SIZE - clip.length
  clip.writeUInt32BE(media - free + padding, free)
  let tables = 0
  for (let tag = clip.indexOf('stco', movie); tag !== -1; tag = clip.indexOf('stco', tag + 4)) {
    const count = clip.readUInt32BE(tag + 8)
    expect(clip.readUInt32BE(tag - 4)).toBe(16 + count * 4)
    for (let i = 0; i < count; i++) {
      const entry = tag + 12 + i * 4
      const offset = clip.readUInt32BE(entry)
      expect(offset).toBeGreaterThanOrEqual(media + 8)
      expect(offset).toBeLessThan(movie)
      clip.writeUInt32BE(offset + padding, entry)
    }
    tables++
  }
  expect(tables).toBe(2)
  const fd = openSync(path, 'wx')
  try {
    expect(writeSync(fd, clip, 0, media, 0)).toBe(media)
    expect(writeSync(fd, clip, media, clip.length - media, media + padding)).toBe(
      clip.length - media
    )
  } finally {
    closeSync(fd)
  }
  expect(statSync(path).size).toBe(SIZE)
}

test('a note seeks and presents new frames from a 200 MB local video', async ({
  page,
  testVaultPath
}) => {
  test.skip(process.platform !== 'darwin', 'This H.264/AAC seek check targets macOS WebKit')
  await vaultOpen(page)
  const folder = join(testVaultPath, 'attachments', 'video')
  mkdirSync(folder, { recursive: true })
  const name = 'abc123-parity.mp4'
  writeSeekFixture(join(folder, name))
  const file = { url: `../attachments/video/${name}`, name, size: SIZE, mimeType: 'video/mp4' }
  const note = await createNote(page, {
    title: 'Local video seek',
    folder: 'notes',
    content: `<!-- file:${JSON.stringify(file)} -->`
  })
  await openFromSidebar(page, note)
  const player = page.getByTestId('video-embed')
  await expect(player).toBeVisible({ timeout: 20_000 })
  await player.scrollIntoViewIfNeeded()
  const frames = await player.evaluate(async (video: HTMLVideoElement) => {
    const shell = window.__MEMRY_SHELL__
    if (!shell || !video.src.startsWith(`${shell.loopbackOrigin}/m/${shell.loopbackToken}/`)) {
      throw new Error('Expected the local media route')
    }
    video.muted = true
    const frame = () =>
      new Promise<VideoFrameCallbackMetadata>((resolve, reject) => {
        if (video.error) return reject(new Error(`Video error ${video.error.code}`))
        const fail = () => reject(new Error(`Video error ${video.error?.code}`))
        video.addEventListener('error', fail, { once: true })
        video.requestVideoFrameCallback((_, metadata) => {
          video.removeEventListener('error', fail)
          resolve(metadata)
        })
      })
    await video.play()
    const first = await frame()
    video.pause()
    const target = 2
    const sought = new Promise<void>((resolve, reject) => {
      video.addEventListener('seeked', () => resolve(), { once: true })
      video.addEventListener('error', () => reject(new Error('Video seek failed')), { once: true })
    })
    video.currentTime = target
    await sought
    const landed = video.currentTime
    await video.play()
    const after = await frame()
    let next = await frame()
    // WebKit can deliver the second rVFC callback before currentTime ticks past landed.
    for (let i = 0; i < 24 && video.currentTime <= landed; i++) {
      next = await frame()
    }
    video.pause()
    return {
      local: video.currentSrc === video.src,
      mediaError: video.error?.code ?? null,
      width: next.width,
      height: next.height,
      first: first.mediaTime,
      landed,
      after: after.mediaTime,
      next: next.mediaTime,
      advanced: video.currentTime > landed
    }
  })
  expect(frames).toMatchObject({
    local: true,
    mediaError: null,
    width: 640,
    height: 360,
    advanced: true
  })
  expect(frames.first).toBeLessThan(2)
  // The 24 fps clip can land on the frame containing the requested time.
  expect(Math.abs(frames.landed - 2)).toBeLessThan(1 / 24)
  expect(frames.after).toBeGreaterThanOrEqual(2 - 1 / 24)
  expect(frames.next).toBeGreaterThan(frames.after)
})
