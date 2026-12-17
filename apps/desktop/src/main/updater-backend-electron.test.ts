import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElectronUpdaterBackend } from './updater-backend-electron'
import type { UpdaterHost } from './updater-backend'

vi.mock('electron', () => ({ app: { quit: vi.fn() }, autoUpdater: mocks.native }))
vi.mock('electron-updater', () => ({ autoUpdater: mocks.library }))
vi.mock('./lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() })
}))

const mocks = vi.hoisted(() => ({
  native: { on: vi.fn() },
  library: {
    on: vi.fn(),
    checkForUpdates: vi.fn(async () => null),
    downloadUpdate: vi.fn(async () => [])
  }
}))

const realPlatform = process.platform
const update = { version: '2026.1217.1' }

function setup() {
  const library = new EventEmitter()
  const native = new EventEmitter()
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
    await backend.check()
    expect(mocks.library.checkForUpdates).not.toHaveBeenCalled()

    native.emit('update-downloaded')
    expect(host.onDownloaded).toHaveBeenCalledOnce()
    expect(host.onDownloaded).toHaveBeenCalledWith(
      expect.objectContaining({ version: update.version })
    )
  })

  it('reports a failed stage once and allows a fresh stage on retry', async () => {
    const { backend, host, library, native } = setup()
    library.emit('update-downloaded', update)
    const error = new Error('ditto: Could not lstat staged bundle')
    // MacUpdater forwards the native error, then AppUpdater can emit the same
    // error again when it rejects the download promise.
    library.emit('error', error)
    library.emit('error', error)

    expect(host.onError).toHaveBeenCalledExactlyOnceWith(error, 'downloaded')
    expect(host.onDownloaded).not.toHaveBeenCalled()
    await backend.check()
    expect(mocks.library.checkForUpdates).toHaveBeenCalledOnce()

    library.emit('update-downloaded', update)
    native.emit('update-downloaded')
    expect(host.onDownloaded).toHaveBeenCalledOnce()
  })
})
