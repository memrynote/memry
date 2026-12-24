import type * as Tauri from '@tauri-apps/api'
import { appReady } from '../../harness/app-ready'
import { test, expect } from '../../harness/test'

declare const __TAURI__: typeof Tauri

const DRAG_INTERACTIVE =
  '.no-drag, a, button, input, textarea, select, [role=button], [contenteditable]'

test('the main window can use app IPC but cannot create a native menu directly', async ({
  page
}) => {
  await appReady(page)
  expect(await page.evaluate(() => __TAURI__.window.getCurrentWindow().label)).toBe('main')

  // Menu.new sends plugin:menu|new with a real channel, without displaying a menu.
  const result = await page.evaluate(() =>
    __TAURI__.menu.Menu.new().then(
      () => 'allowed',
      (error: unknown) => String(error)
    )
  )
  expect(result).toMatch(/^(menu\.new not allowed\b|Command plugin:menu\|new not allowed by ACL$)/)
})

// Positive control for `core:window:allow-start-dragging` (`capabilities/main.json`) and
// `.drag-region` (`src-tauri/src/windows/scripts/drag-region.js`). `drag-region.js` swallows
// invoke rejections, so the test both dispatches a primary mousedown on a real title-bar
// `.drag-region` and invokes `startDragging()` directly to surface any ACL refusal.
test('the main window title-bar drag region can start native window dragging', async ({ page }) => {
  await appReady(page)

  const dispatched = await page.evaluate((interactiveSelector: string) => {
    const regions = Array.from(document.querySelectorAll('.drag-region'))
    const target = regions.find((el) => {
      if (el.closest(interactiveSelector)) return false
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).pointerEvents !== 'none'
    })
    if (!target) return false
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }))
    return true
  }, DRAG_INTERACTIVE)
  expect(dispatched).toBe(true)

  const dragResult = await page.evaluate(() =>
    __TAURI__.window
      .getCurrentWindow()
      .startDragging()
      .then(
        () => 'allowed',
        (error: unknown) => String(error)
      )
  )
  expect(dragResult).toBe('allowed')
})

// Positive control for `core:webview:allow-internal-toggle-devtools` (from `core:default`) and
// the debug-build F12 shortcut (`src-tauri/src/windows/scripts/dev-keys.js`). `build:e2e` is a
// debug build (`cfg(debug_assertions)`), so the command and key listener are both active.
test('a debug build lets the main window toggle the web inspector via IPC and F12', async ({
  page
}) => {
  await appReady(page)

  let openedByIpc = false
  try {
    const openResult = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('plugin:webview|internal_toggle_devtools').then(
        () => 'allowed',
        (error: unknown) => String(error)
      )
    )
    expect(openResult).toBe('allowed')
    openedByIpc = true

    const closeResult = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('plugin:webview|internal_toggle_devtools').then(
        () => 'allowed',
        (error: unknown) => String(error)
      )
    )
    expect(closeResult).toBe('allowed')
    openedByIpc = false
  } finally {
    if (openedByIpc) {
      await page.evaluate(() =>
        window.__TAURI_INTERNALS__
          .invoke('plugin:webview|internal_toggle_devtools')
          .catch(() => undefined)
      )
    }
  }

  await page.evaluate(() => {
    const w = window as unknown as {
      __memryDevKeyWarnings?: string[]
      __memryOrigWarn?: typeof console.warn
    }
    w.__memryDevKeyWarnings = []
    w.__memryOrigWarn = console.warn
    console.warn = (...args: unknown[]) => {
      w.__memryDevKeyWarnings?.push(args.map(String).join(' '))
      w.__memryOrigWarn?.apply(console, args)
    }
  })

  try {
    await page.keyboard.press('F12')
    await page.waitForTimeout(200)

    const warnings = await page.evaluate(() => {
      const w = window as unknown as { __memryDevKeyWarnings?: string[] }
      return w.__memryDevKeyWarnings ?? []
    })
    expect(warnings.filter((line) => line.includes('[dev-keys]'))).toEqual([])
  } finally {
    await page.evaluate(() => {
      const w = window as unknown as {
        __memryDevKeyWarnings?: string[]
        __memryOrigWarn?: typeof console.warn
      }
      if (w.__memryOrigWarn) {
        console.warn = w.__memryOrigWarn
        delete w.__memryOrigWarn
      }
      delete w.__memryDevKeyWarnings
      return window.__TAURI_INTERNALS__
        .invoke('plugin:webview|internal_toggle_devtools')
        .catch(() => undefined)
    })
  }
})
