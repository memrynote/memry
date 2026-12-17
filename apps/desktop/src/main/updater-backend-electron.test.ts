import { EventEmitter } from 'node:events'
import type { UpdateCheckResult } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElectronUpdaterBackend } from './updater-backend-electron'
import type { UpdaterHost } from './updater-backend'

vi.mock('electron', () => ({ app: { quit: vi.fn() }, autoUpdater: mocks.native }))
vi.mock('electron-updater', () => ({ autoUpdater: mocks.library }))
vi.mock('./lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() })
}))

const mocks = vi.hoisted(() => ({
  native: { on: vi.fn(), checkForUpdates: vi.fn() },
  library: {
    on: vi.fn(),
    checkForUpdates: vi
      .fn<() => Promise<Pick<UpdateCheckResult, 'downloadPromise'> | null>>()
      .mockResolvedValue(null),
    downloadUpdate: vi.fn(async () => [])
  }
}))

const realPlatform = process.platform
const update = { version: '2026.1217.1' }

function setup() {
  const library = new EventEmitter()
  const native = new EventEmitter()
  native.on('error', (error: unknown) => library.emit('error', error))
  mocks.library.on.mockImplementation(library.on.bind(library))
  mocks.native.on.mockImplementation(native.on.bind(native))
  const host = {
    onChecking: vi.fn(),
    onUpdateAvailable: vi.fn(() => true),
    onUpToDate: vi.fn(),
    onDownloadProgress: vi.fn(),
    onDownloaded: vi.fn(),
    onError: vi.fn(),
    currentPhase: vi.fn<UpdaterHost['currentPhase']>(() => 'idle'),
    isAutoDownloadEnabled: vi.fn(() => true)
  } satisfies UpdaterHost
  return { library, native, host, backend: createElectronUpdaterBackend(host) }
}

describe('electron-updater macOS staging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  it('does not offer Restart or start another check while ShipIt is staging the ZIP', async () => {
    const { backend, host, library, native } = setup()
    library.emit('update-downloaded', update)

    expect(host.onDownloaded).not.toHaveBeenCalled()
    expect(mocks.native.checkForUpdates).toHaveBeenCalledOnce()
    await backend.check()
    expect(mocks.library.checkForUpdates).not.toHaveBeenCalled()

    native.emit('update-downloaded')
    expect(host.onDownloaded).toHaveBeenCalledOnce()
    expect(host.onDownloaded).toHaveBeenCalledWith(
      expect.objectContaining({ version: update.version })
    )
  })

  it('does not start staging when native feed setup fails before ZIP-ready', async () => {
    const { backend, host, library, native } = setup()
    const error = new Error('Could not read the running app signature')
    native.emit('error', error)
    library.emit('update-downloaded', update)

    expect(host.onError).toHaveBeenCalledWith(error)
    expect(host.onDownloadProgress).not.toHaveBeenCalled()
    expect(mocks.native.checkForUpdates).not.toHaveBeenCalled()
    await backend.check()
    expect(mocks.library.checkForUpdates).toHaveBeenCalledOnce()
  })

  it.each(['error', 'update-not-available'] as const)(
    'allows a fresh stage when the native updater ends with %s',
    async (event) => {
      const { backend, host, library, native } = setup()
      library.emit('update-downloaded', update)
      const error = event === 'error' ? new Error('ditto: Could not lstat staged bundle') : null
      native.emit(event, error)

      expect(host.onError).toHaveBeenCalledExactlyOnceWith(error, 'downloaded')
      expect(host.onDownloaded).not.toHaveBeenCalled()
      await backend.check()
      expect(mocks.library.checkForUpdates).toHaveBeenCalledOnce()

      library.emit('update-downloaded', update)
      native.emit('update-downloaded')
      expect(host.onDownloaded).toHaveBeenCalledOnce()
    }
  )

  it.each(['resolved', 'rejected'] as const)(
    'allows another check after a background download has %s',
    async (outcome) => {
      const { backend } = setup()
      const { promise, resolve, reject } = Promise.withResolvers<string[]>()
      mocks.library.checkForUpdates.mockResolvedValueOnce({ downloadPromise: promise })
      await backend.check()
      await backend.check()
      expect(mocks.library.checkForUpdates).toHaveBeenCalledOnce()

      if (outcome === 'resolved') resolve([])
      else reject(new Error('The download was interrupted'))
      await promise.catch(() => undefined)

      await backend.check()
      expect(mocks.library.checkForUpdates).toHaveBeenCalledTimes(2)
    }
  )
})
