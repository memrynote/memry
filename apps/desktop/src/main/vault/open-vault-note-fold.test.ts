/**
 * A vault open prunes expired note-fold chunks from the index DB, so the prune
 * must run once that DB is open. It ran first and logged
 * `Pruning fold chunks failed: Index database not initialized` on every open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { mockIpcMain } from '@tests/utils/mock-ipc'
import type * as LoggerModule from '../lib/logger'

const warnings = vi.hoisted(() => [] as unknown[][])

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0', isPackaged: false },
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() }
}))
vi.mock('../lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof LoggerModule>()
  return {
    ...actual,
    createLogger: (scope: string) => ({
      ...actual.createLogger(scope),
      warn: (...args: unknown[]) => warnings.push([scope, ...args])
    })
  }
})

import { closeVault, selectVault } from '.'

describe('vault open', () => {
  let vaultPath: string

  afterEach(async () => {
    await closeVault()
    fs.rmSync(vaultPath, { recursive: true, force: true })
  })

  it('prunes fold chunks against an open index DB without warning', async () => {
    vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-open-fold-'))

    const result = await selectVault({ path: vaultPath })

    expect(result.success).toBe(true)
    expect(warnings.filter(([scope]) => scope === 'NoteFold')).toEqual([])
  })
})
