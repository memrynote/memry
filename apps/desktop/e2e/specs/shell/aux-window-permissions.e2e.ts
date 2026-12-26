// The sticky and its edge tab answer a web permission request through the app's handler, as the
// main window does. Electron sets one deny-by-default handler on the session every window uses
// (`electron-final:src/main/session-permissions.ts:108-121`); in Tauri each window installs it.
// Without it WebView2 shows its own prompt and WebKitGTK answers without the app's policy.
// Geolocation, which the app never uses, reaches the engine's permission request on every
// platform whatever devices the machine has, and the handler denies it. Off macOS the handler
// logs each denial (`shell/permissions.rs`), which tells its answer from the engine's own.
// Main asks first and every window shares one profile: had WebView2 saved main's answer there, the
// aux windows would get it without the handler (WebView2 158 raises no event for a saved answer).

import { invokeTest } from '../../harness/invoke-test'
import type { TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil, readMainLog } from '../../harness/wait'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

interface AppWindow {
  label: string
  visible: boolean
}

const DENIED = 'denied a web permission request'
const handlerLogs = process.platform !== 'darwin'

async function until(app: App, label: string): Promise<void> {
  const shown = await pollUntil(
    async () =>
      (await invokeTest<AppWindow[]>(app, 'e2e_windows')).some(
        (w) => w.label === label && w.visible
      ) || undefined,
    { timeoutMs: 30_000, intervalMs: 100 }
  )
  expect(shown).toBe(true)
}

function denials(app: App): number {
  return readMainLog(app.dirs.logDir).split(DENIED).length - 1
}

async function geolocationAnswer(app: App, label: string): Promise<string> {
  await (app.executor as unknown as WindowSwitcher).switchToWindow(label)
  const answer = (await app.executor.executeAsync(
    `const done = arguments[arguments.length - 1]
     if (!navigator.geolocation) {
       done('no geolocation')
     } else {
       navigator.geolocation.getCurrentPosition(
         () => done('granted'),
         (error) => done('error ' + error.code)
       )
     }`
  )) as string
  await (app.executor as unknown as WindowSwitcher).switchToWindow('main')
  return answer
}

// PERMISSION_DENIED is code 1.
async function expectDenied(app: App, label: string): Promise<void> {
  const before = denials(app)
  expect(await geolocationAnswer(app, label)).toBe('error 1')
  if (handlerLogs) {
    const logged = await pollUntil(() => denials(app) > before || undefined, {
      timeoutMs: 15_000,
      intervalMs: 100
    })
    expect(logged).toBe(true)
  }
}

test('the sticky and its edge tab deny a web permission as main does', async ({ app, page }) => {
  await expectDenied(app, 'main')

  await invoke(page, 'sticky_save_draft', { input: { id: null, content: 'Draft', kind: 'note' } })
  await until(app, 'sticky-tab')
  await expectDenied(app, 'sticky-tab')

  await invokeTest(app, 'e2e_open_sticky', { unfold: false, draftId: null })
  await until(app, 'sticky')
  await expectDenied(app, 'sticky')
})
