import { tmpdir } from 'node:os'
import type { TauriApp } from '../../harness/tauri-lifecycle'
// A note's Version History sheet, driven from the note's "More actions" menu (#3517
// E2E-VERSION-HISTORY): the versions newest first, a row's preview, Restore (the note and its
// file take the version's text, and the text it replaced becomes the newest version) and Delete
// (exactly that version goes, the file stays as it is), and a restart keeps what is left. The
// versions come from outside writes, as in `note-outside-edit.e2e.ts`: each one keeps the body it
// replaced.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import { chooseFromNoteMenu, createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke, type SelectResponse, vaultStatus } from '../../harness/vault-commands'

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

test('closing the main window while another stays open keeps the last edit once', async ({
  app,
  page
}) => {
  await vaultOpen(page)
  const note = await createNote(page, { title: 'Window close history', content: FIRST })
  const second = await invokeTest<string>(app, 'e2e_create_secondary_window')
  const windows = () => invokeTest<{ label: string; answersFlush: boolean }[]>(app, 'e2e_windows')
  await expect
    .poll(async () => (await windows()).find(({ label }) => label === second)?.answersFlush)
    .toBe(true)
  await app.executor.switchToWindow('main')
  await openFromSidebar(page, note)
  const editor = page.locator(SELECTORS.noteEditor).first()
  await expect(editor).toContainText(FIRST)
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' before window close')
  const edited = `${FIRST} before window close`
  await expect(editor).toContainText(edited)

  await app.executor.switchToWindow(second)
  await invokeTest(app, 'e2e_close_window', { label: 'main' })
  await expect.poll(async () => (await windows()).map(({ label }) => label)).not.toContain('main')

  const closeBodies = async () => {
    const close = (await versions(page, note.id)).filter(({ reason }) => reason === 'close')
    const details = await Promise.all(close.map(({ id }) => versionDetail(page, id)))
    return details.map((detail) => detail?.fileContent.trim())
  }
  // Read history through the remaining window, before a quit could create the version.
  await expect.poll(closeBodies).toEqual([edited])
  await openFromSidebar(page, note)
  await expect(editor).toContainText(edited)

  await restart(app)
  await vaultOpen(page)
  expect(await closeBodies()).toEqual([edited])
  expect((await versionBodies(page, note.id)).filter((body) => body === edited)).toEqual([edited])
})

const probeWindows = (app: TauriApp) =>
  invokeTest<{ label: string; answersFlush: boolean }[]>(app, 'e2e_windows')

async function probeSecondary(app: TauriApp): Promise<string> {
  const second = await invokeTest<string>(app, 'e2e_create_secondary_window')
  await expect
    .poll(async () => (await probeWindows(app)).find(({ label }) => label === second)?.answersFlush)
    .toBe(true)
  return second
}

async function probeCloseBodies(page: Page, id: string): Promise<string[]> {
  const close = (await versions(page, id)).filter(({ reason }) => reason === 'close')
  return Promise.all(
    close.map(async (entry) => (await versionDetail(page, entry.id))?.fileContent.trim() ?? '')
  )
}

test('FOLD late admitted edit must be in the close body', async ({ app, page, testVaultPath }) => {
  await vaultOpen(page)
  const second = await probeSecondary(app)
  await app.executor.switchToWindow('main')
  const note = await createNote(page, { title: 'Fold late edit', content: FIRST })
  await openFromSidebar(page, note)
  const editor = page.locator(SELECTORS.noteEditor).first()
  await expect(editor).toContainText(FIRST)
  const gate = join(testVaultPath, '.memry', '7518-snapshot.gate')
  const pass = join(testVaultPath, '.memry', '7518-pass.gate')
  writeFileSync(gate, '')
  try {
    await app.executor.switchToWindow(second)
    await invokeTest(app, 'e2e_close_window', { label: 'main' })
    await expect.poll(() => existsSync(`${gate}.entered`)).toBe(true)
    writeFileSync(pass, '')
    await app.executor.switchToWindow('main')
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' late')
    await expect
      .poll(async () =>
        (await invokeTest<string | null>(app, 'e2e_get_crdt_doc_body', { noteId: note.id }))?.trim()
      )
      .toBe(`${FIRST} late`)
    await app.executor.switchToWindow(second)
    rmSync(gate)
    await expect
      .poll(async () => (await probeWindows(app)).map(({ label }) => label))
      .not.toContain('main')
    const close = await probeCloseBodies(page, note.id)
    rmSync(pass)
    await expect
      .poll(() => bodyOf(readFileSync(join(testVaultPath, note.path), 'utf8')))
      .toBe(`${FIRST} late`)
    expect(close).toEqual([`${FIRST} late`])
  } finally {
    rmSync(gate, { force: true })
    rmSync(pass, { force: true })
  }
})

test('FOLD close belongs to A even when main switches to B', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const second = await probeSecondary(app)
  const target = mkdtempSync(join(tmpdir(), '7518-fold-vault-b-'))
  await app.executor.switchToWindow('main')
  const a = await createNote(page, { title: 'Fold A', content: FIRST })
  await openFromSidebar(page, a)
  await expect(page.locator(SELECTORS.noteEditor).first()).toContainText(FIRST)
  await expect
    .poll(async () =>
      (await invokeTest<string | null>(app, 'e2e_get_crdt_doc_body', { noteId: a.id }))?.trim()
    )
    .toBe(FIRST)
  const gate = join(app.dirs.appDataDir, '7518-before-flush.gate')
  writeFileSync(gate, '')
  try {
    await app.executor.switchToWindow(second)
    await invokeTest(app, 'e2e_close_window', { label: 'main' })
    await expect.poll(() => existsSync(`${gate}.entered`)).toBe(true)
    await app.executor.switchToWindow('main')
    expect((await invoke<SelectResponse>(page, 'vault_switch', { path: target })).success).toBe(
      true
    )
    await vaultOpen(page)
    const b = await createNote(page, { title: 'Fold B', content: SECOND })
    await openFromSidebar(page, b)
    await expect
      .poll(async () =>
        (await invokeTest<string | null>(app, 'e2e_get_crdt_doc_body', { noteId: b.id }))?.trim()
      )
      .toBe(SECOND)
    await app.executor.switchToWindow(second)
    rmSync(gate)
    await expect
      .poll(async () => (await probeWindows(app)).map(({ label }) => label))
      .not.toContain('main')
    const keptB = await probeCloseBodies(page, b.id)
    expect(
      (await invoke<SelectResponse>(page, 'vault_switch', { path: testVaultPath })).success
    ).toBe(true)
    expect({ a: await probeCloseBodies(page, a.id), b: keptB }).toEqual({ a: [FIRST], b: [] })
  } finally {
    rmSync(gate, { force: true })
    if ((await vaultStatus(page).catch(() => undefined))?.path === target) {
      await invoke<SelectResponse>(page, 'vault_switch', { path: testVaultPath }).catch(
        () => undefined
      )
    }
    rmSync(target, { recursive: true, force: true })
  }
})
