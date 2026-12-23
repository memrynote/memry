// Settings through the real commands (Electron `tests/e2e/settings-persistence.e2e.ts`): a write
// lands in core, the AI group reads back what was written, the synced field gets a per-path clock, and theme and language are applied from the startup state before first paint after a
// restart.
import { test, expect } from '../../harness/test'
import { invokeTest } from '../../harness/invoke-test'
import { restart } from '../../harness/tauri-lifecycle'
import { appReady } from '../../harness/app-ready'
import { invoke } from '../../harness/vault-commands'

test('settings groups persist and a synced field gets a per-path clock', async ({ app, page }) => {
  await appReady(page)
  await page.evaluate(async () => {
    const { invoke: invokeCommand } = window.__TAURI__.core
    await Promise.all([
      invokeCommand('settings_set_group', {
        group: 'general',
        patch: { theme: 'dark', clockFormat: '24h' }
      }),
      invokeCommand('settings_set_group', { group: 'editor', patch: { width: 'full' } }),
      invokeCommand('settings_set_group', {
        group: 'tabs',
        patch: { restoreSessionOnStart: true, tabCloseButton: 'always' }
      }),
      invokeCommand('settings_set_group', { group: 'journal', patch: { showSchedule: false } }),
      // AI is on by default, so write the opposite.
      invokeCommand('settings_set_ai', { patch: { enabled: false, imageEmbeddings: false } })
    ])
  })

  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'general' })).toMatchObject({
    theme: 'dark',
    clockFormat: '24h'
  })
  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'editor' })).toMatchObject({
    width: 'full'
  })
  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'tabs' })).toMatchObject({
    restoreSessionOnStart: true,
    tabCloseButton: 'always'
  })
  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'journal' })).toMatchObject({
    showSchedule: false
  })
  expect(await invoke<unknown>(page, 'settings_get_ai')).toMatchObject({
    enabled: false,
    imageEmbeddings: false
  })

  // `general.theme` syncs and `tabs.*` is device-local, so only the first has a clock row.
  const clocks = await invokeTest<{ path: string }[]>(app, 'e2e_debug_query', {
    sql: 'SELECT path FROM settings_field_clocks'
  })
  const paths = clocks.map((row) => row.path)
  expect(paths).toContain('general.theme')
  expect(paths.some((path) => path.startsWith('tabs.'))).toBe(false)
})

test('a rejected value leaves the group as it was', async ({ page }) => {
  await appReady(page)
  const before = await invoke(page, 'settings_get_group', { group: 'general' })
  const rejection = await page.evaluate(() =>
    window.__TAURI__.core
      .invoke('settings_set_group', {
        group: 'general',
        patch: { zoomFactor: 99 }
      })
      .then(
        () => null,
        (error: unknown) => error
      )
  )
  expect(rejection).toMatchObject({ code: 'settings_invalid_value' })
  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'general' })).toEqual(before)
})

test('theme and language are applied from the startup state after a restart', async ({
  app,
  page
}) => {
  await appReady(page)
  await invoke(page, 'settings_set_group', { group: 'general', patch: { theme: 'dark' } })
  await invoke(page, 'locale_set', { locale: 'ar' })

  await restart(app)

  const readDocument = () =>
    page.evaluate(() => ({
      startup: window.__MEMRY_STARTUP__,
      dark: document.documentElement.classList.contains('dark'),
      dir: document.documentElement.dir,
      lang: document.documentElement.lang
    }))
  await expect.poll(readDocument, { timeout: 30_000 }).toMatchObject({
    startup: { theme: 'dark', locale: 'ar', direction: 'rtl' },
    dark: true,
    dir: 'rtl',
    lang: 'ar'
  })
})
