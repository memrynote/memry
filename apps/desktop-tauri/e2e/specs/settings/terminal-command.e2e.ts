// The `memrynote` terminal command (Step 35, #3552): Settings installs the shim, the shim runs the
// app binary with `--cli` against this app's registry (#7590), Settings removes it, and the launch
// refresh rewrites a legacy Electron `--cli` shim for another binary to this one. The shim directories come
// from `e2e_terminal_command_dirs`, so the run never writes into the host's PATH directories.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { binaryPath } from '../../harness/app-process'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { removeDir } from '../../harness/remove-dir'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const WINDOWS = process.platform === 'win32'
const SHIM_NAME = WINDOWS ? 'memrynote.cmd' : 'memrynote'

/** `TerminalCommandStatus` (`commands/terminal_command.rs`), the fields read here. */
interface TerminalStatus {
  installed: boolean
  shimPath: string
  targetPath: string
}

const terminalStatus = (page: Page) =>
  invoke<TerminalStatus>(page, 'settings_get_terminal_command_status')

/** A shim the Electron app installed: it ran the app binary with `--cli` (`terminal-command.ts:156-177`). */
function legacyShim(): string {
  if (WINDOWS) {
    return '@echo off\r\n@rem Memry terminal command shim\r\n"C:\\Old\\Memrynote.exe" --cli %*\r\n'
  }
  return '#!/bin/sh\n# Memry terminal command shim\nexec "/old/MemryNote" --cli "$@"\n'
}

/**
 * Runs the shim as a terminal does, with the app's data dir so the CLI reads its registry. The
 * shim runs the e2e build, so `MEMRY_E2E` is left out: with it, the build reads a control file's
 * data dir instead of `MEMRY_APP_DATA_DIR` (`launch_env` in `main.rs`).
 */
function runShim(bin: string, appDataDir: string, args: string[]) {
  const { MEMRY_E2E: _gate, ...terminal } = process.env
  const env = {
    ...terminal,
    PATH: bin + delimiter + (process.env.PATH ?? ''),
    MEMRY_APP_DATA_DIR: appDataDir,
    MEMRY_ELECTRON_PROFILE_DIR: join(appDataDir, 'electron-profile')
  }
  // Node refuses to spawn a `.cmd` without a shell; cmd.exe runs it as a terminal would.
  const [file, argv] = WINDOWS
    ? [process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'memrynote', ...args]]
    : ['memrynote', args]
  const result = spawnSync(file, argv, { env, encoding: 'utf8', timeout: 60_000 })
  if (result.error) throw result.error
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** The registry's current vault, as `--json vault current` prints it, with path and time masked. */
function normalizeCurrent(stdout: string, appDataDir: string): string {
  const registry = JSON.parse(readFileSync(join(appDataDir, 'memry-config.json'), 'utf8')) as {
    currentVault: string
  }
  return stdout
    .replaceAll(JSON.stringify(registry.currentVault).slice(1, -1), '<vault>')
    .replace(/"\d{4}-\d{2}-\d{2}T[\d:.]+Z"/g, '"<iso>"')
}

const EXPECTED_CURRENT = '{"path":"<vault>","name":"vault","isDefault":true,"lastOpened":"<iso>"}\n'

const testDirs = test.extend<{ binRoot: string }>({
  binRoot: async (_deps, use) => {
    const root = mkdtempSync(join(tmpdir(), 'memry-e2e-bin-'))
    await use(root)
    removeDir(root)
  }
})

async function openCommandLineSettings(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => typeof window.api?.settings), { timeout: 30_000 })
    .toBe('object')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByTestId('settings-nav')
    .getByRole('button', { name: 'AI & Agents', exact: true })
    .click()
  await page.getByTestId('settings-view').getByRole('tab', { name: 'Connect', exact: true }).click()
}

testDirs(
  'Settings installs the memrynote command, it runs the app binary as the CLI, and Settings removes it',
  async ({ app, page, binRoot }) => {
    const bin = join(binRoot, 'bin')
    await invokeTest(app, 'e2e_terminal_command_dirs', { binDirs: [bin] })
    await openCommandLineSettings(page)
    const toggle = page.getByRole('switch', { name: 'Install memrynote command', exact: true })
    await expect(toggle).not.toBeChecked()

    await toggle.click()

    await expect(toggle).toBeChecked()
    const shim = join(bin, SHIM_NAME)
    const status = await terminalStatus(page)
    expect(status.installed).toBe(true)
    expect(status.shimPath).toBe(shim)
    expect(realpathSync(status.targetPath)).toBe(realpathSync(binaryPath()))
    await expect(page.getByText(shim, { exact: true })).toBeVisible()

    const current = runShim(bin, app.dirs.appDataDir, ['--json', 'vault', 'current'])
    expect(current.stderr).toBe('')
    expect(current.status).toBe(0)
    expect(normalizeCurrent(current.stdout, app.dirs.appDataDir)).toBe(EXPECTED_CURRENT)

    const failed = runShim(bin, app.dirs.appDataDir, ['vault', 'use', 'Missing Vault'])
    expect(failed.status).toBe(1)
    expect(failed.stdout).toBe('')
    expect(failed.stderr.trim()).toBe('Unknown vault: Missing Vault')

    await toggle.click()

    await expect(toggle).not.toBeChecked()
    expect(existsSync(shim)).toBe(false)
    expect((await terminalStatus(page)).installed).toBe(false)
  }
)

testDirs(
  'the refresh rewrites a legacy Electron shim to this app binary and leaves a foreign file',
  async ({ app, page, binRoot }) => {
    const legacyDir = join(binRoot, 'legacy')
    const foreignDir = join(binRoot, 'foreign')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(foreignDir, { recursive: true })
    const legacy = join(legacyDir, SHIM_NAME)
    const foreign = join(foreignDir, SHIM_NAME)
    writeFileSync(legacy, legacyShim(), { mode: 0o755 })
    const foreignText = WINDOWS ? '@echo off\r\necho mine\r\n' : '#!/bin/sh\necho mine\n'
    writeFileSync(foreign, foreignText, { mode: 0o755 })
    await invokeTest(app, 'e2e_terminal_command_dirs', { binDirs: [legacyDir, foreignDir] })
    expect((await terminalStatus(page)).installed).toBe(false)

    const failures = await invokeTest<string[]>(app, 'e2e_terminal_command_refresh')

    expect(failures).toEqual([])
    const status = await terminalStatus(page)
    expect(status.installed).toBe(true)
    expect(status.shimPath).toBe(legacy)
    const refreshed = readFileSync(legacy, 'utf8')
    expect(refreshed).toContain('Memry terminal command shim')
    expect(refreshed).toContain(status.targetPath)
    expect(refreshed).toContain('--cli')
    expect(refreshed).not.toContain(WINDOWS ? 'C:\\Old' : '/old/MemryNote')
    expect(readFileSync(foreign, 'utf8')).toBe(foreignText)

    const current = runShim(legacyDir, app.dirs.appDataDir, ['--json', 'vault', 'current'])
    expect(current.stderr).toBe('')
    expect(current.status).toBe(0)
    expect(normalizeCurrent(current.stdout, app.dirs.appDataDir)).toBe(EXPECTED_CURRENT)
  }
)
