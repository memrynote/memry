// Tags with fields in the running app (Step 13j-3, #3530), ported from Electron's
// `tags-with-fields.e2e.ts`: the tag hub's ready-made tags write a tag's fields, its related
// tags and its template, the strip stays dismissed over a restart, a template a header tag
// brings can be undone and brought back, and a relation field picks a new object, shows on the
// object's Linked here, ignores an inline mention and follows a field rename into the file.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS } from '../../harness/app-helpers'
import { typeInEditor } from '../../harness/editor'
import { createNote, getNote, listedNotes, openFromSidebar } from '../../harness/notes'
import type { TagSchemaSnapshot } from '@memry/contracts/tag-schema-api'

import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { openTagTab, vaultOpen } from '../../harness/tags'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

const STRIP = 'section[aria-labelledby="preset-offer-title"]'

const snapshot = (page: Page) => invoke<TagSchemaSnapshot>(page, 'tags_get_schema_snapshot')

async function openTagHub(page: Page): Promise<void> {
  await page.locator('button[aria-label="Open tag hub"]').click()
  await expect(page.getByRole('button', { name: /New tag/ })).toBeVisible({ timeout: 10_000 })
}

/** Adds the ready-made tag `key` from its card in the strip, unless it is already added. */
async function addPreset(page: Page, key: string): Promise<void> {
  const card = page.locator(`${STRIP} > div.grid > div`).filter({ hasText: new RegExp(`^${key}`) })
  const add = card.getByRole('button', { name: 'Add', exact: true })
  // The strip renders once the schema snapshot answers, after the hub opens; `isVisible` does not
  // wait, and read before that it skipped the click.
  await expect(card.getByRole('button', { name: /^Add(ed)?$/ })).toBeVisible()
  if (await add.isVisible()) await add.click()
  await expect(card.getByRole('button', { name: 'Added' })).toBeVisible({ timeout: 10_000 })
}

const frontmatter = (text: string): string => text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''

async function addHeaderTag(page: Page, tag: string): Promise<void> {
  // With tags present the tags row owns the add button; otherwise it lives in the details menu.
  const rowAddTag = page.getByRole('button', { name: 'Add tag', exact: true }).first()
  if (await rowAddTag.isVisible()) {
    await rowAddTag.click()
  } else {
    // The "add details" row takes pointer events only while the header is hovered, which a
    // WebDriver pointer move does not do in WKWebView, so its menu opens from the keyboard.
    const details = page.getByTestId('ghost-add-details')
    await details.waitFor({ state: 'attached' })
    await details.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
  }
  await page.getByPlaceholder(/tag/i).last().fill(tag)
  await page.keyboard.press('Enter')
}

test('a ready-made tag brings its related tags, and Not now holds over a restart', async ({
  app,
  page
}) => {
  await vaultOpen(page)
  await openTagHub(page)
  await expect(page.getByRole('heading', { name: 'Ready-made tags' })).toBeVisible()

  // A meeting links attendees and a company, so adding it adds person and company first.
  await addPreset(page, 'meeting')
  await addPreset(page, 'person')
  await addPreset(page, 'company')
  const added = await snapshot(page)
  expect(added.presets.map((preset) => [preset.key, preset.state])).toEqual([
    ['person', 'added'],
    ['company', 'added'],
    ['meeting', 'added'],
    ['book', 'add']
  ])
  // The vault's journal days define `date` (a learned type), so the preset's Date field takes its name.
  expect(added.tags.meeting.ownFields.map((field) => [field.name, field.relation?.target])).toEqual(
    [
      ['date', undefined],
      ['Attendees', 'person'],
      ['Company', 'company']
    ]
  )
  expect(added.tags.person.ownFields.find((field) => field.name === 'Role')?.type).toBe('text')

  await page.locator(STRIP).getByRole('button', { name: 'Not now' }).click()
  await expect(page.locator(STRIP)).toHaveCount(0)

  await restart(app)
  await vaultOpen(page)
  expect((await snapshot(page)).presetStripDismissed).toBe(true)
  await openTagHub(page)
  await expect(page.locator(STRIP)).toHaveCount(0)
})

test('a template added again after Undo reaches the open editor', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  await openTagHub(page)
  await addPreset(page, 'person')

  const title = `Again ${Date.now().toString(36)}`
  const note = await createNote(page, { title, content: '', folder: 'notes' })
  await openFromSidebar(page, note)
  const editor = page.locator(SELECTORS.noteEditor).first()
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'is now a person' })
  const file = (): string => readFileSync(join(testVaultPath, note.path), 'utf8')

  await addHeaderTag(page, 'person')
  await expect(toast).toBeVisible({ timeout: 10_000 })
  // The toast closes 4 s after it opens unless the pointer is on it, as a user's is on the way
  // to Undo. A slow template fill outlasted it and the click missed the closing toast.
  await toast.hover()
  await expect(editor).toContainText('Context')
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(editor).not.toContainText('Context')
  await expect.poll(file).not.toContain('Context')
  await expect(toast).toHaveCount(0)

  const tagsRow = page.getByRole('list', { name: 'Tags', exact: true }).first()
  const chip = tagsRow.getByRole('option', { name: 'person' })
  await chip.hover()
  await page.getByRole('button', { name: 'Remove tag: person' }).click()
  await expect(chip).toHaveCount(0)

  await addHeaderTag(page, 'person')
  await expect(toast).toBeVisible({ timeout: 10_000 })
  await expect.poll(file).toContain('Context')
  await expect(editor).toContainText('Context')

  // The editor's write-back after the fill keeps the template: the file settles, past the
  // note page's 1 s save, still holding it.
  let last = file()
  let since = Date.now()
  await expect
    .poll(
      () => {
        const now = file()
        if (now !== last) [last, since] = [now, Date.now()]
        return Date.now() - since >= 1_500 && now.includes('Context')
      },
      { timeout: 15_000 }
    )
    .toBe(true)
})

test('a relation field picks a new object, shows on its Linked here and follows a rename', async ({
  page,
  testVaultPath
}) => {
  test.setTimeout(180_000)
  await vaultOpen(page)
  await openTagHub(page)
  // A meeting relates to a person and a company, so adding it adds both, as the first test shows.
  await addPreset(page, 'meeting')
  await addPreset(page, 'person')
  await addPreset(page, 'company')

  const title = `Ada Lovelace ${Date.now().toString(36)}`
  const note = await createNote(page, { title, content: '', folder: 'notes' })
  await openFromSidebar(page, note)
  const editor = page.locator(SELECTORS.noteEditor).first()
  const file = (): string => readFileSync(join(testVaultPath, note.path), 'utf8')
  const headerTags = async (): Promise<string[]> => (await getNote(page, note.id))?.headerTags ?? []
  const tagsRow = page.getByRole('list', { name: 'Tags', exact: true }).first()

  // The person template settles out of the body first, so the field write below races no fill.
  await addHeaderTag(page, 'person')
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'is now a person' })
  await expect(toast).toBeVisible({ timeout: 10_000 })
  await toast.hover()
  await expect(editor).toContainText('Context')
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(editor).not.toContainText('Context')
  await expect.poll(file).not.toContain('Context')
  await expect(tagsRow.getByRole('option', { name: 'person' })).toBeVisible()

  const companyRow = page
    .getByRole('list', { name: 'person', exact: true })
    .locator(':scope > *')
    .filter({ hasText: 'Company' })
  await companyRow.getByRole('button', { name: 'Add relation', exact: true }).last().click()
  const picker = page.getByTestId('object-relation-picker')
  const search = picker.getByRole('textbox', { name: 'Search company' })
  await expect(search).toBeVisible()
  await search.fill('Acme')
  await picker.getByRole('button', { name: /New company .Acme./ }).click()
  await expect(companyRow).toContainText('Acme')

  const acme = await pollUntil(async () =>
    (await listedNotes(page)).find((listed) => listed.title === 'Acme')
  )
  if (!acme) throw new Error('the picker created no note titled "Acme"')
  const acmeLink = `memry://note/${acme.id}`
  await expect
    .poll(() => frontmatter(file()), { timeout: 10_000 })
    .toMatch(new RegExp(`^Company:\\n\\s+- '${acmeLink}'`, 'm'))

  // An inline #meeting in the body tags the text, not the note's header. WebDriver's key actions
  // put no text into a contenteditable, so the text goes in through `typeInEditor`.
  await editor.click()
  await expect(editor).toBeFocused()
  await page.keyboard.press('ControlOrMeta+End')
  await typeInEditor(page, ' Met at #meeting ')
  await expect(editor).toContainText('meeting')
  await expect.poll(file, { timeout: 10_000 }).toContain('Met at')
  expect(await headerTags()).toContain('person')
  expect(await headerTags()).not.toContain('meeting')
  await expect(tagsRow.getByRole('option', { name: 'meeting' })).toHaveCount(0)

  await companyRow.getByText('Acme', { exact: true }).click()
  const linkedHere = page.getByTestId('linked-here')
  await expect(linkedHere).toBeVisible({ timeout: 15_000 })
  await expect(linkedHere).toContainText(title)

  await openTagTab(page, 'person')
  await page.getByRole('button', { name: 'Edit tag' }).click()
  const sheet = page.getByRole('complementary', { name: 'Settings for #person' })
  await sheet.getByRole('button', { name: 'Actions for Company' }).click()
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  await page.getByRole('textbox', { name: 'New name' }).fill('Employer')
  await page.getByRole('button', { name: 'Rename', exact: true }).click()

  await expect
    .poll(() => frontmatter(file()), { timeout: 15_000 })
    .toMatch(new RegExp(`^Employer:\\n\\s+- '${acmeLink}'`, 'm'))
  expect(frontmatter(file())).not.toMatch(/^Company:/m)
})
