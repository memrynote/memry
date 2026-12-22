// The Settings pages render with the not-ported shim underneath the ported `window.api.settings`:
// a name the port lacks must reject, never throw, or the tab error boundary replaces the page.
// Pages and drill-ins: `pages/settings/settings-navigation.ts` and `pages/settings.tsx`
// (`SettingsNav`, `SettingsPageContent`). Electron opens only Account, Calendar, AI, Templates and
// Shortcuts (`apps/desktop/tests/e2e/session-context-settings-states.e2e.ts:182`).
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

interface PageCase {
  /** Settings nav item. */
  nav: string
  /** Drill-in button on the page (Modules > Configure <module>). */
  drillIn?: string
  /** Tab on the page (AI & Agents > Agents / Connect). */
  tab?: string
  /** Section headings the page renders. */
  headings: string[]
}

// Account, Calendar and the AI models tab are covered by the session-context port (#6281).
const CASES: PageCase[] = [
  { nav: 'General', headings: ['General'] },
  { nav: 'Appearance', headings: ['Appearance'] },
  { nav: 'Editor', headings: ['Editor', 'Templates'] },
  { nav: 'Modules', headings: ['Features'] },
  { nav: 'Modules', drillIn: 'Configure Journal', headings: ['Journal'] },
  { nav: 'Modules', drillIn: 'Configure Tasks', headings: ['Tasks'] },
  { nav: 'Modules', drillIn: 'Configure Inbox', headings: ['Inbox'] },
  // AI is on by default on Tauri, so the tabs render. Providers, On-device and Connect embed the
  // agent-providers, inline-ai, on-device/voice, agent-mcp and command-line sections.
  { nav: 'AI & Agents', tab: 'Providers', headings: ['AI Assistant', 'Permissions'] },
  { nav: 'AI & Agents', tab: 'On-device', headings: ['AI Assistant', 'On-device models'] },
  { nav: 'AI & Agents', tab: 'Connect', headings: ['AI Assistant', 'Agent MCP', 'Command Line'] },
  { nav: 'Tags & Properties', headings: ['Tags', 'Properties'] },
  { nav: 'Vault & Data', headings: ['Vault'] },
  { nav: 'Import', headings: ['Import'] }
]

async function openSettings(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => typeof window.api?.settings), { timeout: 30_000 })
    .toBe('object')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
}

test('Settings Shortcuts opens without the tab error boundary', async ({ page }) => {
  await openSettings(page)
  await page.getByRole('button', { name: 'Shortcuts', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Keyboard Shortcuts' })).toBeVisible()
  await expect(page.getByText('Something went wrong')).toHaveCount(0)
})

test('every Settings page and drill-in opens without the tab error boundary', async ({ page }) => {
  await openSettings(page)
  const nav = page.getByTestId('settings-nav')
  const content = page.getByTestId('settings-view')

  for (const { nav: item, drillIn, tab, headings } of CASES) {
    await nav.getByRole('button', { name: item, exact: true }).click()
    if (drillIn) await content.getByRole('button', { name: drillIn, exact: true }).click()
    if (tab) await content.getByRole('tab', { name: tab, exact: true }).click()
    for (const heading of headings) {
      await expect(content.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    }
    await expect(page.getByText('Something went wrong')).toHaveCount(0)
  }
})
