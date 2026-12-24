import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test, expect } from '../../harness/test'
import { appInfo, restart } from '../../harness/tauri-lifecycle'
import { readMainLog, waitForMainLog } from '../../harness/wait'

test('restart keeps the profile and starts a new process', async ({ app }) => {
  const marker = join(app.dirs.appDataDir, 'restart-marker.txt')
  mkdirSync(app.dirs.appDataDir, { recursive: true })
  writeFileSync(marker, 'still here')
  const pidBefore = (await appInfo(app)).pid

  await restart(app)

  expect(existsSync(marker)).toBe(true)
  const info = await appInfo(app)
  expect(info.pid).not.toBe(pidBefore)
  expect(info.appDataDir).toBe(app.dirs.appDataDir)
  expect(info.device).toBe(app.device)
  expect(await waitForMainLog(app, 'renderer started')).toBe(true)
  const starts = readMainLog(app.dirs.logDir).match(/starting \((?:dev|packaged)\)/g) ?? []
  expect(starts).toHaveLength(2)
})

test('readwise_image_staging_recovers_on_next_app_start', async ({ app }) => {
  const first = await appInfo(app)
  const staging = join(app.dirs.appDataDir, 'readwise-image-staging')
  const lease = join(staging, 'memry-readwise-image-lease-v1')
  const abandoned = join(staging, 'job-Abc123Abc123')
  const unmarked = join(staging, 'job-Def456Def456')
  const image = 'rw-0123456789abcdef.png'

  // Seed the crash leftovers after the first process exits. Only the next boot can sweep them.
  await restart(app, async () => {
    await mkdir(staging, { mode: 0o700 })
    await writeFile(lease, '', { mode: 0o600 })
    await mkdir(abandoned, { mode: 0o700 })
    await writeFile(join(abandoned, 'memry-readwise-image-staging-v1'), '')
    await writeFile(join(abandoned, image), 'partial download')
    await mkdir(unmarked, { mode: 0o700 })
    await writeFile(join(unmarked, image), 'unrelated image')
  })

  const second = await appInfo(app)
  expect(second.pid).not.toBe(first.pid)
  expect(second.appDataDir).toBe(first.appDataDir)
  await expect.poll(() => existsSync(abandoned)).toBe(false)
  expect(await readFile(join(unmarked, image), 'utf8')).toBe('unrelated image')
  expect(await readFile(lease, 'utf8')).toBe('')
})
