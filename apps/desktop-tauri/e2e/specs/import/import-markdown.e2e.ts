// A markdown folder imported as a user imports one (Step 32, #3549): Settings › Import ›
// Markdown, "Choose folder…" (`import_pick_files`, answered by the dialog queue), then
// "Start import" (`import_start`). Electron has no import e2e; the folder test asserts what
// Electron's `markdown-importer.test.ts` asserts on its `sample` fixture (written here inline),
// read from the vault on disk, plus the dialog's summary and the note in the index. The cancel
// test stops a large run from the dialog's Cancel button and checks the run kept what it wrote.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invokeTest } from '../../harness/invoke-test'
import { getNoteByPath, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { removeDir } from '../../harness/remove-dir'
import { test, expect } from '../../harness/test'

// A 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

// `apps/desktop/src/main/import/markdown/__fixtures__/sample`.
const ROOT_NOTE = `---
title: Root Note
tags:
  - work
  - home
status: done
---

This is the root note body.

A [[wikilink]] is preserved.

![Image](image.png)
`

const NESTED_NOTE = `# Nested Note

This note lives in a subdirectory.

Some content here with a [link](../root-note.md) that is relative but not an asset we track.
`

const MANY = 1000

/** A fresh source folder holding `files`, in a parent the caller removes. */
function sourceFolder(files: Record<string, string | Buffer>): { parent: string; folder: string } {
  const parent = mkdtempSync(join(tmpdir(), 'memry-e2e-import-'))
  const folder = join(parent, 'sample')
  for (const [relative, data] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, relative)), { recursive: true })
    writeFileSync(join(folder, relative), data)
  }
  return { parent, folder }
}

/** The `.md` files below `dir`. */
function markdownFiles(dir: string): number {
  if (!existsSync(dir)) return 0
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.md')
  ).length
}

/** Opens Settings › Import › Markdown and picks `folder` through "Choose folder…". */
async function pickFolder(app: TauriApp, page: Page, folder: string): Promise<void> {
  await vaultOpen(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await page.getByTestId('import-source-markdown').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Import from Markdown')).toBeVisible()
  await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFolder', paths: [folder] })
  await dialog.getByRole('button', { name: 'Choose folder…', exact: true }).click()
  await expect(dialog.getByText('1 file selected')).toBeVisible()
}

test('imports a markdown folder into Markdown/, with tags, properties and its attachment', async ({
  app,
  page,
  testVaultPath
}) => {
  const { parent, folder } = sourceFolder({
    'root-note.md': ROOT_NOTE,
    'work/nested-note.md': NESTED_NOTE,
    'image.png': PNG
  })
  try {
    await pickFolder(app, page, folder)
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Start import', exact: true }).click()

    await expect(dialog.getByText('Import complete')).toBeVisible()
    await expect(dialog.getByText('2 items imported')).toBeVisible()
    await expect(dialog.getByText('1 attachment copied')).toBeVisible()
    await expect(dialog.getByText(/failed$/)).toHaveCount(0)

    const rootNote = join(testVaultPath, 'Markdown', 'Root Note.md')
    expect(existsSync(rootNote)).toBe(true)
    const rootContent = readFileSync(rootNote, 'utf8')
    for (const kept of ['work', 'home', 'status', 'done', '[[wikilink]]', 'memry-file://']) {
      expect(rootContent).toContain(kept)
    }
    expect(rootContent).not.toContain('](image.png)')
    expect(existsSync(join(testVaultPath, 'Markdown', 'work', 'nested-note.md'))).toBe(true)

    await expect
      .poll(async () => (await getNoteByPath(page, 'Markdown/Root Note.md'))?.title ?? null)
      .toBe('Root Note')
    await expect
      .poll(async () => (await getNoteByPath(page, 'Markdown/work/nested-note.md')) !== null)
      .toBe(true)

    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    removeDir(parent)
  }
})

test('Cancel stops the run between notes and keeps the notes it wrote', async ({
  app,
  page,
  testVaultPath
}) => {
  const files: Record<string, string> = {}
  for (let index = 0; index < MANY; index += 1) {
    files[`note-${String(index).padStart(4, '0')}.md`] = `Note ${index}\n`
  }
  const { parent, folder } = sourceFolder(files)
  try {
    await pickFolder(app, page, folder)
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Start import', exact: true }).click()

    // Progress reaches the dialog while the run is in flight.
    await expect(dialog.getByText(new RegExp(`^[1-9]\\d* of ${MANY}$`))).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

    await expect(dialog.getByText('Import complete')).toBeVisible()
    const line = await dialog.getByText(/items? imported$/).innerText()
    const imported = Number(line.match(/^(\d+)/)?.[1])
    expect(imported).toBeGreaterThan(0)
    expect(imported).toBeLessThan(MANY)
    expect(markdownFiles(join(testVaultPath, 'Markdown'))).toBe(imported)
  } finally {
    removeDir(parent)
  }
})
