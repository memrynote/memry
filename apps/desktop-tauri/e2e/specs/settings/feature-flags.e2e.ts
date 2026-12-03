// Settings > Modules turns a module off and on (`pages/settings/features-section.tsx`, the
// `features` settings group): the module's icon leaves the app rail (`app-sidebar.tsx`
// `visibleNav`, Home exempt), a tab of the module is not restored at the next launch
// (`contexts/tabs/persistence/hooks.ts` passes the flags to `deserializeTabState`), a pinned
// one included, and the switch keeps its state across a restart. Electron has no e2e for it;
// the same wiring is `apps/desktop/src/renderer/src/components/app-sidebar.tsx:221` and
// `pages/settings/features-section.tsx:28`.
import { SELECTORS, setOpenPagesInNewTab, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

type Module = 'inbox' | 'journal' | 'tasks'

const TITLES: Record<Module, string> = { inbox: 'Inbox', journal: 'Journal', tasks: 'Tasks' }

const railButton = (page: Page, name: Module | 'home') =>
  page.locator(`[data-testid="rail-${name}"]`)
const activeTab = (page: Page) => page.locator(SELECTORS.activeTab).first()
const tabWithId = (page: Page, id: string) => page.locator(`${SELECTORS.tab}[data-tab-id="${id}"]`)
const featureSwitch = (page: Page, name: Module | 'home') =>
  page.getByRole('switch', { name: name === 'home' ? 'Home' : TITLES[name], exact: true })

async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

/**
 * The types of the tabs the next launch restores. A page click reuses the active tab by default
 * (#1644), so the cases turn that off first: each module keeps a tab of its own.
 */
const storedTabTypes = async (page: Page): Promise<string[]> =>
  (await storedTabs(page)).split('\n').flatMap((raw) => {
    if (!raw) return []
    const state = JSON.parse(raw) as { tabGroups: Record<string, { tabs: { type: string }[] }> }
    return Object.values(state.tabGroups).flatMap((group) => group.tabs.map((tab) => tab.type))
  })

/** Opens a module from the app rail and hands back its tab's id. */
async function openModule(page: Page, name: Module): Promise<string> {
  await railButton(page, name).click()
  await expect(activeTab(page)).toContainText(TITLES[name], { timeout: 10_000 })
  const id = await activeTab(page).getAttribute('data-tab-id')
  expect(id).toBeTruthy()
  return id as string
}

/** Settings > Modules, as a user opens it from the rail. */
async function openModulesSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByTestId('settings-view')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Modules', exact: true }).click()
  await expect(featureSwitch(page, 'home')).toBeVisible({ timeout: 10_000 })
}

async function setModule(page: Page, name: Module, on: boolean): Promise<void> {
  const toggle = featureSwitch(page, name)
  await expect(toggle).toHaveAttribute('aria-checked', String(!on))
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', String(on))
}

const storedFlags = (page: Page) =>
  invoke<Record<string, boolean>>(page, 'settings_get_group', { group: 'features' })

/** The tab state the next launch restores, as the webview store holds it. */
const storedTabs = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const found: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith('memry_tab_state:')) found.push(localStorage.getItem(key) ?? '')
    }
    return found.join('\n')
  })

/** Waits until the stored tab state holds every tab id in `ids`. */
async function tabsStored(page: Page, ids: string[]): Promise<void> {
  await expect
    .poll(async () => {
      const stored = await storedTabs(page)
      return ids.every((id) => stored.includes(`"${id}"`))
    })
    .toBe(true)
}

/** Each module is checked with another module's tab open beside it, which must come back. */
const CASES: [Module, Module][] = [
  ['tasks', 'inbox'],
  ['journal', 'tasks'],
  ['inbox', 'journal']
]

for (const [module, other] of CASES) {
  test(`${TITLES[module]} off leaves the rail, drops its tab at restart and comes back on`, async ({
    app,
    page
  }) => {
    test.slow()
    await ready(page)
    await setOpenPagesInNewTab(page, true)
    const otherTab = await openModule(page, other)
    const moduleTab = await openModule(page, module)
    expect(moduleTab).not.toBe(otherTab)
    await tabsStored(page, [otherTab, moduleTab])

    await openModulesSettings(page)
    await setModule(page, module, false)
    await expect(railButton(page, module)).toHaveCount(0)
    await expect(railButton(page, 'home')).toBeVisible()
    await expect(railButton(page, other)).toBeVisible()
    expect(await storedFlags(page)).toMatchObject({ [module]: false, home: true })
    // Turning the module off closes none of its tabs; the next launch leaves them out.
    expect(await storedTabs(page)).toContain(`"${moduleTab}"`)

    // Leaving Settings through the rail, as a user does, before the app quits.
    await railButton(page, other).click()
    await expect(page.getByTestId('settings-view')).toHaveCount(0)
    await expect(activeTab(page)).toContainText(TITLES[other])
    const types = await storedTabTypes(page)
    expect(types).toContain(module)
    expect(types).toContain(other)

    await restart(app)
    await ready(page)
    await expect(tabWithId(page, otherTab)).toHaveCount(1, { timeout: 30_000 })
    await expect(tabWithId(page, moduleTab)).toHaveCount(0)
    await expect(railButton(page, module)).toHaveCount(0)
    await expect(railButton(page, 'home')).toBeVisible()
    expect(await storedFlags(page)).toMatchObject({ [module]: false, home: true })

    await openModulesSettings(page)
    await expect(featureSwitch(page, 'home')).toHaveAttribute('aria-checked', 'true')
    await setModule(page, module, true)
    await expect(railButton(page, module)).toBeVisible()
    expect(await storedFlags(page)).toMatchObject({ [module]: true })
  })
}

test('a pinned Journal tab is not brought back once Journal is off', async ({ app, page }) => {
  test.slow()
  await ready(page)
  await setOpenPagesInNewTab(page, true)
  const tabMenu = async (id: string): Promise<void> => {
    await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection: 'pin' })
    await tabWithId(page, id).click({ button: 'right' })
    await expect(
      page.locator(`${SELECTORS.tab}[data-tab-id="${id}"][data-pinned="true"]`)
    ).toHaveCount(1, { timeout: 10_000 })
  }
  // A pinned Inbox tab beside it shows the pinned tabs are restored at all.
  const inbox = await openModule(page, 'inbox')
  await tabMenu(inbox)
  const journal = await openModule(page, 'journal')
  await tabMenu(journal)
  await expect
    .poll(async () => (await storedTabs(page)).match(/"isPinned":true/g)?.length ?? 0)
    .toBe(2)

  await openModulesSettings(page)
  await setModule(page, 'journal', false)
  await expect(railButton(page, 'journal')).toHaveCount(0)
  await railButton(page, 'inbox').click()
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
  expect(await storedTabs(page)).toContain(`"${journal}"`)

  await restart(app)
  await ready(page)
  await expect(
    page.locator(`${SELECTORS.tab}[data-tab-id="${inbox}"][data-pinned="true"]`)
  ).toHaveCount(1, { timeout: 30_000 })
  await expect(tabWithId(page, journal)).toHaveCount(0)
  await expect(railButton(page, 'journal')).toHaveCount(0)
  expect(await storedFlags(page)).toMatchObject({ journal: false, home: true })
})
