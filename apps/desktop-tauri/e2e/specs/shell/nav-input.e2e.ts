// Back/forward and previous-tab input as the Linux and Windows engines deliver it (#3547 A11).
// The page sends the events itself, in the shape LIVE-30 measured on the VMs: WebKitGTK reports
// Shift+Tab as `Unidentified` (#7355) and delivers a side button's mousedown and mouseup over
// 100 ms apart (#7356). On Windows the press must reach the page through
// `AppNavigationRequestedEvent`, as Electron's `app-command` does (#7358).
import { SELECTORS, setOpenPagesInNewTab, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'

const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await appReady(page)
    await waitForAppReady(page)
    await setOpenPagesInNewTab(page, true)
    await use(page)
  }
})

type RailPage = 'inbox' | 'tasks' | 'journal'

const TITLES: Record<RailPage, string> = { inbox: 'Inbox', tasks: 'Tasks', journal: 'Journal' }

const activeTab = (page: Page) => page.locator(SELECTORS.activeTab).first()

async function openPages(page: Page, names: RailPage[]): Promise<void> {
  for (const name of names) {
    await page.locator(`[data-testid="rail-${name}"]`).click()
    await expect(activeTab(page)).toContainText(TITLES[name], { timeout: 10_000 })
  }
  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
}

test('one held back-button press steps back one page', async ({ page }) => {
  await openPages(page, ['inbox', 'tasks', 'journal'])
  await page.evaluate(() => {
    const target = window as unknown as {
      __navEvents: string[]
      __TAURI__: {
        event: {
          listen(
            name: string,
            cb: (e: { payload: { direction: string } }) => void
          ): Promise<unknown>
        }
      }
    }
    target.__navEvents = []
    return target.__TAURI__.event
      .listen('app-navigation-requested-event', (event) => {
        target.__navEvents.push(event.payload.direction)
      })
      .then(() => true)
  })

  await page.evaluate(async () => {
    const send = (type: string): void => {
      document.body.dispatchEvent(
        new MouseEvent(type, { button: 3, bubbles: true, cancelable: true })
      )
    }
    send('mousedown')
    await new Promise((resolve) => setTimeout(resolve, 150))
    send('mouseup')
    send('auxclick')
  })

  await expect(activeTab(page)).toContainText('Tasks')
  // A second step would land on Inbox once the shell event or the mouseup is handled.
  await page.waitForTimeout(500)
  await expect(activeTab(page)).toContainText('Tasks')
  const navEvents = await page.evaluate(
    () => (window as unknown as { __navEvents: string[] }).__navEvents
  )
  expect(navEvents).toEqual(process.platform === 'win32' ? ['back'] : [])
})

test('Ctrl+Shift+Tab reported as an unidentified key switches to the previous tab', async ({
  page
}) => {
  await openPages(page, ['inbox', 'tasks'])

  await page.evaluate(() => {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Unidentified',
        code: 'Tab',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true
      })
    )
  })

  await expect(activeTab(page)).toContainText('Inbox')
})
