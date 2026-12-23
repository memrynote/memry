import { createNoteWithBody, getNoteFileBodyById } from '../../harness/note-sync-helpers'
import { vaultOpen } from '../../harness/notes'
import { appendAtEnd, expectRestoredNote } from '../../harness/restored-note'
import { restart } from '../../harness/tauri-lifecycle'
import { expect, test } from '../../harness/test'

// Tauri has no late-opening store process. Keep the local-only three-launch contract.
test('a restored local note retains both a saved edit and the last edit before quit', async ({
  app,
  page,
  testVaultPath
}) => {
  test.slow()
  const device = { app, page, testVaultPath }
  await vaultOpen(page)
  const initial = 'Original local paragraph.'
  const note = await createNoteWithBody(page, `Local restart ${Date.now()}`, initial)
  await restart(app)
  await expectRestoredNote(device, note, initial)

  const saved = ' Saved after restore.'
  const last = ' Unsent at quit.'
  await appendAtEnd(page, saved)
  await expect.poll(() => getNoteFileBodyById(page, note.id)).toBe(initial + saved)
  await appendAtEnd(page, last)
  await restart(app)
  await expectRestoredNote(device, note, initial + saved + last)
})
