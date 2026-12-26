import assert from 'node:assert/strict'
import { test } from 'node:test'

import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

import { memryPwInstall, INSTALL_SCRIPT } from './pw-compat/in-page.mjs'
import {
  heldFlags,
  keyToCodepoint,
  parseKeyCombo,
  pressActions,
  typeActions
} from './pw-compat/keys.ts'
import { describeSpec, rootSpec, specs } from './pw-compat/selector-spec.ts'

// page.ts has extensionless imports, which Node's type stripping cannot load.
const { Page } = await tsImport('./pw-compat/page.ts', import.meta.url)

// ---- keys -------------------------------------------------------------------------------------

test('named keys map to W3C codepoints', () => {
  assert.equal(keyToCodepoint('Enter'), '\uE007')
  assert.equal(keyToCodepoint('Escape'), '\uE00C')
  assert.equal(keyToCodepoint('ArrowLeft'), '\uE012')
  assert.equal(keyToCodepoint('Backspace'), '\uE003')
  assert.equal(keyToCodepoint('F5'), '\uE035')
  assert.equal(keyToCodepoint('Meta'), '\uE03D')
  assert.equal(keyToCodepoint('a'), 'a')
  assert.equal(keyToCodepoint('KeyK'), 'k')
  assert.equal(keyToCodepoint('Digit7'), '7')
  assert.throws(() => keyToCodepoint('NoSuchKey'), /Unknown key/)
})

test('ControlOrMeta follows the platform', () => {
  assert.equal(keyToCodepoint('ControlOrMeta', 'darwin'), '\uE03D')
  assert.equal(keyToCodepoint('ControlOrMeta', 'win32'), '\uE009')
  assert.equal(keyToCodepoint('ControlOrMeta', 'linux'), '\uE009')
})

test('a click holds the flags of its modifier keys, ControlOrMeta by platform', () => {
  const none = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
  assert.deepEqual(heldFlags(['ControlOrMeta'], 'darwin'), { ...none, metaKey: true })
  assert.deepEqual(heldFlags(['ControlOrMeta', 'Shift'], 'linux'), {
    ...none,
    ctrlKey: true,
    shiftKey: true
  })
})

test('key combos split on plus, and a lone plus is the plus key', () => {
  assert.deepEqual(parseKeyCombo('Meta+Shift+a', 'darwin'), ['\uE03D', '\uE008', 'a'])
  assert.deepEqual(parseKeyCombo('+'), ['+'])
  assert.deepEqual(parseKeyCombo('Control++'), ['\uE009', '+'])
  assert.deepEqual(parseKeyCombo('Enter'), ['\uE007'])
})

test('press holds modifiers around the key and releases them in reverse', () => {
  assert.deepEqual(pressActions('Control+Shift+Enter'), [
    { type: 'keyDown', value: '\uE009' },
    { type: 'keyDown', value: '\uE008' },
    { type: 'keyDown', value: '\uE007' },
    { type: 'keyUp', value: '\uE007' },
    { type: 'keyUp', value: '\uE008' },
    { type: 'keyUp', value: '\uE009' }
  ])
})

test('typing sends one down and up per character and newline is Enter', () => {
  assert.deepEqual(typeActions('a\n'), [
    { type: 'keyDown', value: 'a' },
    { type: 'keyUp', value: 'a' },
    { type: 'keyDown', value: '\uE007' },
    { type: 'keyUp', value: '\uE007' }
  ])
})

// ---- selector specs ---------------------------------------------------------------------------

test('locator chains build an ordered, serializable spec', () => {
  const spec = specs.nth(
    specs.filter(specs.role(specs.css(rootSpec, '.list'), 'button', { name: /save/i }), {
      hasText: 'Note'
    }),
    0
  )
  const roundTripped = JSON.parse(JSON.stringify(spec))
  assert.deepEqual(
    roundTripped.steps.map((step) => step.kind),
    ['css', 'role', 'filter', 'nth']
  )
  assert.deepEqual(roundTripped.steps[1].name, { regex: { source: 'save', flags: 'i' } })
  assert.equal(roundTripped.steps[2].hasText, 'Note')
  assert.equal(rootSpec.steps.length, 0, 'building a spec never mutates its parent')
})

test('specs read like Playwright locators in errors', () => {
  const spec = specs.nth(specs.testId(specs.css(rootSpec, 'main'), 'save'), -1)
  assert.equal(describeSpec(spec), 'locator("main").getByTestId("save").last()')
  assert.equal(describeSpec(rootSpec), 'page')
})

// ---- in-page resolver (jsdom) -----------------------------------------------------------------

function page(html) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`)
  const pw = memryPwInstall(dom.window)
  return { dom, pw, q: (steps) => pw.queryAll({ steps }) }
}

test('implicit roles and accessible names', () => {
  const { dom, pw } = page(`
    <button id="b1">  Save   note </button>
    <button id="b2" aria-label="Close dialog">x</button>
    <a id="a1" href="/x">Docs</a><a id="a2">no href</a>
    <label for="i1">Title</label><input id="i1">
    <input id="i2" type="checkbox" placeholder="ignored">
    <input id="i3" placeholder="Search notes">
    <h2 id="h">Heading</h2><img id="img" alt="Logo"><ul><li id="li">Item</li></ul>
    <span id="lb1">Named by</span><div id="lb" role="region" aria-labelledby="lb1"></div>`)
  const get = (id) => dom.window.document.getElementById(id)

  assert.equal(pw.roleOf(get('b1')), 'button')
  assert.equal(pw.nameOf(get('b1')), 'Save note')
  assert.equal(pw.nameOf(get('b2')), 'Close dialog')
  assert.equal(pw.roleOf(get('a1')), 'link')
  assert.equal(pw.roleOf(get('a2')), null)
  assert.equal(pw.roleOf(get('i1')), 'textbox')
  assert.equal(pw.nameOf(get('i1')), 'Title')
  assert.equal(pw.roleOf(get('i2')), 'checkbox')
  assert.equal(pw.nameOf(get('i3')), 'Search notes')
  assert.equal(pw.roleOf(get('h')), 'heading')
  assert.equal(pw.roleOf(get('img')), 'img')
  assert.equal(pw.nameOf(get('img')), 'Logo')
  assert.equal(pw.roleOf(get('li')), 'listitem')
  assert.equal(pw.nameOf(get('lb')), 'Named by')
})

test('a section is a region only when it has an accessible name, as in HTML-AAM', () => {
  const { dom, pw, q } = page(`
    <section id="named" aria-label="Agent chat"></section>
    <span id="lb1">Queue</span><section id="labelled" aria-labelledby="lb1"></section>
    <section id="bare"></section>`)
  const get = (id) => dom.window.document.getElementById(id)

  assert.equal(pw.roleOf(get('named')), 'region')
  assert.equal(pw.roleOf(get('labelled')), 'region')
  assert.equal(pw.roleOf(get('bare')), null)
  assert.deepEqual(
    q([{ kind: 'role', role: 'region', name: 'Agent chat' }]).map((el) => el.id),
    ['named']
  )
})

test('a name from content sets off a child that is not inline, as Playwright does', () => {
  // A flex item is blockified, so the project hub's tab reads "All 3" in Playwright, not "All3".
  const { dom, pw } = page(`
    <button id="tab" role="tab"><span style="display:block">All</span><span style="display:block">3</span></button>
    <button id="inline"><span>Save</span><span>d</span></button>`)
  const get = (id) => dom.window.document.getElementById(id)

  assert.equal(pw.nameOf(get('tab')), 'All 3')
  assert.equal(pw.nameOf(get('inline')), 'Saved')
})

test('getByRole filters by name: substring ignores case, exact does not', () => {
  const { q } = page('<button>Save note</button><button>Save</button><button>Cancel</button>')
  assert.equal(q([{ kind: 'role', role: 'button', name: 'save' }]).length, 2)
  assert.equal(q([{ kind: 'role', role: 'button', name: 'Save', exact: true }]).length, 1)
  assert.equal(
    q([{ kind: 'role', role: 'button', name: { regex: { source: '^can', flags: 'i' } } }]).length,
    1
  )
})

test('getByRole skips hidden and aria-hidden subtrees', () => {
  const { q } = page(
    '<button>Shown</button><div hidden><button>Hidden</button></div><div aria-hidden="true"><button>Aria</button></div>'
  )
  assert.equal(q([{ kind: 'role', role: 'button' }]).length, 1)
})

test('css, testid, text, label, placeholder and chaining resolve in document order', () => {
  const { q, dom } = page(`
    <div class="row"><span data-testid="t">A</span></div>
    <div class="row"><span data-testid="t">B</span><p>Hello <b>big</b> world</p></div>
    <label>Name <input id="n"></label><input placeholder="Find…">`)

  assert.deepEqual(
    q([{ kind: 'testid', id: 't' }]).map((el) => el.textContent),
    ['A', 'B']
  )
  assert.equal(
    q([
      { kind: 'css', selector: '.row' },
      { kind: 'testid', id: 't' },
      { kind: 'nth', index: -1 }
    ])[0].textContent,
    'B'
  )
  const world = q([{ kind: 'text', text: 'big' }])
  assert.equal(world.length, 1)
  assert.equal(world[0].tagName, 'B', 'the smallest element that holds the text')
  assert.equal(q([{ kind: 'label', text: 'name' }])[0], dom.window.document.getElementById('n'))
  assert.equal(q([{ kind: 'placeholder', text: 'find' }]).length, 1)
  assert.equal(
    q([
      { kind: 'css', selector: '.row' },
      { kind: 'filter', hasText: 'b' }
    ]).length,
    1
  )
  assert.equal(
    q([
      { kind: 'css', selector: '.nothing' },
      { kind: 'nth', index: 0 }
    ]).length,
    0
  )
})

test('css supports :has-text and :text like Playwright, case-insensitively', () => {
  const { q } = page(`
    <button id="a">Add Task</button><button id="b">Other</button>
    <div id="d" role="dialog">Add Task <span id="s">now</span></div>
    <a id="l1" href="#">Foo, bar</a>`)
  assert.deepEqual(
    q([{ kind: 'css', selector: 'button:has-text("add task")' }]).map((el) => el.id),
    ['a']
  )
  assert.deepEqual(
    q([{ kind: 'css', selector: '[role="dialog"]:has-text("Add Task")' }]).map((el) => el.id),
    ['d']
  )
  assert.deepEqual(
    q([{ kind: 'css', selector: "span:text('NOW'), #b" }]).map((el) => el.id),
    ['b', 's']
  )
  assert.deepEqual(
    q([{ kind: 'css', selector: 'a:has-text("Foo, bar")' }]).map((el) => el.id),
    ['l1']
  )
})

test('css supports :visible like Playwright', () => {
  const { dom, q } = page(`
    <section id="hidden" aria-label="Backlinks" style="display: none"><b>x</b></section>
    <section id="shown" aria-label="Backlinks"><b>x</b></section><i id="visible-tag"></i>`)
  // jsdom lays nothing out; give every element a box so display decides.
  dom.window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 10, height: 10 })
  const ids = (selector) => q([{ kind: 'css', selector }]).map((el) => el.id)
  assert.deepEqual(ids('section[aria-label="Backlinks"]'), ['hidden', 'shown'])
  assert.deepEqual(ids('section[aria-label="Backlinks"]:visible'), ['shown'])
  // Only at the end of a selector, where it filters the matches; elsewhere it is no CSS.
  assert.throws(() => ids('section:visible b'))
  assert.deepEqual(ids('#visible-tag'), ['visible-tag'])
})

test('filter keeps the visible matches, or those with a descendant the inner spec finds', () => {
  const { dom, q } = page(`
    <div class="tab" id="hidden" style="display: none"><b>Plan</b></div>
    <div class="tab" id="shown"><b>Plan</b></div>
    <div class="tab" id="other"><i>Plan</i></div>`)
  dom.window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 10, height: 10 })
  const ids = (filter) =>
    q([
      { kind: 'css', selector: '.tab' },
      { kind: 'filter', ...filter }
    ]).map((el) => el.id)
  assert.deepEqual(ids({ visible: true }), ['shown', 'other'])
  assert.deepEqual(ids({ visible: false }), ['hidden'])
  // The inner spec resolves inside each element, not from the document.
  const bold = { steps: [{ kind: 'css', selector: 'b' }] }
  assert.deepEqual(ids({ has: bold }), ['hidden', 'shown'])
  assert.deepEqual(ids({ has: bold, visible: true }), ['shown'])
  assert.deepEqual(ids({ has: { steps: [{ kind: 'css', selector: '.tab' }] } }), [])
})

test('inspect reports counts and reads only a single match', () => {
  const { pw } = page(
    '<input id="a" value="x"><input id="b" type="checkbox" checked><input id="c" disabled>'
  )
  assert.deepEqual(pw.inspect({ steps: [{ kind: 'css', selector: 'input' }] }, 'count'), {
    count: 3
  })
  assert.deepEqual(pw.inspect({ steps: [{ kind: 'css', selector: 'input' }] }, 'value'), {
    count: 3
  })
  assert.deepEqual(pw.inspect({ steps: [{ kind: 'css', selector: '#a' }] }, 'value'), {
    count: 1,
    value: 'x'
  })
  assert.equal(pw.inspect({ steps: [{ kind: 'css', selector: '#b' }] }, 'checked').value, true)
  assert.equal(pw.inspect({ steps: [{ kind: 'css', selector: '#c' }] }, 'enabled').value, false)
  assert.deepEqual(pw.inspect({ steps: [{ kind: 'css', selector: '#zzz' }] }, 'value'), {
    count: 0
  })
})

test('the install script is self-contained', () => {
  const dom = new JSDOM('<!doctype html><body><i id="x"></i></body>', {
    runScripts: 'outside-only'
  })
  dom.window.eval(INSTALL_SCRIPT)
  assert.equal(typeof dom.window.__memryPw.queryAll, 'function')
  assert.equal(
    dom.window.__memryPw.queryAll({ steps: [{ kind: 'css', selector: '#x' }] }).length,
    1
  )
})

test('a target with nothing on its point names the point and the window size', () => {
  const { dom, pw } = page('<button id="b">Go</button>')
  dom.window.document.elementFromPoint = () => null

  const state = pw.target({ steps: [{ kind: 'css', selector: '#b' }] }, false)

  assert.equal(state.hit, false)
  assert.match(state.cover, /^nothing at \(.+\) in \d+x\d+$/)
})

test('an action scrolls its target only when it is off the viewport or covered', () => {
  // A menu anchored inside a scroller moves with it: centering an item that is already clickable
  // scrolled the note and put another menu item under the click.
  const { dom, pw } = page('<button id="b">Go</button><div id="cover"></div>')
  const doc = dom.window.document
  const button = doc.getElementById('b')
  let scrolls = 0
  button.scrollIntoView = () => scrolls++
  let rect = { x: 10, y: 10, width: 50, height: 20 }
  button.getBoundingClientRect = () => rect
  let onTop = button
  doc.elementFromPoint = () => onTop
  const spec = { steps: [{ kind: 'css', selector: '#b' }] }

  assert.equal(pw.target(spec, true).hit, true)
  assert.equal(scrolls, 0)

  rect = { x: 10, y: dom.window.innerHeight + 40, width: 50, height: 20 }
  pw.target(spec, true)
  assert.equal(scrolls, 1)

  rect = { x: 10, y: 10, width: 50, height: 20 }
  onTop = doc.getElementById('cover')
  pw.target(spec, true)
  assert.equal(scrolls, 2)
})

// ---- click fixup ------------------------------------------------------------------------------

test('a driver without pointer events gets them ahead of its press, on what it pressed', () => {
  // A popover's "New option" button swaps itself for an input on click and the popover shrinks,
  // so after the click the point is outside it; a pointerdown there would dismiss the popover.
  const { dom, pw } = page('<div id="outside"></div><button id="b">New</button>')
  const doc = dom.window.document
  const button = doc.getElementById('b')
  button.addEventListener('click', () => button.replaceWith(doc.createElement('input')))
  doc.elementFromPoint = () => doc.getElementById('outside')
  const events = []
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    doc.addEventListener(type, (event) => events.push(`${type} ${event.target.id}`), true)
  }

  pw.watch()
  const init = { bubbles: true, cancelable: true, button: 0 }
  for (const type of ['mousedown', 'mouseup', 'click']) {
    button.dispatchEvent(new dom.window.MouseEvent(type, init))
  }
  pw.fixup(10, 10, 0, 1)
  doc.getElementById('outside').dispatchEvent(new dom.window.MouseEvent('mousedown', init))

  assert.deepEqual(events, [
    'pointerdown b',
    'mousedown b',
    'pointerup b',
    'mouseup b',
    'click b',
    'mousedown outside'
  ])
})

/**
 * A page for the hit-target check: `press` sends the driver's events of one click, each from its
 * own script as tauri-plugin-wdio-webdriver does (`executor.rs` `dispatch_pointer_event`), on the
 * element of each id, and returns what `fixup` reports.
 */
function aimedPage(html) {
  const { dom, pw } = page(html)
  const doc = dom.window.document
  const events = []
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    doc.addEventListener(type, (event) => events.push(`${type} ${event.target.id}`), true)
  }
  const press = async (aim, [down, up, click]) => {
    events.length = 0
    pw.watch({ steps: [{ kind: 'css', selector: aim }] })
    const init = { bubbles: true, cancelable: true, button: 0 }
    for (const [type, id] of [
      ['mousedown', down],
      ['mouseup', up],
      ['click', click]
    ]) {
      doc.getElementById(id).dispatchEvent(new dom.window.MouseEvent(type, init))
      await Promise.resolve()
    }
    doc.elementFromPoint = () => doc.getElementById(click)
    return pw.fixup(10, 10, 0, 1)
  }
  return { doc, events, press }
}

const CHIP_AND_ROW =
  '<button id="task">Task</button><button id="file"><span id="label">File to</span></button>'

test('a click aimed at an element that a layout shift moved away never reaches what moved there', async () => {
  // Windows: the inbox note editor grew 30 px after "File to" was found stable, and the press
  // meant for it switched the type selector to Task, which removed the folder picker.
  const { doc, events, press } = aimedPage(CHIP_AND_ROW)
  const field = doc.createElement('input')
  doc.body.append(field)
  field.focus()

  assert.equal(await press('#file', ['task', 'task', 'task']), 'misdirected')
  assert.deepEqual(events, [])
  assert.equal(doc.activeElement, field)

  assert.notEqual(await press('#file', ['label', 'label', 'label']), 'misdirected')
  assert.deepEqual(events, [
    'pointerdown label',
    'mousedown label',
    'pointerup label',
    'mouseup label',
    'click label'
  ])
})

test('a press that began on its element clicks there when a shift moves another one under the point', async () => {
  // The driver hit-tests each event again: the editor grew between `mouseup` and `click`, and the
  // click meant for "File to" reached the type chip below it.
  const { events, press } = aimedPage(CHIP_AND_ROW)

  assert.notEqual(await press('#file', ['label', 'label', 'task']), 'misdirected')
  assert.deepEqual(events, [
    'pointerdown label',
    'mousedown label',
    'pointerup label',
    'mouseup label',
    'click label'
  ])
})

test('a press released off its element clicks where a real one would, not on the element', async () => {
  // "Start import" turns into "Cancel" on the press and moves off the point: the release and the
  // click land on the dialog, and sending them to the button cancelled the import.
  const { events, press } = aimedPage('<div id="dialog"><button id="start">Start</button></div>')

  assert.notEqual(await press('#start', ['start', 'dialog', 'dialog']), 'misdirected')
  assert.deepEqual(events, [
    'pointerdown start',
    'mousedown start',
    'pointerup dialog',
    'mouseup dialog',
    'click dialog'
  ])
})

test('a click whose pressed element re-rendered on its press reaches where the driver sent it', async () => {
  // Base UI re-renders the option on its press: the click went to the document, and the select
  // never picked the option.
  const { doc, events, press } = aimedPage('<div id="list"><div id="old">Heading 1</div></div>')
  doc.getElementById('old').addEventListener('mousedown', () => {
    const fresh = doc.createElement('div')
    fresh.id = 'fresh'
    fresh.textContent = 'Heading 1'
    doc.getElementById('old').replaceWith(fresh)
  })

  await press('#old', ['old', 'fresh', 'fresh'])

  assert.deepEqual(events.slice(-1), ['click fresh'])
})

test('a click the driver failed leaves no check on the next press', async () => {
  // The driver threw mid-click, so no fixup ended the check: a later `page.mouse` press elsewhere
  // was stopped as if it were the failed click's.
  const { dom, pw } = page(CHIP_AND_ROW)
  const doc = dom.window.document
  const events = []
  doc.addEventListener('mousedown', (event) => events.push(event.target.id), true)

  pw.watch({ steps: [{ kind: 'css', selector: '#file' }] })
  pw.unwatch()
  doc
    .getElementById('task')
    .dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }))

  assert.deepEqual(events, ['task'])
})

test('the click a label sends its control during the press reaches the control', async () => {
  // The delete dialog's "Also delete the tasks" text sits in a label around its checkbox: the label
  // clicks the checkbox while the driver's click on the text is dispatched.
  const { doc, press } = aimedPage(
    '<label id="row"><input id="box" type="checkbox"><span id="text">Also delete</span></label>'
  )

  await press('#text', ['text', 'text', 'text'])

  assert.equal(doc.getElementById('box').checked, true)
})

test('a press settles focus once its mousedown handlers ran, and the click leaves it there', async () => {
  // Base UI's Select opens a frame after mousedown, hands focus back to the editor, and closes
  // when its trigger gains focus while open: focus from the click fixup closed the list it opened.
  const { dom, pw } = page(
    '<input id="field"><button id="pick">Pick</button><button id="keep">B</button>'
  )
  const doc = dom.window.document
  const field = doc.getElementById('field')
  doc.getElementById('keep').addEventListener('mousedown', (event) => event.preventDefault())
  doc.getElementById('pick').addEventListener('click', () => field.focus())
  const press = async (id) => {
    field.focus()
    pw.watch()
    const init = { bubbles: true, cancelable: true, button: 0 }
    doc.getElementById(id).dispatchEvent(new dom.window.MouseEvent('mousedown', init))
    await Promise.resolve()
    const focused = doc.activeElement.id
    doc.elementFromPoint = () => doc.getElementById(id)
    for (const type of ['mouseup', 'click']) {
      doc.getElementById(id).dispatchEvent(new dom.window.MouseEvent(type, init))
    }
    pw.fixup(10, 10, 0, 1)
    return [focused, doc.activeElement.id]
  }

  assert.deepEqual(await press('pick'), ['pick', 'field'])
  assert.deepEqual(await press('keep'), ['field', 'field'])
})

test('a hover reaches its target when the real pointer moved over another element meanwhile', () => {
  // Under Xvfb the X pointer rests over the window, and WebKit sends a trusted mouseover to whatever
  // the page moves under it. That is not the driver hovering the target (#3967).
  const { dom, pw } = page('<div id="parked"></div><div id="target"></div>')
  const doc = dom.window.document
  doc.elementFromPoint = () => doc.getElementById('target')
  const overs = []
  doc.addEventListener('mouseover', (event) => overs.push(event.target.id), true)

  pw.watch()
  const init = { bubbles: true, cancelable: true }
  doc.getElementById('parked').dispatchEvent(new dom.window.MouseEvent('mouseover', init))
  pw.fixupHover(10, 10)

  assert.deepEqual(overs, ['parked', 'target'])
})

test('a hover that moves on ends the last one with an out, so the page sees it leave', () => {
  const { dom, pw } = page('<div id="toast"></div><div id="row"></div>')
  const doc = dom.window.document
  let under = 'toast'
  doc.elementFromPoint = () => doc.getElementById(under)
  const seen = []
  for (const type of ['mouseover', 'mouseout', 'pointerover', 'pointerout'])
    doc.addEventListener(
      type,
      (event) => seen.push(`${type} ${event.target.id} ${event.relatedTarget?.id ?? '-'}`),
      true
    )

  pw.fixupHover(10, 10)
  under = 'row'
  pw.fixupHover(10, 40)

  assert.deepEqual(seen, [
    'pointerover toast -',
    'mouseover toast -',
    'pointerout toast row',
    'mouseout toast row',
    'pointerover row toast',
    'mouseover row toast'
  ])
})

/** Blink moves the focus but fires no focus events while its window is in the background. */
function holdFocusEvents(win) {
  const held = (event) => event.stopImmediatePropagation()
  for (const method of ['focus', 'blur']) {
    const native = win.HTMLElement.prototype[method]
    win.HTMLElement.prototype[method] = function () {
      for (const type of ['focus', 'focusin', 'blur', 'focusout'])
        win.addEventListener(type, held, true)
      try {
        native.call(this)
      } finally {
        for (const type of ['focus', 'focusin', 'blur', 'focusout'])
          win.removeEventListener(type, held, true)
      }
    }
  }
}

for (const windowFocused of [true, false]) {
  test(`fill and blur fire one focusin and one focusout ${windowFocused ? 'in a focused window' : 'when the window lacks system focus'}`, () => {
    const { dom, pw } = page('<form id="f"><input id="key"></form>')
    const { fill, focus, blur } = pw
    const win = dom.window
    if (!windowFocused) holdFocusEvents(win)
    const events = []
    const form = win.document.getElementById('f')
    for (const type of ['focusin', 'focusout']) form.addEventListener(type, () => events.push(type))
    const spec = { steps: [{ kind: 'css', selector: '#key' }] }

    assert.equal(fill(spec, 'typed').done, true)
    assert.equal(focus(spec).done, true)
    assert.equal(blur(spec).done, true)
    assert.equal(blur(spec).done, true)

    assert.deepEqual(events, ['focusin', 'focusout'])
  })
}

for (const windowFocused of [true, false]) {
  test(`a click gives its target one focusin and drops it with one focusout ${windowFocused ? 'in a focused window' : 'when the window lacks system focus'}`, async () => {
    // The driver's clicks are synthetic, so the page's own `focus()` is all that moves focus: a
    // field that opens its list `onFocus` stays shut in an app window the OS did not focus (#3967).
    const { dom, pw } = page('<input id="field"><p id="text">Not focusable</p>')
    const win = dom.window
    const doc = win.document
    if (!windowFocused) holdFocusEvents(win)
    const events = []
    for (const type of ['focusin', 'focusout'])
      doc.addEventListener(type, (event) => events.push(`${type} ${event.target.id}`))
    const click = async (target) => {
      doc.elementFromPoint = () => target
      pw.watch()
      const init = { bubbles: true, cancelable: true, button: 0 }
      target.dispatchEvent(new win.MouseEvent('mousedown', init))
      await Promise.resolve()
      for (const type of ['mouseup', 'click']) target.dispatchEvent(new win.MouseEvent(type, init))
      pw.fixup(10, 10, 0, 1)
    }

    await click(doc.getElementById('field'))
    assert.deepEqual(events, ['focusin field'])
    await click(doc.getElementById('text'))
    assert.deepEqual(events, ['focusin field', 'focusout field'])
  })
}

for (const windowFocused of [true, false]) {
  test(`a click that moves focus drops the old field with one focusout first ${windowFocused ? 'in a focused window' : 'when the window lacks system focus'}`, async () => {
    // A task title saves on blur; a click on the editor text below it moved the focus but fired no
    // blur in a background Windows app, so the title stayed in edit mode.
    const { dom, pw } = page('<input id="field"><button id="other">Other</button>')
    const win = dom.window
    const doc = win.document
    if (!windowFocused) holdFocusEvents(win)
    const events = []
    for (const type of ['focusin', 'focusout'])
      doc.addEventListener(type, (event) =>
        events.push(`${type} ${event.target.id} from ${event.relatedTarget?.id ?? '-'}`)
      )
    const click = async (target) => {
      doc.elementFromPoint = () => target
      pw.watch()
      const init = { bubbles: true, cancelable: true, button: 0 }
      target.dispatchEvent(new win.MouseEvent('mousedown', init))
      await Promise.resolve()
      for (const type of ['mouseup', 'click']) target.dispatchEvent(new win.MouseEvent(type, init))
      pw.fixup(10, 10, 0, 1)
    }

    await click(doc.getElementById('field'))
    await click(doc.getElementById('other'))

    assert.deepEqual(events, [
      'focusin field from -',
      'focusout field from other',
      'focusin other from field'
    ])
  })
}

// tauri-plugin-wdio-webdriver 1.5.0 sends its synthetic clicks without the held modifiers.
test('a held modifier reaches the page on the driver click that lacked it, once', () => {
  const { dom, pw } = page('<button id="b">Tag</button>')
  const seen = []
  const button = dom.window.document.getElementById('b')
  button.addEventListener('click', (event) => seen.push([event.metaKey, event.ctrlKey]))
  const click = () =>
    button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))

  pw.hold({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })
  click()
  assert.deepEqual(seen, [[true, false]])

  pw.hold(null)
  click()
  assert.deepEqual(seen, [
    [true, false],
    [false, false]
  ])
})

// WebKitGTK's driver sends a typed key to a contenteditable as keydown and keyup only: the agent
// composer and the note editor got every key and no text (#3545, PR #7276 key trace).
test('a typed key that left no input in a contenteditable inserts its character once', () => {
  const { dom, pw } = page(`
    <div id="box" contenteditable="true"></div>
    <input id="field">`)
  const win = dom.window
  const doc = win.document
  // jsdom has neither; WebKit and Chromium have both.
  Object.defineProperty(win.HTMLElement.prototype, 'isContentEditable', {
    get() {
      return this.getAttribute('contenteditable') === 'true'
    }
  })
  const inserted = []
  doc.execCommand = (command, _ui, value) => {
    inserted.push(`${command}:${value}`)
    return true
  }
  const box = doc.getElementById('box')
  const key = (target, char, { prevent = false, input = false } = {}) => {
    pw.typeKeyStart()
    const down = new win.KeyboardEvent('keydown', { key: char, bubbles: true, cancelable: true })
    if (prevent)
      target.addEventListener('keydown', (event) => event.preventDefault(), { once: true })
    target.dispatchEvent(down)
    if (input)
      target.dispatchEvent(new win.InputEvent('beforeinput', { bubbles: true, data: char }))
    target.dispatchEvent(new win.KeyboardEvent('keyup', { key: char, bubbles: true }))
    return pw.typeKeyEnd(char)
  }

  box.focus()
  assert.equal(doc.activeElement, box)
  assert.equal(key(box, 'r'), true)
  // A driver that inserts the text itself fires `beforeinput`: nothing is added.
  assert.equal(key(box, 'e', { input: true }), false)
  // A key a handler took (a shortcut, the composer's Enter) inserts nothing, as in a browser.
  assert.equal(key(box, 'x', { prevent: true }), false)
  // An input element gets its text from the driver.
  doc.getElementById('field').focus()
  assert.equal(key(doc.getElementById('field'), 'p'), false)
  // An end with no start inserts nothing.
  assert.equal(pw.typeKeyEnd('q'), false)

  assert.deepEqual(inserted, ['insertText:r'])
})

/**
 * A PwBrowser over a jsdom page whose key actions behave as tauri-plugin-wdio-webdriver 1.5.0's
 * (`executor.rs` `dispatch_key_event`): a character key carries the modifiers held in its
 * performActions, a named key (Enter, Escape, the arrows, the modifiers) carries none. After its
 * keydown, Control or Meta with `a` selects all, and a character with no Control, Meta or Alt is
 * appended to the value of a focused input or textarea, wherever its selection is.
 */
function pluginKeyBrowser(dom) {
  const win = dom.window
  const run = (script, args) => new win.Function(script).apply(null, args)
  const FLAGS = {
    '\uE03D': 'metaKey',
    '\uE009': 'ctrlKey',
    '\uE008': 'shiftKey',
    '\uE00A': 'altKey'
  }
  const NAMED = {
    '\uE007': 'Enter',
    '\uE03D': 'Meta',
    '\uE009': 'Control',
    '\uE008': 'Shift',
    '\uE00A': 'Alt'
  }
  return {
    execute: async (script, ...args) => run(script, args),
    executeAsync: (script, ...args) => new Promise((done) => run(script, [...args, done])),
    performActions: async (sources) => {
      const held = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
      for (const { actions } of sources) {
        for (const { type, value } of actions) {
          if (type === 'keyDown' && FLAGS[value]) held[FLAGS[value]] = true
          const named = NAMED[value]
          const target = win.document.activeElement ?? win.document.body
          target.dispatchEvent(
            new win.KeyboardEvent(type === 'keyDown' ? 'keydown' : 'keyup', {
              key: named ?? value,
              bubbles: true,
              cancelable: true,
              ...(named ? {} : held)
            })
          )
          if (type === 'keyDown' && !named) typedByPlugin(target, value, held)
          if (type === 'keyUp' && FLAGS[value]) held[FLAGS[value]] = false
        }
      }
    },
    releaseActions: async () => {}
  }
}

function typedByPlugin(target, char, held) {
  const field = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
  if ((held.metaKey || held.ctrlKey) && char.toLowerCase() === 'a') {
    if (field) target.select()
    return
  }
  if (!field || held.metaKey || held.ctrlKey || held.altKey) return
  const win = target.ownerDocument.defaultView
  const proto = target.tagName === 'INPUT' ? win.HTMLInputElement : win.HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(target, target.value + char)
  target.dispatchEvent(
    new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: char })
  )
}

// The tasks-projects film renamed the status "Review" to "ReviewClient review", and the
// getting-started search read "lisbonterracotta": the plugin appended the typed text after a
// select-all instead of replacing the selection.
test('typing into an input replaces its selection, as a browser does', async () => {
  const dom = new JSDOM(
    '<!doctype html><body><input id="status" value="Review"><textarea id="notes">one two three</textarea></body>',
    { runScripts: 'outside-only' }
  )
  const doc = dom.window.document
  const status = doc.getElementById('status')
  const notes = doc.getElementById('notes')
  const values = []
  status.addEventListener('input', () => values.push(status.value))
  const tab = new Page(pluginKeyBrowser(dom))

  status.focus()
  status.setSelectionRange(status.value.length, status.value.length)
  await tab.keyboard.press('Meta+a')
  await tab.keyboard.type('Client')
  assert.equal(status.value, 'Client')
  // React reads each input event: the old text never shows up in one.
  assert.deepEqual(values, ['C', 'Cl', 'Cli', 'Clie', 'Clien', 'Client'])

  // With the caret at the end, a key appends.
  await tab.keyboard.type(' review')
  assert.equal(status.value, 'Client review')

  // A selection in the middle keeps the text on both sides, and the caret follows the key.
  notes.focus()
  notes.setSelectionRange(4, 7)
  await tab.keyboard.type('2')
  assert.equal(notes.value, 'one 2 three')
  assert.equal(notes.selectionStart, 5)
  await tab.keyboard.type('!')
  assert.equal(notes.value, 'one 2! three')
})

// The demo film's Meta+Enter never filed its inbox item: Enter reached the page with no metaKey (#7563).
test('a chord reaches the page with its modifiers held, once per key', async () => {
  const dom = new JSDOM('<!doctype html><body><button id="b">Note</button></body>', {
    runScripts: 'outside-only'
  })
  const button = dom.window.document.getElementById('b')
  button.focus()
  const seen = []
  dom.window.document.addEventListener('keydown', (event) => {
    if (!['Meta', 'Shift'].includes(event.key))
      seen.push([event.key, event.metaKey, event.shiftKey])
  })
  const tab = new Page(pluginKeyBrowser(dom))

  await tab.keyboard.press('Meta+Enter')
  await tab.keyboard.press('Meta+Shift+k')
  await tab.keyboard.press('Enter')

  assert.deepEqual(seen, [
    ['Enter', true, false],
    ['k', true, true],
    ['Enter', false, false]
  ])
})
