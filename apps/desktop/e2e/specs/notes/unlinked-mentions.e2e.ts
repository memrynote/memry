// A note's "Unlinked mentions" section (#3517 E2E-UNLINKED-MENTIONS, UnlinkedMentionsSection.tsx):
// collapsed until opened, it lists the notes naming this one as plain text, and Link rewrites
// THAT other note's file: the one mention it shows becomes a wiki link and every other byte stays.
// The source then is a backlink. A mention edited away after the list was read writes nothing and
// says so.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createNote, getNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface UnlinkedMention {
  sourceId: string
}

test('unlinked mentions link the mention in the source file, by ordinal, and refuse a gone one', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const suffix = Math.random().toString(36).slice(2, 8)
  const name = `Zeta${suffix}`
  const link = `[[${name}]]`
  const target = await createNote(page, { title: name, content: 'The target.', folder: 'notes' })
  const single = await createNote(page, {
    title: `Met Source ${suffix}`,
    content: `I met ${name} yesterday.`,
    folder: 'notes'
  })
  const twice = await createNote(page, {
    title: `Twice Source ${suffix}`,
    content: `First ${name} here.\n\nThen ${name} again.`,
    folder: 'notes'
  })
  const gone = await createNote(page, {
    title: `Gone Source ${suffix}`,
    content: `${name} was here.`,
    folder: 'notes'
  })
  // The scan reads the search index, which takes the new notes after they are made.
  await expect
    .poll(async () =>
      (await invoke<UnlinkedMention[]>(page, 'notes_get_unlinked_mentions', { id: target.id }))
        .map((mention) => mention.sourceId)
        .toSorted()
    )
    .toEqual([single.id, twice.id, gone.id].toSorted())

  await openFromSidebar(page, target)
  const section = page.locator('section[aria-label="Unlinked mentions"]')
  const toggle = section.locator('button[aria-expanded]')
  const from = (title: string) =>
    section.getByRole('group', { name: `Unlinked mentions in ${title}` })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(section.getByRole('group')).toHaveCount(0)

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(from(single.title)).toContainText(`I met ${name} yesterday.`)
  await expect(from(twice.title)).toBeVisible()
  await expect(from(gone.title)).toBeVisible()

  // Link: the source's file holds the link at that mention, every other byte as it was.
  const singleFile = join(testVaultPath, single.path)
  const singleBefore = readFileSync(singleFile, 'utf8')
  await from(single.title)
    .getByRole('button', { name: `Link ${name}` })
    .click()
  await expect.poll(() => readFileSync(singleFile, 'utf8')).toBe(singleBefore.replace(name, link))
  await expect(from(single.title)).toHaveCount(0)
  await expect(
    page.locator('section[aria-label="Backlinks"]').getByRole('link', { name: single.title })
  ).toBeVisible({ timeout: 15_000 })

  // The second mention's Link names it by ordinal: the first stays plain text.
  const twiceFile = join(testVaultPath, twice.path)
  const twiceBefore = readFileSync(twiceFile, 'utf8')
  const second = twiceBefore.indexOf(name, twiceBefore.indexOf(name) + name.length)
  const twiceLinked = `${twiceBefore.slice(0, second)}${link}${twiceBefore.slice(second + name.length)}`
  const twiceRows = from(twice.title).getByRole('button', { name: `Link ${name}` })
  await expect(twiceRows).toHaveCount(2)
  await twiceRows.nth(1).click()
  await expect.poll(() => readFileSync(twiceFile, 'utf8')).toBe(twiceLinked)
  await expect(from(twice.title)).toHaveCount(0)

  // The mention is edited away outside the app, and Link is clicked in the same page task: the
  // listed row is still the one read before the edit, as it is for a user who clicks before the
  // list rereads. A click through the driver would race that reread.
  const goneFile = join(testVaultPath, gone.path)
  const goneBefore = readFileSync(goneFile, 'utf8')
  const edited = goneBefore.replace(`${name} was here.`, 'Someone was here.')
  expect(edited).not.toBe(goneBefore)
  await expect(from(gone.title).getByRole('button', { name: `Link ${name}` })).toBeEnabled()
  const clicked = await page.evaluate(
    async ([path, text, group, label]: string[]) => {
      await window.__TAURI__.core.invoke('e2e_vault_write_outside', { path, text, replace: false })
      const button = document.querySelector(
        `[role="group"][aria-label="${group}"] button[aria-label="${label}"]`
      )
      if (!(button instanceof HTMLButtonElement) || button.disabled) return false
      button.click()
      return true
    },
    [gone.path, edited, `Unlinked mentions in ${gone.title}`, `Link ${name}`]
  )
  expect(clicked).toBe(true)
  await expect(
    page.locator('[data-sonner-toast]:has-text("That mention changed since the list was read")')
  ).toBeVisible()
  await expect.poll(async () => (await getNote(page, gone.id))?.content ?? name).not.toContain(name)
  expect(readFileSync(goneFile, 'utf8')).toBe(edited)
  await expect(from(gone.title)).toHaveCount(0)
})
