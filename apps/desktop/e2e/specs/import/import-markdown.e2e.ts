// A markdown folder imported as a user imports one (Step 32, #3549): Settings › Import ›
// Markdown, "Choose folder…" (`import_pick_files`, answered by the dialog queue), then
// "Start import" (`import_start`). Electron has no import e2e; the folder test asserts what
// Electron's `markdown-importer.test.ts` asserts on its `sample` fixture (written here inline),
// read from the vault on disk, plus the dialog's summary and the note in the index.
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

// `electron-final:src/main/import/markdown/__fixtures__/sample`.
const IMAGE_NAME = `${'領'.repeat(50)}extra.png`
const ROOT_NOTE = `---
title: Root Note
tags:
  - work
  - home
status: done
---

This is the root note body.

A [[wikilink]] is preserved.

![Image](${IMAGE_NAME})
`

const NESTED_NOTE = `# Nested Note

This note lives in a subdirectory.

Some content here with a [link](../root-note.md) that is relative but not an asset we track.
`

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

interface Progress {
  importId: string
  phase: string
  completed: number
  total: number
  done: boolean
  summary?: { imported: number }
}

/** Records every `import-progress-event` the renderer receives from now on. */
async function recordProgress(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: unknown[] = []
    ;(window as unknown as { __importProgress: unknown[] }).__importProgress = seen
    return (
      window as unknown as {
        __TAURI__: {
          event: { listen(name: string, cb: (e: { payload: unknown }) => void): Promise<unknown> }
        }
      }
    ).__TAURI__.event
      .listen('import-progress-event', (event) => seen.push(event.payload))
      .then(() => true)
  })
}

const progressEvents = (page: Page): Promise<Progress[]> =>
  page.evaluate(() => (window as unknown as { __importProgress: Progress[] }).__importProgress)

/** One run's events rise to a single final `done` snapshot that counts every file. */
function expectRisingToDone(events: Progress[]): Progress {
  expect(new Set(events.map((event) => event.importId)).size).toBe(1)
  expect(events.some((event) => event.total > 0)).toBe(true)
  const completed = events.map((event) => event.completed)
  expect(completed).toEqual(completed.toSorted((a, b) => a - b))
  expect(events.filter((event) => event.done)).toHaveLength(1)
  const last = events.at(-1) as Progress
  expect(last.done).toBe(true)
  return last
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
    [IMAGE_NAME]: PNG
  })
  try {
    await pickFolder(app, page, folder)
    await recordProgress(page)
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Start import', exact: true }).click()

    await expect(dialog.getByText('Import complete')).toBeVisible()
    await expect.poll(async () => (await progressEvents(page)).some((e) => e.done)).toBe(true)
    const last = expectRisingToDone(await progressEvents(page))
    expect(last).toMatchObject({ phase: 'done', completed: 2, total: 2 })
    expect(last.summary?.imported).toBe(2)
    await expect(dialog.getByText('2 items imported')).toBeVisible()
    await expect(dialog.getByText('1 attachment copied')).toBeVisible()
    await expect(dialog.getByText(/failed$/)).toHaveCount(0)

    const rootNote = join(testVaultPath, 'Markdown', 'Root Note.md')
    expect(existsSync(rootNote)).toBe(true)
    const rootContent = readFileSync(rootNote, 'utf8')
    for (const kept of ['work', 'home', 'status', 'done', '[[wikilink]]', 'memry-file://']) {
      expect(rootContent).toContain(kept)
    }
    expect(rootContent).not.toContain(`](${IMAGE_NAME})`)
    const link = /!\[[^\]]*\]\(memry-file:\/\/local(\/[^)]+)\)/.exec(rootContent)
    if (!link) throw new Error('Missing imported image link')
    const path = decodeURIComponent(link[1]).replace(/^\/([A-Za-z]:\/)/, '$1')
    expect(path).toMatch(/\/attachments\/[^/]+\/[a-z0-9]{6}-領{50}\.png$/)
    expect(readFileSync(path).equals(PNG)).toBe(true)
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

// Electron `runner.ts:66-147`: Cancel aborts the run, which returns what it imported so far
// and still ends on `done`.
test('shows the run’s progress and stops a large import on Cancel', async ({
  app,
  page,
  testVaultPath
}) => {
  test.slow()
  const TOTAL = 1500
  const body = 'A paragraph of imported text that gives the note some weight.\n\n'.repeat(20)
  const files: Record<string, string> = {}
  for (let i = 0; i < TOTAL; i++) files[`note-${i}.md`] = `# Note ${i}\n\n${body}`
  const { parent, folder } = sourceFolder(files)
  try {
    await pickFolder(app, page, folder)
    await recordProgress(page)
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Start import', exact: true }).click()

    // The dialog's bar and count follow the run (`import-dialog.tsx:253-266`).
    await expect(dialog.getByText(new RegExp(`^\\d+ of ${TOTAL}$`))).toBeVisible()
    await expect(dialog.locator('.bg-muted > .rounded-full')).toHaveCount(1)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

    await expect(dialog.getByText('Import complete')).toBeVisible({ timeout: 60_000 })
    await expect.poll(async () => (await progressEvents(page)).some((e) => e.done)).toBe(true)
    const last = expectRisingToDone(await progressEvents(page))
    expect(last.total).toBe(TOTAL)
    const imported = last.summary?.imported ?? -1
    expect(imported).toBeGreaterThanOrEqual(0)
    expect(imported).toBeLessThan(TOTAL)
    await expect(
      dialog.getByText(imported === 1 ? '1 item imported' : `${imported} items imported`)
    ).toBeVisible()
    const markdown = join(testVaultPath, 'Markdown')
    const written = existsSync(markdown)
      ? readdirSync(markdown).filter((name) => name.endsWith('.md')).length
      : 0
    expect(written).toBe(imported)
  } finally {
    removeDir(parent)
  }
})
