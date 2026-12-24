import { expect } from './pw-compat/expect'
import type { Locator } from './pw-compat/locator'
import type { Page } from './pw-compat/page'

/** The inbox detail panel while it shows an item. */
export const INBOX_PANEL = '[data-testid="inbox-detail-panel"][data-state="open"]'

/**
 * Opens the detail panel of inbox item `id` from its row on the showing inbox page, and waits for
 * the panel's slide-in to end. The spring (`inbox-detail-panel.tsx`) moves the panel in on
 * animation frames, and motion writes `transform: none` only once it rests at x = 0. The click's
 * stability check (`pw-compat/in-page.mjs` `frame`) counts a 50 ms timeout as a frame, so that a
 * background window that paints no frames cannot hang it; on a runner that starves the frames it
 * then clicks a point the panel slides away from (Windows: the first click inside the panel
 * missed).
 */
export async function openInboxItem(page: Page, id: string): Promise<Locator> {
  await page.locator(`[data-item-id="${id}"]`).click({ timeout: 15_000 })
  const panel = page.locator(INBOX_PANEL)
  await expect(panel).toBeVisible()
  await expect
    .poll(() => panel.evaluate((el: HTMLElement) => getComputedStyle(el).transform))
    .toBe('none')
  return panel
}
