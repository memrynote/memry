import { app } from 'electron'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readUpdateInstallAttempt } from './telemetry/update-install-marker'

const SHIP_IT_LABEL = 'com.memrynote.memry.ShipIt'
const INSTALL_WINDOW_MS = 5 * 60_000

/** A Dock launch of the old build must get out of ShipIt's way before opening a window. */
export function isPendingInstallInFlight(now = Date.now()): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) return false

  const attempt = readUpdateInstallAttempt()
  if (!attempt || attempt.fromVersion !== app.getVersion()) return false
  const age = now - Date.parse(attempt.startedAt)
  if (!Number.isFinite(age) || age < 0 || age > INSTALL_WINDOW_MS) return false

  // ShipIt can wait for the app to quit for hours after staging. The request
  // must exist, but only the hand-off marker needs a fresh timestamp.
  if (!existsSync(join(homedir(), 'Library/Caches', SHIP_IT_LABEL, 'ShipItState.plist'))) {
    return false
  }

  try {
    const bundlePath = resolve(app.getPath('exe'), '../../..')
    const processes = execFileSync('/bin/ps', ['-axww', '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000
    })
      .split('\n')
      .filter((line) => line.startsWith(`${bundlePath}/Contents/Frameworks/Squirrel.framework/`))
    // ShipIt also launches the old version on terminal failure. The installer
    // parent waits for that launch helper, so the parent alone doesn't prove a swap is active.
    return (
      processes.some((line) => line.includes(`/ShipIt ${SHIP_IT_LABEL} `)) &&
      !processes.some((line) => line.endsWith(`/ShipIt ___launch___ ${bundlePath}`))
    )
  } catch {
    // A missing or unavailable installer must not prevent normal startup.
    return false
  }
}
