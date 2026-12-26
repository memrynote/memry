// Opening a note turns each plain checkbox in it into a task, ported from Electron's
// `task-convert-keeps-inline.e2e.ts` (Step 21, #3538). The line the file keeps must be the line
// it had, plus `{task:<id>}`: a note that arrives from another device is converted on open, and
// whatever the conversion drops is dropped from the note on every device it syncs to.
//
// The note is seeded as bytes on disk, opened in the real editor, and the `.md` read back with
// `fs`, for the reason `obsidian-tasks-import.e2e.ts` gives: only `fs` reports the bytes the app
// actually wrote.
import * as fs from 'node:fs'

import { getNoteHandleByTitle } from '../../harness/note-sync-helpers'
import { openInEditor, seedVaultFile } from '../../harness/seeded-note'
import { expect } from '../../harness/test'
import { test } from './task-specs'

const LINE = '- [ ] **Dune: Part Two** — bumped because [[Dune (2021)]] was so good'

test('converting a checkbox on open keeps its bold text and wiki link', async ({
  page,
  testVaultPath
}) => {
  const title = `Watchlist ${Date.now()}`
  const absPath = seedVaultFile(testVaultPath, title, `${LINE}\n`)
  await getNoteHandleByTitle(page, title)

  await openInEditor(page, title)

  const stamped = (): string | undefined =>
    fs
      .readFileSync(absPath, 'utf8')
      .split('\n')
      .find((line) => line.includes('{task:'))
  await expect.poll(stamped, { timeout: 30_000 }).toBeTruthy()

  expect(stamped()?.replace(/ \{task:[^}]+\}$/, '')).toBe(LINE)
})
