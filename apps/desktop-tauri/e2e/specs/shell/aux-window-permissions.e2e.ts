// The sticky and its edge tab answer a web permission request as the main window does. Electron
// sets one deny-by-default handler on the session every window uses
// (`apps/desktop/src/main/session-permissions.ts:108-121`); in Tauri each window installs it. Without
// it WebView2 shows its own prompt, WebKitGTK has no `getUserMedia`, and WKWebView asks for the
// camera.

import { invokeTest } from '../../harness/invoke-test'
import type { TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

interface AppWindow {
  label: string
  visible: boolean
}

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

// The camera, which the app never uses: the outcome is the engine's answer, never a grant.
async function cameraAnswer(app: App, label: string): Promise<string> {
  await (app.executor as unknown as WindowSwitcher).switchToWindow(label)
  const answer = (await app.executor.executeAsync(
    `const done = arguments[arguments.length - 1]
     const media = navigator.mediaDevices
     if (!media?.getUserMedia) {
       done('no getUserMedia')
     } else {
       media.getUserMedia({ video: true }).then(
         (stream) => {
           stream.getTracks().forEach((track) => track.stop())
           done('granted')
         },
         (error) => done(String(error?.name))
       )
     }`
  )) as string
  await (app.executor as unknown as WindowSwitcher).switchToWindow('main')
  return answer
}

test('the sticky and its edge tab answer a camera request as main does', async ({ app, page }) => {
  const main = await cameraAnswer(app, 'main')
  expect(main).not.toBe('granted')
  expect(main).not.toBe('no getUserMedia')

  await invoke(page, 'sticky_save_draft', { input: { id: null, content: 'Draft', kind: 'note' } })
  await until(app, 'sticky-tab')
  expect(await cameraAnswer(app, 'sticky-tab')).toBe(main)

  await invokeTest(app, 'e2e_open_sticky', { unfold: false, draftId: null })
  await until(app, 'sticky')
  expect(await cameraAnswer(app, 'sticky')).toBe(main)
})
