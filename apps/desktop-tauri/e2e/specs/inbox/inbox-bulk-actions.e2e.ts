// Electron's `inbox-bulk-actions.e2e.ts` (Step 27, #3544): its `window.api.inbox.*` calls are the
// `inbox_*` commands they reach, the image capture over the raw body `captureImage` sends.
import { PNG_BYTES } from '../../harness/attachments'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { test } from '../tasks/task-specs'
import type { BulkResponse, CaptureResponse, InboxItem } from './inbox-specs'

/** `window.api.inbox.captureImage`: the image is the request body, the rest its metadata. */
function captureImage(page: Page, meta: Record<string, unknown>): Promise<CaptureResponse> {
  return page.evaluate(
    ([base64, metadata]: [string, Record<string, unknown>]) => {
      const binary = atob(base64)
      const body = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) body[i] = binary.charCodeAt(i)
      return window.__TAURI__.core.invoke('inbox_capture_image', body, {
        headers: { 'x-memry-meta': JSON.stringify(metadata) }
      }) as Promise<CaptureResponse>
    },
    [Buffer.from(PNG_BYTES).toString('base64'), meta] as [string, Record<string, unknown>]
  )
}

const captureText = (page: Page, input: Record<string, unknown>) =>
  invoke<CaptureResponse>(page, 'inbox_capture_text', { input })

test.describe('Inbox bulk actions E2E', () => {
  test('captures image and text items, bulk tags, archives, and restores inbox entries', async ({
    page
  }) => {
    const image = await captureImage(page, {
      filename: 'inbox-image.png',
      mimeType: 'image/png',
      tags: ['e2e-inbox'],
      source: 'api'
    })
    if (!image.success || !image.item) throw new Error(image.error ?? 'image capture failed')

    const first = await captureText(page, {
      title: 'E2E Inbox Bulk One',
      content: 'First bulk inbox item',
      tags: ['e2e-inbox'],
      force: true,
      source: 'api'
    })
    const second = await captureText(page, {
      title: 'E2E Inbox Bulk Two',
      content: 'Second bulk inbox item',
      tags: ['e2e-inbox'],
      force: true,
      source: 'api'
    })
    if (!first.success || !first.item || !second.success || !second.item) {
      throw new Error('text inbox capture failed')
    }

    const bulkTag = await invoke<BulkResponse>(page, 'inbox_bulk_tag', {
      input: { itemIds: [first.item.id, second.item.id], tags: ['bulk-e2e'] }
    })
    const bulkArchive = await invoke<BulkResponse>(page, 'inbox_bulk_archive', {
      input: { itemIds: [first.item.id, second.item.id, image.item.id] }
    })
    const archived = await invoke<{ items: InboxItem[] }>(page, 'inbox_list_archived', {
      input: { search: 'E2E Inbox', limit: 10 }
    })
    await invoke(page, 'inbox_unarchive', { id: first.item.id })
    const restored = await invoke<InboxItem | null>(page, 'inbox_get', { id: first.item.id })

    expect(image.item.id).toBeTruthy()
    expect(image.item.attachmentPath).toContain('attachments')
    expect(bulkTag).toMatchObject({ success: true, processedCount: 2, errors: [] })
    expect(bulkArchive).toMatchObject({ success: true, processedCount: 3, errors: [] })
    expect(archived.items.map((item) => item.id)).toContain(first.item.id)
    expect(restored?.archivedAt ?? null).toBeNull()
  })
})
