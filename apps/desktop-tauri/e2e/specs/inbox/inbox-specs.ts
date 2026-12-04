// What the inbox specs of Step 27 (#3544) share: the Inbox view the `beforeEach` of Electron's
// `inbox.e2e.ts` opened, and the inbox commands its `window.api.inbox.*` calls reach.
import { SELECTORS, navigateTo } from '../../harness/app-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { test as base } from '../../harness/test'
import { ready } from '../tasks/task-specs'

/** Each case starts on the Inbox view of a ready app, as Electron's `beforeEach` did. */
export const testOnInboxView = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await ready(page)
    await navigateTo(page, 'inbox')
    await page.locator(SELECTORS.captureInput).first().waitFor({ state: 'visible' })
    await use(page)
  }
})

export interface InboxItem {
  id: string
  title: string
  content: string | null
  attachmentPath?: string | null
  archivedAt?: string | null
}

export interface CaptureResponse {
  success: boolean
  item: InboxItem | null
  error?: string | null
}

export interface BulkResponse {
  success: boolean
  processedCount: number
  errors: unknown[]
}
