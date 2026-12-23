import { test, expect } from '../../harness/test'
import { invokeTest } from '../../harness/invoke-test'
import type { GlobalCaptureResult } from '../../../src/generated/bindings'
import { appReady } from '../../harness/app-ready'
import { invoke } from '../../harness/vault-commands'

interface ShortcutState {
  configured: string | null
  fallback: boolean
  presses: number
}

// Parallel runs share one keyboard: a chord no other spec or app binds. F9 is in every
// keymap (the F19 grab was refused under the Linux CI Xvfb) and Windows reserves only F12.
const BINDING = { key: 'F9', modifiers: { ctrl: true, alt: true, shift: true } }
const ACCELERATOR = 'Control+Alt+Shift+F9'

// Wayland has no global hotkeys; the unit tests cover that path.
test.skip(process.env.XDG_SESSION_TYPE === 'wayland', 'global hotkeys do not work on Wayland')

test('a saved binding is registered, replaces the fallback, and survives a read', async ({
  app,
  page
}) => {
  await appReady(page)
  const saved = await invoke<GlobalCaptureResult>(page, 'shortcut_set_global_capture', {
    binding: BINDING
  })
  expect(saved).toEqual({ status: 'registered', fallbackRegistered: false })

  const state = await invokeTest<ShortcutState>(app, 'e2e_global_shortcut_state')
  expect(state.configured).toBe(ACCELERATOR)
  expect(state.fallback).toBe(false)

  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'keyboard' })).toMatchObject({
    globalCapture: { key: 'F9' }
  })

  const cleared = await invoke<GlobalCaptureResult>(page, 'shortcut_set_global_capture', {
    binding: null
  })
  expect(cleared.status).toBe('unbound')
  expect((await invokeTest<ShortcutState>(app, 'e2e_global_shortcut_state')).configured).toBeNull()
})

test('a binding the OS cannot parse is refused and not saved', async ({ app, page }) => {
  await appReady(page)
  await invoke(page, 'shortcut_set_global_capture', { binding: BINDING })

  // The non-ASCII key macOS reports for an Option combination.
  const refused = await invoke<GlobalCaptureResult>(page, 'shortcut_set_global_capture', {
    binding: { key: 'å', modifiers: { alt: true } }
  })
  expect(refused.status).toBe('unsupported')

  expect(await invoke<unknown>(page, 'settings_get_group', { group: 'keyboard' })).toMatchObject({
    globalCapture: { key: 'F9' }
  })
  expect((await invokeTest<ShortcutState>(app, 'e2e_global_shortcut_state')).configured).toBe(
    ACCELERATOR
  )
})

test('a press reaches the registered open handler', async ({ app }) => {
  const before = (await invokeTest<ShortcutState>(app, 'e2e_global_shortcut_state')).presses
  await invokeTest(app, 'e2e_fire_global_capture')
  const after = (await invokeTest<ShortcutState>(app, 'e2e_global_shortcut_state')).presses
  expect(after).toBe(before + 1)
})
