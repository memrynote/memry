import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isPendingInstallInFlight } from './updater-install-guard'
import {
  detectFailedUpdateInstall,
  markUpdateInstallStarted,
  UPDATE_INSTALL_MARKER_FILENAME
} from './telemetry/update-install-marker'

const mocks = vi.hoisted(() => ({
  home: '',
  app: {
    isPackaged: true,
    getVersion: vi.fn(() => '2026.1211.2'),
    getPath: (name: string) =>
      name === 'exe' ? '/Applications/MemryNote.app/Contents/MacOS/MemryNote' : mocks.home
  },
  execFileSync: vi.fn()
}))

vi.mock('electron', () => ({ app: mocks.app }))
vi.mock('node:child_process', () => ({ execFileSync: mocks.execFileSync }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof os>()),
  homedir: () => mocks.home
}))
vi.mock('./lib/logger', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }))
vi.mock('./telemetry/track', () => ({ trackMainEvent: vi.fn() }))

const realPlatform = process.platform
const fromVersion = '2026.1211.2'
const shipItPath =
  '/Applications/MemryNote.app/Contents/Frameworks/Squirrel.framework/Resources/ShipIt'
const installCommand = `${shipItPath} com.memrynote.memry.ShipIt /cache/ShipItState.plist`

describe('macOS update hand-off on startup', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    mocks.app.getVersion.mockReturnValue(fromVersion)
    mocks.app.isPackaged = true
    mocks.execFileSync.mockReset().mockReturnValue(`${installCommand}\n`)
    mocks.home = mkdtempSync(join(os.tmpdir(), 'memry-shipit-test-'))
    const cache = join(mocks.home, 'Library/Caches/com.memrynote.memry.ShipIt')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'ShipItState.plist'), '')
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
    rmSync(mocks.home, { recursive: true, force: true })
  })

  it('defers an old build reopened during the hand-off without consuming the install outcome', () => {
    markUpdateInstallStarted(fromVersion, 'v2026-12-17', 'electron-updater')

    expect(isPendingInstallInFlight()).toBe(true)
    expect(existsSync(join(mocks.home, UPDATE_INSTALL_MARKER_FILENAME))).toBe(true)

    mocks.app.getVersion.mockReturnValue('2026.1217.1')
    expect(isPendingInstallInFlight()).toBe(false)
    expect(detectFailedUpdateInstall('2026.1217.1')).toBeNull()
  })

  it('opens normally if the installer has stopped, even with a recent attempt on disk', () => {
    markUpdateInstallStarted(fromVersion, 'v2026-12-17', 'electron-updater')
    mocks.execFileSync.mockReturnValue('launchd\n')

    expect(isPendingInstallInFlight()).toBe(false)
    expect(detectFailedUpdateInstall(fromVersion)).not.toBeNull()
  })

  it('lets ShipIt reopen the old build after a failed install even while its parent is alive', () => {
    markUpdateInstallStarted(fromVersion, 'v2026-12-17', 'electron-updater')
    mocks.execFileSync.mockReturnValue(
      `${installCommand}\n${shipItPath} ___launch___ /Applications/MemryNote.app\n`
    )

    expect(isPendingInstallInFlight()).toBe(false)
    expect(detectFailedUpdateInstall(fromVersion)).not.toBeNull()
  })

  it('opens normally when a recent attempt has no ShipIt request left', () => {
    markUpdateInstallStarted(fromVersion, 'v2026-12-17', 'electron-updater')
    rmSync(join(mocks.home, 'Library/Caches/com.memrynote.memry.ShipIt/ShipItState.plist'))

    expect(isPendingInstallInFlight()).toBe(false)
    expect(mocks.execFileSync).not.toHaveBeenCalled()
  })

  it('does not defer a normal launch or a stale attempt', () => {
    expect(isPendingInstallInFlight()).toBe(false)
    markUpdateInstallStarted(fromVersion, 'v2026-12-17', 'electron-updater')
    expect(isPendingInstallInFlight(Date.now() + 6 * 60_000)).toBe(false)
    expect(mocks.execFileSync).not.toHaveBeenCalled()
  })

  it('leaves launches outside packaged macOS alone', () => {
    markUpdateInstallStarted(fromVersion, 'v2026-12-17', 'electron-updater')
    mocks.app.isPackaged = false
    expect(isPendingInstallInFlight()).toBe(false)
    mocks.app.isPackaged = true
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    expect(isPendingInstallInFlight()).toBe(false)
    expect(mocks.execFileSync).not.toHaveBeenCalled()
  })
})
