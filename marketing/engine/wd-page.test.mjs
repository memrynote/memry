import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NotInSubset, wrapPage } from './wd-page.mjs'

/** A PwBrowser that records what the page sends and answers every script with null. */
function fakeBrowser() {
  const sent = { actions: [], scripts: [] }
  return {
    sent,
    execute: async (script, ...args) => {
      sent.scripts.push({ script, args })
      return null
    },
    executeAsync: async (script, ...args) => {
      sent.scripts.push({ script, args })
      return { ok: true, undef: true, value: null }
    },
    performActions: async (actions) => {
      sent.actions.push(actions)
    },
    releaseActions: async () => {},
    takeScreenshot: async () => '',
    getUrl: async () => 'tauri://localhost/',
    getTitle: async () => ''
  }
}

test('a call outside the subset throws NotInSubset naming the call', () => {
  const page = wrapPage(fakeBrowser())
  assert.throws(
    () => page.context(),
    (error) => error instanceof NotInSubset && error.message === 'NotInSubset: page.context'
  )
  assert.throws(() => page.keyboard.sendCharacter, /NotInSubset: page\.keyboard\.sendCharacter/)
  assert.throws(() => page.mouse.dblclick, /NotInSubset: page\.mouse\.dblclick/)
  // pw-compat implements these, but no scene uses them, so they stay outside the subset.
  assert.throws(() => page.waitForLoadState, /NotInSubset: page\.waitForLoadState/)
  const button = page.getByRole('button', { name: 'Save' }).first()
  assert.throws(() => button.selectOption, /NotInSubset: locator\.selectOption/)
  assert.throws(() => button.dragTo, /NotInSubset: locator\.dragTo/)
})

test('locators chain through the guard and can be awaited from an async function', async () => {
  const page = wrapPage(fakeBrowser())
  const locator = page.locator('.row').filter({ hasText: 'Inbox' }).nth(2).getByText('Open')
  assert.equal(typeof locator.click, 'function')
  assert.match(String(locator), /locator\("\.row"\)\.filter\(\{ hasText: "Inbox" \}\)\.nth\(2\)/)
  // A promise that resolves to a locator reads its `then`; that must not throw.
  const resolved = await (async () => page.getByTestId('save'))()
  assert.equal(typeof resolved.waitFor, 'function')
})

test('filter takes visible and a locator to have, as the tutorials use them', () => {
  const page = wrapPage(fakeBrowser())
  const shown = page.getByText('Inbox', { exact: true }).filter({ visible: true })
  assert.equal(String(shown), 'getByText("Inbox").filter({ visible: true })')
  const picked = page
    .locator('[data-selected=true]')
    .filter({ has: page.getByText('Plan', { exact: true }) })
  assert.equal(String(picked), 'locator("[data-selected=true]").filter({ has: getByText("Plan") })')
  assert.equal(typeof picked.count, 'function')
})

test('pointer and key input are W3C actions in viewport CSS px', async () => {
  const browser = fakeBrowser()
  const page = wrapPage(browser)
  await page.mouse.move(10.4, 20.6)
  await page.mouse.down()
  await page.mouse.move(10.4, 20.6)
  await page.mouse.up()
  await page.mouse.wheel(0, 120)
  await page.keyboard.press('Shift+Enter')
  const [move, down, , up, wheel, key] = browser.sent.actions
  assert.deepEqual(move, [
    {
      type: 'pointer',
      id: 'mouse',
      parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerMove', x: 10, y: 21, origin: 'viewport' }]
    }
  ])
  assert.deepEqual(down[0].actions, [{ type: 'pointerDown', button: 0 }])
  assert.deepEqual(up[0].actions, [{ type: 'pointerUp', button: 0 }])
  assert.deepEqual(wheel, [
    {
      type: 'wheel',
      id: 'wheel',
      actions: [
        { type: 'scroll', x: 10, y: 21, deltaX: 0, deltaY: 120, duration: 0, origin: 'viewport' }
      ]
    }
  ])
  assert.deepEqual(key, [
    {
      type: 'key',
      id: 'keyboard',
      actions: [
        { type: 'keyDown', value: '\uE008' },
        { type: 'keyDown', value: '\uE007' },
        { type: 'keyUp', value: '\uE007' },
        { type: 'keyUp', value: '\uE008' }
      ]
    }
  ])
})

/** The scripts `evaluate` ran, by the function source each holds, with their argument. */
const evaluated = (browser) =>
  browser.sent.scripts
    .filter(({ script }) => script.includes('const fn = ('))
    .map(({ script, args }) => ({ script, arg: args[1] }))

test('keyboard.type in a focused contenteditable inserts each character, Enter for a newline', async () => {
  const browser = fakeBrowser()
  // The page answers that the focus is a contenteditable.
  browser.executeAsync = async (script, ...args) => {
    browser.sent.scripts.push({ script, args })
    return { ok: true, undef: false, value: script.includes('isContentEditable === true') }
  }
  const page = wrapPage(browser)
  await page.keyboard.type('a\nb')
  const inserts = evaluated(browser).filter(({ script }) => script.includes("'keypress'"))
  assert.deepEqual(
    inserts.map(({ arg }) => arg),
    ['a', 'b']
  )
  // WebKit's driver drops key actions' text in a contenteditable, so only the newline is one.
  assert.deepEqual(browser.sent.actions, [
    [
      {
        type: 'key',
        id: 'keyboard',
        actions: [
          { type: 'keyDown', value: '\uE007' },
          { type: 'keyUp', value: '\uE007' }
        ]
      }
    ]
  ])
})

test('Enter on a focused button clicks it in the page; elsewhere it stays a key action', async () => {
  const browser = fakeBrowser()
  // The page answers that the focus is a button.
  browser.executeAsync = async (script, ...args) => {
    browser.sent.scripts.push({ script, args })
    return { ok: true, undef: false, value: script.includes('HTMLButtonElement') }
  }
  const page = wrapPage(browser)
  await page.keyboard.press('Enter')
  assert.deepEqual(browser.sent.actions, [])
  assert.equal(
    evaluated(browser).some(({ script }) => script.includes('.click()')),
    true
  )

  const elsewhere = fakeBrowser()
  await wrapPage(elsewhere).keyboard.press('Enter')
  assert.deepEqual(elsewhere.sent.actions, [
    [
      {
        type: 'key',
        id: 'keyboard',
        actions: [
          { type: 'keyDown', value: '\uE007' },
          { type: 'keyUp', value: '\uE007' }
        ]
      }
    ]
  ])
})

test('keyboard.type outside a contenteditable stays key actions', async () => {
  const browser = fakeBrowser()
  const page = wrapPage(browser)
  await page.keyboard.type('ab')
  // pw-compat sends one key per action batch (#7301), so the batches are a's then b's.
  const keys = browser.sent.actions.flatMap(([source]) =>
    source.actions.map(({ type, value }) => `${type}:${value}`)
  )
  assert.deepEqual(keys, ['keyDown:a', 'keyUp:a', 'keyDown:b', 'keyUp:b'])
  assert.equal(
    evaluated(browser).some(({ script }) => script.includes("'keypress'")),
    false
  )
})

test('a left click puts the caret at its point; other clicks leave it', async () => {
  const browser = fakeBrowser()
  const page = wrapPage(browser)
  await page.mouse.click(40, 50)
  await page.mouse.click(40, 50, { button: 'right' })
  await page.mouse.click(40, 50, { clickCount: 2 })
  const carets = evaluated(browser).filter(({ script }) => script.includes('caretRangeFromPoint'))
  assert.deepEqual(
    carets.map(({ arg }) => arg),
    [{ x: 40, y: 50 }]
  )
})

test('mouse.down then mouse.up in place is one click with its caret; a move between is a drag', async () => {
  const browser = fakeBrowser()
  const page = wrapPage(browser)
  await page.mouse.move(40, 50)
  await page.mouse.down()
  await page.mouse.up()
  // WebKit's driver makes no click of a press and a release sent apart, so both go in one action.
  assert.deepEqual(
    browser.sent.actions.slice(1).map(([source]) => source.actions.map(({ type }) => type)),
    [['pointerMove', 'pointerDown', 'pointerUp']]
  )
  const carets = evaluated(browser).filter(({ script }) => script.includes('caretRangeFromPoint'))
  assert.deepEqual(
    carets.map(({ arg }) => arg),
    [{ x: 40, y: 50 }]
  )

  const drag = fakeBrowser()
  const dragged = wrapPage(drag)
  await dragged.mouse.move(0, 0)
  await dragged.mouse.down()
  await dragged.mouse.move(30, 0)
  await dragged.mouse.up()
  assert.deepEqual(
    drag.sent.actions.map(([source]) => source.actions.map(({ type }) => type).join('+')),
    ['pointerMove', 'pointerDown', 'pointerMove', 'pointerUp']
  )
})

test('a drag adds the pointer events the driver leaves out, at each point', async () => {
  const browser = fakeBrowser()
  const page = wrapPage(browser)
  await page.mouse.move(0, 0)
  await page.mouse.down()
  await page.mouse.move(20, 10, { steps: 2 })
  await page.mouse.up()
  // A move after the release is a hover again.
  await page.mouse.move(40, 10)
  const pointer = evaluated(browser)
    .filter(({ script }) => script.includes('new PointerEvent(type'))
    .map(({ arg }) => arg)
  assert.deepEqual(pointer, [
    { type: 'pointerdown', x: 0, y: 0, button: 0 },
    { type: 'pointermove', x: 10, y: 5, button: 0 },
    { type: 'pointermove', x: 20, y: 10, button: 0 },
    { type: 'pointerup', x: 20, y: 10, button: 0 }
  ])
})

test('mouse.move with steps moves in even steps from the last position', async () => {
  const browser = fakeBrowser()
  const page = wrapPage(browser)
  await page.mouse.move(0, 0)
  await page.mouse.move(100, 50, { steps: 4 })
  const points = browser.sent.actions.map(([source]) => [source.actions[0].x, source.actions[0].y])
  assert.deepEqual(points, [
    [0, 0],
    [25, 13],
    [50, 25],
    [75, 38],
    [100, 50]
  ])
})

test('addStyleTag, goto and reload run in the page', async () => {
  const browser = fakeBrowser()
  // The second probe sees a new document.
  let probes = 0
  browser.execute = async (script, ...args) => {
    browser.sent.scripts.push({ script, args })
    return script.includes('readyState') ? ++probes > 1 : null
  }
  const page = wrapPage(browser)
  await page.addStyleTag({ content: '#__tut_cursor { display: none }' })
  assert.ok(
    browser.sent.scripts.some(
      ({ script, args }) =>
        script.includes('createElement') && args[1] === '#__tut_cursor { display: none }'
    )
  )
  await page.goto('https://example.com/')
  assert.ok(
    browser.sent.scripts.some(
      ({ script, args }) => script.includes('location.assign') && args[1] === 'https://example.com/'
    )
  )
  assert.equal(probes, 2)
  await page.reload()
  assert.ok(browser.sent.scripts.some(({ script }) => script.includes('location.reload()')))
  assert.equal(probes, 3)
  await assert.rejects(
    page.addStyleTag({ url: 'x.css' }),
    /NotInSubset: page\.addStyleTag without content/
  )
})

test('arguments pw-compat would ignore or misread throw NotInSubset', () => {
  const page = wrapPage(fakeBrowser())
  assert.throws(
    () => page.getByRole('row').filter({ hasNot: page.locator('b') }),
    /NotInSubset: locator\.filter\(\{ hasNot \}\)/
  )
  assert.throws(
    () => page.locator('xpath=self::*'),
    /NotInSubset: page\.locator\("xpath=self::\*"\)/
  )
  assert.throws(() => page.locator('div >> text=Save'), /NotInSubset/)
  assert.throws(() => page.locator('li:near(.x)'), /NotInSubset/)
  // An engine name is a prefix only: inside an attribute value it is CSS.
  assert.equal(typeof page.locator('[data-x="text=1"]').click, 'function')
  assert.throws(
    () => page.locator('span.chip', { hasText: 'x' }),
    /NotInSubset: page\.locator\("span\.chip", options\)/
  )
  assert.throws(
    () => page.getByRole('checkbox', { checked: true }),
    /NotInSubset: page\.getByRole\(\{ checked \}\)/
  )
  assert.throws(() => page.getByText('x', { includeHidden: true }), /NotInSubset/)
  // pw-compat's CSS adds these three.
  assert.equal(typeof page.locator('button:has-text("Save"):visible').first().click, 'function')
  assert.equal(typeof page.locator('li:has(> b)').filter({ hasText: 'x' }).click, 'function')
})
