// The write actions of Settings > Tags & Properties: rename an option, recolor it, remove another
// one, and delete the definition (#3517). Each changes `.memry/properties.md` and its record. A
// rename also rewrites the notes holding the old label, in the background after the command
// returns (#6491, apps/docs/src/architecture/vault-files.md "Renamed options"; Electron renamed
// only the definition). Recolor, remove and delete write no note file. Two notes hold
// `Status: Draft`, then exactly `Status: WIP` after the rename and byte for byte from then on,
// while the note's select editor offers the options Settings left, and a deleted definition stays
// deleted after a restart.
import { readFileSync } from 'node:fs'

import { openNoteByHandle, type NoteHandle } from '../../harness/note-sync-helpers'
import { vaultOpen } from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { indexedBaseline, seedVaultFile } from '../../harness/seeded-note'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { sleep } from '../../harness/wait'

const STATUS = 'Status'
/** A second definition Delete must leave alone; after the restart it shows Settings has loaded. */
const STAGE = 'Stage'
const NOTE_TEXT = (body: string, status = 'Draft') => `---\nStatus: ${status}\n---\n${body}\n`

interface Option {
  value: string
  color: string
}

interface DefinitionView {
  name: string
  type: string
  options: string | null
}

interface SeededNote {
  handle: NoteHandle
  path: string
  /** The file's bytes as latin1, one char per byte, so equal text means equal bytes. */
  bytes: string
}

const readBytes = (path: string) => readFileSync(path, 'latin1')

/** The options of `name`'s definition, or null when there is no definition. */
async function optionsOf(page: Page, name: string): Promise<Option[] | null> {
  const definitions = await invoke<DefinitionView[]>(page, 'notes_get_property_definitions')
  const definition = definitions.find((d) => d.name === name)
  if (!definition) return null
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a select definition's `options` is the JSON of its option list (PropertyDefinitionView)
  const options = JSON.parse(definition.options ?? '[]') as Option[]
  return options.map(({ value, color }) => ({ value, color }))
}

async function expectOptions(page: Page, expected: Option[] | null): Promise<void> {
  await expect.poll(() => optionsOf(page, STATUS), { timeout: 15_000 }).toEqual(expected)
}

/**
 * Both note files still hold the bytes they had before any Settings action. A rewrite the action
 * set off could land after the definition did, so the files are read for a while.
 */
async function expectNotesUntouched(notes: SeededNote[]): Promise<void> {
  for (let read = 0; read < 8; read++) {
    for (const note of notes) {
      expect(readBytes(note.path)).toBe(note.bytes)
    }
    await sleep(250)
  }
}

/**
 * The options the note's select editor offers. The editor reads the definitions when it mounts,
 * so the page is reloaded and the note opened fresh.
 */
async function noteOffers(
  page: Page,
  note: NoteHandle,
  value: string,
  expected: string[]
): Promise<void> {
  await page.reload()
  await vaultOpen(page)
  await openNoteByHandle(page, note)
  const properties = page.getByRole('list', { name: 'Properties list' }).first()
  // The value the file holds.
  await expect(properties).toContainText(value)
  await properties.locator('[aria-haspopup]').first().click()
  const picker = page.locator('[data-slot="picker-content"]').first()
  await expect(picker).toBeVisible()
  await expect
    .poll(() => picker.locator('[data-slot="picker-item"]').allTextContents(), { timeout: 15_000 })
    .toEqual(expected)
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
}

async function openPropertiesSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Tags & Properties', exact: true }).click()
}

/** The Settings row of a definition: its name, then its type label (`StatusSelect3 options…`). */
function definitionRow(page: Page, name: string, type = 'Select'): Locator {
  return page
    .locator('[class~="group"][class~="min-h-11"]')
    .filter({ hasText: new RegExp(`^${name}${type}`) })
}

function optionRow(page: Page, value: string): Locator {
  return page.locator('[class~="group/option"]').filter({ hasText: value }).first()
}

/** Opens Settings at the Status definition, expanded to its options. */
async function expandStatus(page: Page): Promise<void> {
  await openPropertiesSettings(page)
  const row = definitionRow(page, STATUS).first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  await expect(optionRow(page, 'Done')).toBeVisible()
}

async function seedNote(page: Page, vault: string, title: string): Promise<SeededNote> {
  const path = seedVaultFile(vault, title, NOTE_TEXT(`${title} body.`))
  const { id } = await indexedBaseline(page, title, path)
  return { handle: { id, title }, path, bytes: readBytes(path) }
}

test('Settings renames an option in its notes, recolors and removes options and deletes the definition without writing a note', async ({
  app,
  page,
  testVaultPath
}) => {
  test.slow()
  await vaultOpen(page)
  await invoke(page, 'notes_create_property_definition', {
    input: {
      name: STATUS,
      type: 'select',
      options: [
        { value: 'Draft', color: 'sky' },
        { value: 'Review', color: 'amber' },
        { value: 'Done', color: 'emerald' }
      ]
    }
  })
  await invoke(page, 'notes_create_property_definition', {
    input: { name: STAGE, type: 'select', options: [{ value: 'Early', color: 'sage' }] }
  })

  // The definition comes first, so the index types the notes' `Status` as the select and learns
  // nothing for it.
  const notes = [
    await seedNote(page, testVaultPath, 'Settings Draft One'),
    await seedNote(page, testVaultPath, 'Settings Draft Two')
  ]
  const [first] = notes
  await noteOffers(page, first.handle, 'Draft', ['Draft', 'Review', 'Done'])
  // The baseline is the bytes the app settled on once it indexed the notes; opening one wrote
  // nothing.
  for (const note of notes) expect(note.bytes).toContain('Status: Draft\n')
  await expectNotesUntouched(notes)

  // Rename Draft to WIP.
  await expandStatus(page)
  await optionRow(page, 'Draft').hover()
  await optionRow(page, 'Draft').locator('button[title="Rename"]').click()
  const nameInput = page.locator('[class~="group/option"] input').first()
  await expect(nameInput).toBeFocused()
  await nameInput.fill('WIP')
  await nameInput.press('Enter')
  await expectOptions(page, [
    { value: 'WIP', color: 'sky' },
    { value: 'Review', color: 'amber' },
    { value: 'Done', color: 'emerald' }
  ])
  // The rename rewrites the one value in place and keeps every other byte; that is the new
  // baseline.
  for (const note of notes) {
    await expect
      .poll(() => readBytes(note.path), { timeout: 30_000 })
      .toBe(NOTE_TEXT(`${note.handle.title} body.`, 'WIP'))
    note.bytes = readBytes(note.path)
  }
  await expectNotesUntouched(notes)
  await noteOffers(page, first.handle, 'WIP', ['WIP', 'Review', 'Done'])

  // Recolor WIP.
  await expandStatus(page)
  await optionRow(page, 'WIP').locator('button[aria-label="Change color"]').click()
  const colors = page.getByRole('dialog').filter({ hasText: 'Change color for "WIP"' })
  await colors.getByRole('button', { name: 'violet', exact: true }).click()
  await expect(colors).toBeHidden()
  await expectOptions(page, [
    { value: 'WIP', color: 'violet' },
    { value: 'Review', color: 'amber' },
    { value: 'Done', color: 'emerald' }
  ])
  await expectNotesUntouched(notes)
  await noteOffers(page, first.handle, 'WIP', ['WIP', 'Review', 'Done'])

  // Remove Review.
  await expandStatus(page)
  await optionRow(page, 'Review').hover()
  await optionRow(page, 'Review').locator('button[title="Remove"]').click()
  await expectOptions(page, [
    { value: 'WIP', color: 'violet' },
    { value: 'Done', color: 'emerald' }
  ])
  await expectNotesUntouched(notes)
  await noteOffers(page, first.handle, 'WIP', ['WIP', 'Done'])

  // Delete the definition.
  await openPropertiesSettings(page)
  const statusRow = definitionRow(page, STATUS).first()
  await expect(statusRow).toBeVisible({ timeout: 30_000 })
  await statusRow.hover()
  await page.getByRole('button', { name: `Actions for ${STATUS}`, exact: true }).click()
  await page.getByRole('menuitem', { name: 'Delete property', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expectOptions(page, null)
  await expect(definitionRow(page, STATUS)).toHaveCount(0)
  await expectNotesUntouched(notes)

  // A restart reads every note again: the deleted definition stays deleted, Status is not learned
  // back as text, and Stage is untouched.
  await restart(app)
  await vaultOpen(page)
  await openPropertiesSettings(page)
  await expect(definitionRow(page, STAGE).first()).toBeVisible({ timeout: 30_000 })
  await expect(definitionRow(page, STATUS, '[A-Z]')).toHaveCount(0)
  expect(await optionsOf(page, STATUS)).toBeNull()
  expect(await optionsOf(page, STAGE)).toEqual([{ value: 'Early', color: 'sage' }])
  await expectNotesUntouched(notes)
})
