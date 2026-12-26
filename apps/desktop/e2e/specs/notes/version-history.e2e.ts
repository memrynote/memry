// A note's Version History sheet, driven from the note's "More actions" menu (#3517
// E2E-VERSION-HISTORY): the versions newest first, a row's preview, Restore (the note and its
// file take the version's text, and the text it replaced becomes the newest version) and Delete
// (exactly that version goes, the file stays as it is), and a restart keeps what is left. The
// versions come from outside writes, as in `note-outside-edit.e2e.ts`: each one keeps the body it
// replaced.
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import { getCrdtDocBodyById } from '../../harness/note-sync-helpers'
import { chooseFromNoteMenu, createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { waitForWritebackToSettle } from '../../harness/seeded-note'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke, type SelectResponse } from '../../harness/vault-commands'

interface Version {
  id: string
  reason: string
  wordCount: number
  outsideWrite: boolean
}

interface VersionDetail extends Version {
  fileContent: string
}

const FRONTMATTER = /^---\n[\s\S]*?\n---\n/
const FIRST = 'Drafted in the app'
const SECOND = 'Rewritten by an outside tool once'
const THIRD = 'Rewritten by an outside tool a second time'

const bodyOf = (file: string): string => file.replace(FRONTMATTER, '').trim()

const versions = (page: Page, noteId: string) =>
  invoke<Version[]>(page, 'notes_get_versions', { noteId })

const versionDetail = (page: Page, snapshotId: string) =>
  invoke<VersionDetail | null>(page, 'notes_get_version', { snapshotId })

/** The body each version holds, newest first. */
async function versionBodies(page: Page, noteId: string): Promise<string[]> {
  const listed = await versions(page, noteId)
  const details = await Promise.all(listed.map((version) => versionDetail(page, version.id)))
  return details.map((detail) => bodyOf(detail?.fileContent ?? ''))
}

test('version history lists, previews, restores and deletes versions of a note', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const note = await createNote(page, {
    title: `Versions ${Date.now().toString(36)}`,
    content: FIRST,
    folder: 'notes'
  })
  await openFromSidebar(page, note)
  const editor = page.locator(SELECTORS.noteEditor).first()
  await expect(editor).toContainText(FIRST)

  // Each outside write keeps the body it replaced. The editor showing it says the write was fed,
  // so the next one is a write of its own and not folded into the first.
  const file = join(testVaultPath, note.path)
  const frontmatter = readFileSync(file, 'utf8').match(FRONTMATTER)?.[0] ?? ''
  writeFileSync(file, `${frontmatter}${SECOND}\n`)
  await expect(editor).toContainText(SECOND)
  writeFileSync(file, `${frontmatter}${THIRD}\n`)
  await expect(editor).toContainText(THIRD)
  await expect.poll(() => versionBodies(page, note.id)).toEqual([SECOND, FIRST])

  await chooseFromNoteMenu(page, 'Version history')
  const sheet = page.getByRole('dialog', { name: 'Version History' })
  await expect(sheet).toBeVisible()
  const rows = sheet.getByRole('button').filter({ hasText: /\d+ words/ })
  const listed = await versions(page, note.id)
  await expect(rows).toHaveCount(2)
  for (const [index, version] of listed.entries()) {
    await expect(rows.nth(index)).toContainText(`${version.wordCount} words`)
  }
  // Both rows hold text the file no longer has, so neither is marked Latest
  // (version-history.tsx:389).
  expect(listed.map((version) => version.outsideWrite)).toEqual([true, true])
  await expect(sheet.getByText('Latest', { exact: true })).toHaveCount(0)

  // The preview is the selected version's file (`notes_get_version`).
  await rows.nth(1).click()
  await sheet.getByRole('button', { name: 'Show Preview' }).click()
  const preview = sheet.locator('pre')
  await expect(preview).toContainText(FIRST)
  await expect(preview).not.toContainText(SECOND)

  await sheet.getByRole('button', { name: 'Restore', exact: true }).click()
  const confirmRestore = page.getByRole('alertdialog', { name: 'Restore this version?' })
  await confirmRestore.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(
    page.locator('[data-sonner-toast]:has-text("Note restored to previous version")')
  ).toBeVisible()
  await expect(sheet).toHaveCount(0)
  await expect(editor).toContainText(FIRST)
  await expect(editor).not.toContainText(THIRD)
  await expect.poll(() => bodyOf(readFileSync(file, 'utf8'))).toBe(FIRST)
  // The text the restore replaced is the newest version, and no outside write.
  await expect.poll(() => versionBodies(page, note.id)).toEqual([THIRD, SECOND, FIRST])
  const restored = await versions(page, note.id)
  expect(restored[0].outsideWrite).toBe(false)
  await expect
    .poll(async () => {
      const debug = await invokeTest<{ pending: boolean } | null>(
        app,
        'e2e_writeback_debug_state',
        { noteId: note.id }
      )
      return debug?.pending ?? false
    })
    .toBe(false)

  await chooseFromNoteMenu(page, 'Version history')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('Latest')
  await expect(rows.nth(1)).not.toContainText('Latest')
  await expect(rows.nth(2)).not.toContainText('Latest')

  const fileBefore = readFileSync(file)
  await rows.nth(1).click()
  await sheet.getByRole('button', { name: 'Show Preview' }).click()
  await expect(preview).toContainText(SECOND)
  await sheet.getByRole('button', { name: 'Delete', exact: true }).click()
  const confirmDelete = page.getByRole('alertdialog', { name: 'Delete this version?' })
  await confirmDelete.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator('[data-sonner-toast]:has-text("Version deleted")')).toBeVisible()
  await expect(rows).toHaveCount(2)
  const remaining = [restored[0].id, restored[2].id]
  await expect
    .poll(async () => (await versions(page, note.id)).map((version) => version.id))
    .toEqual(remaining)
  expect(readFileSync(file).equals(fileBefore)).toBe(true)
  await expect(editor).toContainText(FIRST)

  // A close may keep the open note's file as a version too, or move the version holding it up.
  await restart(app)
  await vaultOpen(page)
  const afterRestart = (await versions(page, note.id)).map((version) => version.id)
  expect(remaining.filter((id) => !afterRestart.includes(id))).toEqual([])
  expect(afterRestart).not.toContain(restored[1].id)
})

const windows = (app: TauriApp) =>
  invokeTest<{ label: string; visible: boolean; focused: boolean; answersFlush: boolean }[]>(
    app,
    'e2e_windows'
  )

async function closeBodies(page: Page, noteId: string) {
  const close = (await versions(page, noteId)).filter(({ reason }) => reason === 'close')
  const details = await Promise.all(close.map(({ id }) => versionDetail(page, id)))
  return details.map((detail) => detail?.fileContent)
}

const WINDOW_NOTE_TITLE = 'Window close history'

async function twoWindows(app: TauriApp, page: Page) {
  await vaultOpen(page)
  const note = await createNote(page, { title: WINDOW_NOTE_TITLE, content: FIRST })
  const second = await invokeTest<string>(app, 'e2e_create_secondary_window')
  await expect
    .poll(async () => (await windows(app)).find(({ label }) => label === second)?.answersFlush)
    .toBe(true)
  await app.executor.switchToWindow('main')
  await openFromSidebar(page, note)
  const editor = page.locator(SELECTORS.noteEditor).first()
  await expect(editor).toContainText(FIRST)
  return { note, second, editor }
}

async function mainClosed(app: TauriApp) {
  await expect
    .poll(async () => (await windows(app)).map(({ label }) => label))
    .not.toContain('main')
  const log = readFileSync(join(app.dirs.logDir, 'main.log'), 'utf8')
  expect(log).not.toContain('flush of window main timed out')
  expect(log).not.toContain('window close flush failed')
}

test('closing the main window while another stays open keeps the last edit once', async ({
  app,
  page
}) => {
  const { note, second, editor } = await twoWindows(app, page)
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' before window close')
  const edited = `${FIRST} before window close`
  await expect(editor).toContainText(edited)

  await app.executor.switchToWindow(second)
  await invokeTest(app, 'e2e_close_window', { label: 'main' })
  await mainClosed(app)

  // Read history through the remaining window, before a quit could create the version.
  await expect.poll(() => closeBodies(page, note.id)).toEqual([`${edited}\n`])
  await openFromSidebar(page, note)
  await expect(editor).toContainText(edited)

  await restart(app)
  await vaultOpen(page)
  expect(await closeBodies(page, note.id)).toEqual([`${edited}\n`])
  expect((await versionBodies(page, note.id)).filter((body) => body === edited)).toEqual([edited])
})

async function pauseClose<T>(
  app: TauriApp,
  phase: 'after-snapshots' | 'before-close-version',
  whileHeld: () => Promise<T>
): Promise<T> {
  const gate = join(app.dirs.appDataDir, `${phase}.gate`)
  const state = join(app.dirs.appDataDir, `${phase}.state`)
  let result: T
  writeFileSync(gate, '')
  try {
    await invokeTest(app, 'e2e_close_window', { label: 'main' })
    await expect.poll(() => existsSync(state) && readFileSync(state, 'utf8')).toBe('entered')
    result = await whileHeld()
    expect((await windows(app)).map(({ label }) => label)).toContain('main')
  } finally {
    rmSync(gate, { force: true })
  }
  await mainClosed(app)
  expect(readFileSync(state, 'utf8')).toBe('released')
  return result
}

test('a deep link cannot reactivate main after its final flush', async ({ app, page }) => {
  const { note, second, editor } = await twoWindows(app, page)
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' saved')
  await expect(editor).toContainText(`${FIRST} saved`)
  await app.executor.switchToWindow(second)
  const main = async () => (await windows(app)).find((window) => window.label === 'main')
  await pauseClose(app, 'before-close-version', async () => {
    await expect.poll(main).toMatchObject({ visible: false, focused: false })
    await invokeTest(app, 'e2e_trigger_deep_link', { url: 'memry://open' })
    expect(await main()).toMatchObject({ visible: false, focused: false })
  })
  expect(await closeBodies(page, note.id)).toEqual([`${FIRST} saved\n`])
})

test('an edit accepted by main during the last close hook reaches its one close version', async ({
  app,
  page,
  testVaultPath
}) => {
  const { note, second, editor } = await twoWindows(app, page)
  const edited = `${FIRST} late`
  await app.executor.switchToWindow(second)
  await pauseClose(app, 'after-snapshots', async () => {
    await app.executor.switchToWindow('main')
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' late')
    await expect(editor).toContainText(edited)
    // The native document, not just the DOM, must have accepted this edit before release.
    await expect.poll(() => getCrdtDocBodyById(app, note.id)).toBe(edited)
    await app.executor.switchToWindow(second)
  })

  await waitForWritebackToSettle(app, note.id)
  expect(readFileSync(join(testVaultPath, note.path), 'utf8')).toBe(`${edited}\n`)
  expect(await closeBodies(page, note.id)).toEqual([`${edited}\n`])
})

test('a switch during the main flush keeps the closing edit in A and leaves B alone', async ({
  vaultPathB,
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const switchVault = async (path: string) => {
    expect((await invoke<SelectResponse>(page, 'vault_switch', { path })).success).toBe(true)
  }
  await switchVault(vaultPathB)
  const other = await createNote(page, { title: WINDOW_NOTE_TITLE, content: SECOND })
  expect(readFileSync(join(vaultPathB, other.path), 'utf8')).toBe(`${SECOND}\n`)
  expect(await versions(page, other.id)).toEqual([])
  await switchVault(testVaultPath)
  // Restart after preparing B so VaultStack starts with only vault A mounted (avoiding a hidden
  // <Activity> duplicate of #section-header-collections in openFromSidebar) while B stays seeded.
  await restart(app)

  const { note, second, editor } = await twoWindows(app, page)
  const edited = `${FIRST} in A`
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' in A')
  await expect.poll(() => getCrdtDocBodyById(app, note.id)).toBe(edited)
  await app.executor.execute('window.__memryE2eHoldEdit(arguments[0])', 'main save')
  await app.executor.switchToWindow(second)

  const duringFlushGate = join(app.dirs.appDataDir, 'during-flush.gate')
  const duringFlushState = join(app.dirs.appDataDir, 'during-flush.state')
  const beforeCloseGate = join(app.dirs.appDataDir, 'before-close-version.gate')
  const beforeCloseState = join(app.dirs.appDataDir, 'before-close-version.state')
  writeFileSync(duringFlushGate, '')
  writeFileSync(beforeCloseGate, '')
  try {
    await invokeTest(app, 'e2e_close_window', { label: 'main' })
    await expect
      .poll(() => existsSync(duringFlushState) && readFileSync(duringFlushState, 'utf8'), {
        intervals: [10]
      })
      .toBe('entered')
    // Kick off vault_switch during the 2s flush window and wait only until Session drops vault A
    // (first line of close_locked), then release during-flush immediately so vault B's full open,
    // renderer reload, and crdt_open_doc happen behind before-close-version (30s gate, no flush
    // deadline) rather than running out FlushService's 2s timeout.
    type SwitchOutcome = { ok: true; value: SelectResponse } | { ok: false; error: string }
    await page.evaluate(async (target: string) => {
      const g = window as Window & { __memryE2eSwitch?: Promise<SwitchOutcome> }
      const before = (await window.__TAURI__.core.invoke('vault_get_status')) as {
        path: string | null
      }
      if (!before.path) throw new Error('Expected vault A to be open before vault_switch')
      let settled = false
      g.__memryE2eSwitch = window.__TAURI__.core.invoke('vault_switch', { path: target }).then(
        (value) => {
          settled = true
          return { ok: true as const, value: value as SelectResponse }
        },
        (error: unknown) => {
          settled = true
          return { ok: false as const, error: String(error) }
        }
      )
      for (;;) {
        const status = (await window.__TAURI__.core.invoke('vault_get_status')) as {
          path: string | null
        }
        if (status.path !== before.path || settled) return
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }, vaultPathB)
    rmSync(duringFlushGate, { force: true })

    await expect
      .poll(() => existsSync(beforeCloseState) && readFileSync(beforeCloseState, 'utf8'))
      .toBe('entered')
    const switched = await page.evaluate(async () => {
      const g = window as Window & { __memryE2eSwitch?: Promise<SwitchOutcome> }
      const pending = g.__memryE2eSwitch
      delete g.__memryE2eSwitch
      if (!pending) throw new Error('Missing in-flight vault_switch promise')
      return await pending
    })
    if (!switched.ok) throw new Error(`vault_switch failed: ${switched.error}`)
    expect(switched.value.success).toBe(true)
    // Switching clears subscriptions: hold B's document again before close.finish() runs.
    await page.evaluate(
      async ({ noteId, vaultPath }: { noteId: string; vaultPath: string }) => {
        const core = window.__TAURI__.core
        if (!('Channel' in core) || typeof core.Channel !== 'function')
          throw new Error('Missing Tauri Channel')
        await core.invoke('crdt_open_doc', {
          noteId,
          vaultPath,
          onUpdate: Reflect.construct(core.Channel, [])
        })
      },
      { noteId: other.id, vaultPath: vaultPathB }
    )
    expect(await getCrdtDocBodyById(app, other.id)).not.toBeNull()
    expect((await windows(app)).map(({ label }) => label)).toContain('main')
  } finally {
    rmSync(duringFlushGate, { force: true })
    rmSync(beforeCloseGate, { force: true })
  }
  await mainClosed(app)
  expect(readFileSync(duringFlushState, 'utf8')).toBe('released')
  expect(readFileSync(beforeCloseState, 'utf8')).toBe('released')
  expect(readFileSync(join(app.dirs.appDataDir, 'e2e-held-edit.txt'), 'utf8')).toBe('main save')
  const b = {
    bytes: readFileSync(join(vaultPathB, other.path), 'utf8'),
    versions: await versions(page, other.id)
  }
  const bytes = readFileSync(join(testVaultPath, note.path), 'utf8')
  await switchVault(testVaultPath)
  expect({ a: { bytes, close: await closeBodies(page, note.id) }, b }).toEqual({
    a: { bytes: `${edited}\n`, close: [`${edited}\n`] },
    b: { bytes: `${SECOND}\n`, versions: [] }
  })
})

test('a failed save leaves main open until a fresh close saves the edit', async ({ app, page }) => {
  const { note, second, editor } = await twoWindows(app, page)
  const path = join(app.dirs.appDataDir, 'e2e-held-edit.txt')
  const log = () => readFileSync(join(app.dirs.logDir, 'main.log'), 'utf8')
  await app.executor.execute('window.__memryE2eHoldEdit(arguments[0])', 'pending save')
  await app.executor.switchToWindow(second)
  mkdirSync(path)
  try {
    await invokeTest(app, 'e2e_close_window', { label: 'main' })
    await expect.poll(log).toContain('window close flush failed')
    expect(log()).not.toContain('flush of window main timed out')
    expect((await windows(app)).find((window) => window.label === 'main')?.visible).toBe(true)
    expect(await closeBodies(page, note.id)).toEqual([])
  } finally {
    rmdirSync(path)
  }

  await app.executor.switchToWindow('main')
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' retry')
  await expect(editor).toContainText(`${FIRST} retry`)
  await app.executor.switchToWindow(second)
  await invokeTest(app, 'e2e_close_window', { label: 'main' })
  await expect.poll(async () => (await windows(app)).map((w) => w.label)).not.toContain('main')
  expect(readFileSync(path, 'utf8')).toBe('pending save')
  expect(await closeBodies(page, note.id)).toEqual([`${FIRST} retry\n`])
})

for (const phase of ['first', 'final']) {
  test(`a missed ${phase} flush restores the main editor and permits a fresh close`, async ({
    app,
    page,
    testVaultPath
  }) => {
    const { note, second, editor } = await twoWindows(app, page)
    const file = (name: string) => join(app.dirs.appDataDir, name)
    const hook = file('after-snapshots.gate')
    const flush = file('during-flush.gate')
    const receipt = (name: string) => existsSync(file(name)) && readFileSync(file(name), 'utf8')
    const mainVisible = async () => (await windows(app)).find((w) => w.label === 'main')?.visible
    const log = () => readFileSync(join(app.dirs.logDir, 'main.log'), 'utf8')
    const edited = `${FIRST} late`

    try {
      if (phase === 'final') {
        writeFileSync(hook, '')
        await app.executor.switchToWindow(second)
        await invokeTest(app, 'e2e_close_window', { label: 'main' })
        await expect.poll(() => receipt('after-snapshots.state')).toBe('entered')
        await app.executor.switchToWindow('main')
      }
      await editor.click()
      await page.keyboard.press('End')
      await page.keyboard.insertText(' late')
      await expect.poll(() => getCrdtDocBodyById(app, note.id)).toBe(edited)
      await app.executor.execute('window.__memryE2eHoldEdit(arguments[0])', `${phase} save`)
      await app.executor.switchToWindow(second)
      writeFileSync(flush, '')
      if (phase === 'first') {
        await invokeTest(app, 'e2e_close_window', { label: 'main' })
      } else {
        rmSync(hook)
      }
      await expect.poll(() => receipt('during-flush.state')).toBe('entered')
      expect(await mainVisible()).toBe(phase === 'first')
      await expect.poll(log).toContain('flush of window main timed out')
      await expect.poll(log).toContain('window close flush failed')
      await expect.poll(async () => (await mainVisible()) !== false).toBe(true)
      expect(await mainVisible()).toBe(true)
      expect(await closeBodies(page, note.id)).toEqual([])
    } finally {
      rmSync(hook, { force: true })
      rmSync(flush, { force: true })
    }
    await expect.poll(() => receipt('e2e-held-edit.txt')).toBe(`${phase} save`)
    await app.executor.switchToWindow('main')
    await expect(editor).toContainText(edited)
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' retry')
    const retried = `${edited} retry`
    await expect.poll(() => getCrdtDocBodyById(app, note.id)).toBe(retried)
    await app.executor.switchToWindow(second)
    const beforeRetry = log().length
    await invokeTest(app, 'e2e_close_window', { label: 'main' })
    await expect.poll(mainVisible).toBe(undefined)
    expect(log().slice(beforeRetry)).not.toContain('timed out')
    expect(log().slice(beforeRetry)).not.toContain('window close flush failed')
    expect(readFileSync(join(testVaultPath, note.path), 'utf8')).toBe(`${retried}\n`)
    expect(await closeBodies(page, note.id)).toEqual([`${retried}\n`])
  })
}
