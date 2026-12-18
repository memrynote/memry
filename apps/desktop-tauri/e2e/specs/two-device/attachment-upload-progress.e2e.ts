import { signInDevice } from '../../fixtures/sync-auth-fixtures'
import { expect, test } from '../../fixtures/sync-proxy-fixtures'
import { serverChunks, uploadQueue } from '../../harness/attachment-sync'
import { seedNoteWithFileBlock } from '../../harness/attachments'
import { goOffline, goOnline, waitForSyncOffline } from '../../harness/network-control'

test('the mounted file block shows encrypting 100% while PUTs are held, then uploading 50% after the first ack', async ({
  app,
  page,
  syncBootstrap,
  syncProxy
}) => {
  test.setTimeout(300_000)
  await signInDevice(app, page, syncBootstrap.deviceA)
  await goOffline(app)
  await waitForSyncOffline(page)
  const name = 'progress.txt'
  await seedNoteWithFileBlock(page, 'Upload progress', {
    name,
    bytes: new Uint8Array(8 * 1024 * 1024 + 1).fill(65),
    mimeType: 'text/plain',
    rendered: '.file-attachment'
  })
  const block = page.locator('.file-attachment').filter({ hasText: name })
  await expect(block).toBeVisible()
  expect(await serverChunks(syncBootstrap)).toBe(0)

  // Hold both concurrent chunk PUTs first so we prove encryption 100% is labeled
  // distinctly from uploading, then release one PUT at a time.
  const firstPut = Promise.withResolvers<void>()
  const secondPut = Promise.withResolvers<void>()
  const chunk = (method: string, path: string): boolean =>
    method === 'PUT' && /^\/sync\/attachments\/upload\/[^/]+\/chunk\/\d+$/.test(path)
  syncProxy.injectFault({
    match: chunk,
    maxHits: 2,
    holdUntil: (hit) => (hit === 1 ? firstPut.promise : secondPut.promise)
  })
  try {
    await goOnline(app)
    await expect.poll(() => syncProxy.faultHits(), { timeout: 60_000 }).toBe(2)
    expect(await serverChunks(syncBootstrap)).toBe(0)
    await expect(block.getByText('Encrypting... 100%', { exact: true })).toBeVisible()
    await expect(block.getByText('Uploading... 50%')).toBeHidden()

    firstPut.resolve()
    await expect
      .poll(
        () =>
          syncProxy.records.some(
            ({ method, path, status }) => chunk(method, path) && status >= 200 && status < 300
          ),
        { timeout: 60_000 }
      )
      .toBe(true)
    await expect(block.getByText('Uploading... 50%', { exact: true })).toBeVisible()
    await expect(block.getByText('Encrypting... 100%')).toBeHidden()
  } finally {
    firstPut.resolve()
    secondPut.resolve()
  }

  await expect.poll(() => serverChunks(syncBootstrap), { timeout: 60_000 }).toBe(2)
  await expect.poll(() => uploadQueue(app), { timeout: 60_000 }).toHaveLength(0)
  await expect(block.getByText(/Verifying|Encrypting|Uploading|Failed/)).toBeHidden()
  await expect(block).toBeVisible()
})
