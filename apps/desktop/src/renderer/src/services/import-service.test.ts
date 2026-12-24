import { beforeEach, describe, expect, it, vi } from 'vitest'

const commands = vi.hoisted(() => ({
  importCancel: vi.fn(),
  importPickFiles: vi.fn()
}))

vi.mock('../../../generated/bindings', () => ({ commands, events: {} }))

import { importService } from './import-service'

describe('importService', () => {
  beforeEach(() => vi.clearAllMocks())

  it('answers a failed cancel with Electron’s envelope instead of rejecting', async () => {
    commands.importCancel.mockRejectedValue(new Error('no runner'))

    await expect(importService.cancel({ importId: 'run-1' })).resolves.toEqual({
      success: false,
      error: 'no runner'
    })
  })

  it('answers a cancel with success', async () => {
    commands.importCancel.mockResolvedValue(null)

    await expect(importService.cancel({ importId: 'run-1' })).resolves.toEqual({ success: true })
    expect(commands.importCancel).toHaveBeenCalledWith({ importId: 'run-1' })
  })

  it('answers a failed picker with Electron’s envelope instead of rejecting', async () => {
    commands.importPickFiles.mockRejectedValue(new Error('no dialog'))

    await expect(
      importService.pickFiles({ label: 'Markdown files', extensions: ['md'] })
    ).resolves.toEqual({
      success: false,
      error: 'no dialog'
    })
  })

  it('sends the picker input to the Rust picker, which grants what it returns', async () => {
    commands.importPickFiles.mockResolvedValue({ canceled: false, filePaths: ['/export'] })
    const input = { label: 'Notes', extensions: [], directory: true }

    await expect(importService.pickFiles(input)).resolves.toEqual({
      canceled: false,
      filePaths: ['/export']
    })
    expect(commands.importPickFiles).toHaveBeenCalledWith({
      label: 'Notes',
      extensions: [],
      allowMultiple: null,
      directory: true,
      defaultPath: null,
      message: null
    })
  })
})
