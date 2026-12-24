// The note delete guard (`useNoteDeleteGuard`): deleting a note another note links to first
// names that note and asks. Cancel deletes nothing; "Delete everywhere" deletes the note and
// leaves the linking note's file as it was, its link now styled broken. The real version of
// Electron's stub T537 "should clean up backlinks when note is deleted"
// (apps/desktop/tests/e2e/notes.e2e.ts:355); the guard is Electron's
// use-note-delete-guard.tsx:47, called from the note page's delete confirm.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  NOTE_TITLE,
  chooseFromNoteMenu,
  createNote,
  getNote,
  listedIds,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const usageHosts = async (page: Page, noteId: string): Promise<string[]> => {
  const usage = await invoke<{ hosts: { noteId: string }[] }>(page, 'portals_get_usage', {
    noteId,
    anchor: null
  })
  return usage.hosts.map((host) => host.noteId)
}

/** Opens the note page's delete confirm and confirms it, which hands off to the guard. */
async function confirmDelete(page: Page): Promise<void> {
  await chooseFromNoteMenu(page, 'Delete note')
  const confirm = page
    .getByRole('alertdialog')
    .filter({ hasText: 'Are you sure you want to delete' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
}

test('deleting a linked note asks first; Cancel keeps it, Delete everywhere leaves the host as written', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const targetTitle = `Guarded Target ${stamp()}`
  const hostTitle = `Guard Host ${stamp()}`
  const target = await createNote(page, { title: targetTitle, content: 'Linked from the host.\n' })
  const host = await createNote(page, {
    title: hostTitle,
    content: `See [[${targetTitle}]] for more.\n`
  })
  const targetFile = join(testVaultPath, target.path)
  const hostFile = join(testVaultPath, host.path)
  const hostBytes = readFileSync(hostFile, 'utf8')
  expect(hostBytes).toContain(`[[${targetTitle}]]`)
  // The guard asks only once the index knows the link.
  await expect.poll(() => usageHosts(page, target.id), { timeout: 15_000 }).toEqual([host.id])

  await openFromSidebar(page, target)
  await expect(page.getByRole('tab', { name: targetTitle })).toHaveCount(1)

  // The guard names the host; Cancel deletes nothing.
  await confirmDelete(page)
  const guard = page.getByTestId('portal-delete-dialog')
  await expect(guard).toBeVisible()
  await expect(guard).toContainText('Delete this note everywhere?')
  await expect(guard).toContainText(hostTitle)
  await guard.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(guard).toHaveCount(0)
  // The note page's own confirm is still open after the guard's Cancel; dismiss it too.
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toHaveCount(1)
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(confirm).toHaveCount(0)

  expect(existsSync(targetFile)).toBe(true)
  expect(await getNote(page, target.id)).not.toBeNull()
  await expect(page.getByRole('tab', { name: targetTitle })).toHaveCount(1)
  await expect(page.locator(NOTE_TITLE).first()).toHaveValue(targetTitle)

  // Again, and "Delete everywhere": the note, its file and its tab go.
  await confirmDelete(page)
  await expect(guard).toBeVisible()
  await expect(guard).toContainText(hostTitle)
  await guard.getByRole('button', { name: 'Delete everywhere', exact: true }).click()

  await expect.poll(async () => (await listedIds(page)).includes(target.id)).toBe(false)
  expect(await getNote(page, target.id)).toBeNull()
  expect(existsSync(targetFile)).toBe(false)
  await expect(page.getByRole('tab', { name: targetTitle })).toHaveCount(0)

  // The delete does not edit the host behind the user's back: its file is byte for byte as
  // written, and the link now renders broken.
  expect(readFileSync(hostFile, 'utf8')).toBe(hostBytes)
  await openFromSidebar(page, host)
  await expect(page.locator(`.wiki-link-broken[data-target="${targetTitle}"]`)).toBeVisible({
    timeout: 15_000
  })
  expect(readFileSync(hostFile, 'utf8')).toContain(`[[${targetTitle}]]`)
})
