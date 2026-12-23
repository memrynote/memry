import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { SCRIPT_TIMEOUT_MS } from '../budgets'
import { HarnessError } from '../errors'
import { sleep } from '../wait'
import { type MouseButton, PageCore, type PwBrowser } from './driver'
import { keyToCodepoint } from './keys'
import { Locator } from './locator'
import { type ByRoleOptions, type TextOptions, rootSpec } from './selector-spec'

/** How long one probe of a navigation waits for its answer. */
const NAVIGATION_PROBE_MS = 2_000

class Keyboard {
  constructor(private readonly core: PageCore) {}

  press(combo: string, options: { delay?: number } = {}): Promise<void> {
    void options
    return this.core.press(combo)
  }
  type(text: string): Promise<void> {
    return this.core.typeText(text)
  }
  down(key: string): Promise<void> {
    return this.core.keys([{ type: 'keyDown', value: keyToCodepoint(key) }])
  }
  up(key: string): Promise<void> {
    return this.core.keys([{ type: 'keyUp', value: keyToCodepoint(key) }])
  }
  /** Inserts text at the focus without key events, as Playwright's `insertText`. */
  async insertText(text: string): Promise<void> {
    await this.core.evaluate(
      (value: string) => document.execCommand('insertText', false, value),
      text
    )
  }
}

class Mouse {
  constructor(private readonly core: PageCore) {}

  move(x: number, y: number): Promise<void> {
    return this.core.moveMouse(x, y)
  }
  down(options: { button?: MouseButton } = {}): Promise<void> {
    return this.core.mouseDown(options.button ?? 'left')
  }
  up(options: { button?: MouseButton } = {}): Promise<void> {
    return this.core.mouseUp(options.button ?? 'left')
  }
  async click(
    x: number,
    y: number,
    options: { button?: MouseButton; clickCount?: number } = {}
  ): Promise<void> {
    await this.core.clickAt(x, y, options)
  }
  async dblclick(x: number, y: number, options: { button?: MouseButton } = {}): Promise<void> {
    await this.core.clickAt(x, y, { ...options, clickCount: 2 })
  }
  wheel(deltaX: number, deltaY: number): Promise<void> {
    return this.core.wheel(deltaX, deltaY)
  }
}

/** The Playwright `Page` surface the ported specs use, over a WebdriverIO browser. */
export class Page {
  readonly core: PageCore
  readonly keyboard: Keyboard
  readonly mouse: Mouse

  constructor(browser: PwBrowser) {
    this.core = new PageCore(browser)
    this.keyboard = new Keyboard(this.core)
    this.mouse = new Mouse(this.core)
  }

  private root(): Locator {
    return new Locator(this.core, rootSpec)
  }

  locator(selector: string): Locator {
    return this.root().locator(selector)
  }
  getByRole(role: string, options?: ByRoleOptions): Locator {
    return this.root().getByRole(role, options)
  }
  getByTestId(id: string): Locator {
    return this.root().getByTestId(id)
  }
  getByText(text: string | RegExp, options?: TextOptions): Locator {
    return this.root().getByText(text, options)
  }
  getByLabel(text: string | RegExp, options?: TextOptions): Locator {
    return this.root().getByLabel(text, options)
  }
  getByPlaceholder(text: string | RegExp, options?: TextOptions): Locator {
    return this.root().getByPlaceholder(text, options)
  }

  evaluate<T>(fn: (arg: any) => T | Promise<T>, arg?: unknown): Promise<T> {
    return this.core.evaluate<T>(fn, arg)
  }

  async waitForFunction(
    fn: (arg: any) => unknown,
    arg?: unknown,
    { timeout = this.core.timeoutMs, polling = 100 }: { timeout?: number; polling?: number } = {}
  ): Promise<void> {
    const deadline = Date.now() + timeout
    for (;;) {
      if (await this.core.evaluate<unknown>(fn, arg)) return
      if (Date.now() >= deadline)
        throw new HarnessError(`waitForFunction timed out after ${timeout} ms`)
      await sleep(polling)
    }
  }

  /** Resolves once `document.readyState` has reached the requested stage. */
  async waitForLoadState(
    state: 'domcontentloaded' | 'load' | 'networkidle' = 'load',
    { timeout = this.core.timeoutMs }: { timeout?: number } = {}
  ): Promise<void> {
    const reached = state === 'domcontentloaded' ? ['interactive', 'complete'] : ['complete']
    await this.waitForFunction(
      (states: string[]) => states.includes(document.readyState),
      reached,
      {
        timeout
      }
    )
  }

  waitForTimeout(ms: number): Promise<void> {
    return sleep(ms)
  }

  /** Reloads the page and resolves once the new document has loaded. */
  reload(): Promise<void> {
    return this.navigate('reload', () => this.core.browser.refresh())
  }

  /**
   * Opens `url` (relative to the current document) and resolves once its document has loaded.
   * Only a navigation to a new document is supported: a same-document one (`#hash`) fails at the
   * wait limit.
   *
   * It uses the driver's navigate command, never a script that assigns `location`. The driver
   * (tauri-plugin-wdio-webdriver) answers execute/sync by polling a result global the script left
   * on `window`; once the assignment swaps the document, that global is gone and the poll runs to
   * the script timeout. A slow webview (WebView2 on windows-arm64) lost that race even with the
   * assignment deferred by `setTimeout`. Navigate, like refresh, is one call that returns as soon
   * as the assignment ran.
   */
  goto(url: string): Promise<void> {
    return this.navigate(`goto ${url}`, async () =>
      this.core.browser.navigateTo(new URL(url, await this.core.browser.getUrl()).href)
    )
  }

  /**
   * Starts a navigation and resolves once the new document has loaded. The driver's refresh and
   * navigate return before the new document loads, and a script sent while the old document
   * unloads gets no answer until the script timeout (as long as a local test), so the wait probes
   * with a short one.
   */
  private async navigate(name: string, start: () => Promise<unknown>): Promise<void> {
    const mark = randomUUID()
    await this.core.browser.execute('window.__memryPwDocument = arguments[0]', mark)
    await start()
    await this.core.browser.setTimeout({ script: NAVIGATION_PROBE_MS })
    try {
      const deadline = Date.now() + this.core.timeoutMs
      // A probe sent while the old document unloads fails; the last failure is named if the
      // deadline passes, so a dead session reads as itself and not as a slow reload.
      let lastError: string | undefined
      for (;;) {
        const loaded = await this.core.browser
          .execute(
            "return window.__memryPwDocument !== arguments[0] && document.readyState === 'complete'",
            mark
          )
          .catch((error: unknown) => {
            lastError = error instanceof Error ? error.message : JSON.stringify(error)
            return false
          })
        if (loaded === true) return
        if (Date.now() >= deadline) {
          const cause = lastError === undefined ? '' : `; last probe failed: ${lastError}`
          throw new HarnessError(
            `${name}: no new document within ${this.core.timeoutMs} ms${cause}`
          )
        }
        await sleep(100)
      }
    } finally {
      await this.core.browser.setTimeout({ script: SCRIPT_TIMEOUT_MS })
    }
  }

  /**
   * Runs `fn(arg)` now and again as the old document goes away, then reloads. WebDriver has no
   * script that runs before first paint, and the ported specs only seed `localStorage` with it,
   * which the reload makes the app read. The app writes its own state over that key while it
   * unloads (a pending debounced save, the `beforeunload` flush), and WebKitGTK runs those where
   * WKWebView did not, so the seed is applied again on `pagehide`, after both. `fn` must be
   * idempotent.
   */
  async addInitScript(fn: (arg: any) => unknown, arg?: unknown): Promise<void> {
    await this.core.evaluate(
      `(arg) => {
        const seed = (${fn.toString()});
        seed(arg);
        window.addEventListener('pagehide', () => seed(arg), { once: true });
      }`,
      arg
    )
    await this.reload()
  }

  url(): Promise<string> {
    return this.core.browser.getUrl()
  }
  title(): Promise<string> {
    return this.core.browser.getTitle()
  }

  async screenshot(options: { path?: string; fullPage?: boolean } = {}): Promise<Buffer> {
    const png = Buffer.from(await this.core.browser.takeScreenshot(), 'base64')
    if (options.path) {
      mkdirSync(dirname(options.path), { recursive: true })
      writeFileSync(options.path, png)
    }
    return png
  }

  setDefaultTimeout(ms: number): void {
    this.core.timeoutMs = ms
  }
}
