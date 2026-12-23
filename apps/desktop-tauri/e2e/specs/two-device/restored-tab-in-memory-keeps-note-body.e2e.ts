import { expect, test } from '../../fixtures/sync-auth-fixtures'
import {
  syncAndWait,
  syncBothAndWait,
  waitForCrdtQueueIdle,
  waitForSyncOnline
} from '../../harness/network-control'
import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { createNote } from '../../harness/notes'
import { appendAtEnd, expectRestoredNote } from '../../harness/restored-note'
import { restart } from '../../harness/tauri-lifecycle'

test('a restored tab keeps its comment and local edit when a peer edited during quit', async ({
  app,
  page,
  testVaultPath,
  appB,
  pageB,
  vaultPathB,
  bootstrappedSyncPair: _bootstrappedSyncPair
}) => {
  test.setTimeout(300_000)
  const author = { app, page, testVaultPath }
  const peer = { app: appB, page: pageB, testVaultPath: vaultPathB }
  const target = 'review anchor phrase'
  const marked = `{==${target}==}{>>id=restart-anchor;type=comment | Check this claim.<<}`
  const body = Array.from({ length: 6 }, (_, i) => {
    const words = Array.from({ length: 55 }, (_word, j) => `word${i}x${j}`)
    if (i === 2) words.splice(20, 0, target)
    return words.join(' ')
  }).join('\n\n')
  const markdown = body.replace(target, marked)
  await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
  const note = await createNote(page, { title: `Comment restart ${Date.now()}`, content: markdown })
  await openNoteByHandle(page, note)
  const anchor = page.locator('[data-critic-mark-kind="comment"]')
  await expect(anchor).toHaveText(target)
  await waitForCrdtQueueIdle(app)
  await syncBothAndWait(page, pageB)
  await openNoteByHandle(pageB, note)
  await expectRestoredNote(peer, note, body, markdown)

  await restart(app)
  await expectRestoredNote(author, note, body, markdown)
  await expect(anchor).toHaveText(target)
  const local = ' Added after restore.'
  await appendAtEnd(page, local)
  await waitForSyncOnline(page)
  await expectRestoredNote(author, note, body + local, markdown + local)
  await waitForCrdtQueueIdle(app)
  await syncBothAndWait(page, pageB, 60_000)
  await expectRestoredNote(peer, note, body + local, markdown + local)

  const remote = ' Added while the other app was closed.'
  await restart(app, async () => {
    await appendAtEnd(pageB, remote)
    await expectRestoredNote(peer, note, body + local + remote, markdown + local + remote)
    await waitForCrdtQueueIdle(appB)
    await syncAndWait(pageB)
  })
  await waitForSyncOnline(page)
  await syncBothAndWait(page, pageB, 60_000)
  await expectRestoredNote(author, note, body + local + remote, markdown + local + remote)
  await expect(anchor).toHaveText(target)
  await expectRestoredNote(peer, note, body + local + remote, markdown + local + remote)
})
