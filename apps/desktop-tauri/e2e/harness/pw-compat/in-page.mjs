// The code that runs inside the app's webview. `memryPwInstall` is serialized with
// `Function.prototype.toString` and installed as `window.__memryPw`, so it must stay one
// self-contained function with no references to module scope. Plain JavaScript on purpose: the
// bundler of the test runner may rewrite TypeScript functions with helpers the page lacks. The
// unit tests run it in jsdom.

/** @param {Window & typeof globalThis} win */
export function memryPwInstall(win) {
  const doc = win.document

  const norm = (text) => (text == null ? '' : String(text)).replace(/\s+/g, ' ').trim()

  /** Substring match ignores case; `exact` compares the normalized strings; a regex is a regex. */
  function matches(haystack, matcher, exact) {
    if (matcher && typeof matcher === 'object' && matcher.regex) {
      return new RegExp(matcher.regex.source, matcher.regex.flags).test(haystack)
    }
    if (exact) return norm(haystack) === norm(matcher)
    return norm(haystack).toLowerCase().includes(norm(matcher).toLowerCase())
  }

  const textOf = (el) => el.textContent || ''

  // ---- roles and names -----------------------------------------------------------------------

  const INPUT_ROLES = {
    button: 'button',
    submit: 'button',
    reset: 'button',
    image: 'button',
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'slider',
    number: 'spinbutton',
    search: 'searchbox',
    email: 'textbox',
    tel: 'textbox',
    text: 'textbox',
    url: 'textbox',
    password: 'textbox',
    '': 'textbox'
  }

  const TAG_ROLES = {
    button: 'button',
    textarea: 'textbox',
    li: 'listitem',
    ul: 'list',
    ol: 'list',
    nav: 'navigation',
    main: 'main',
    table: 'table',
    tr: 'row',
    td: 'cell',
    th: 'columnheader',
    dialog: 'dialog',
    progress: 'progressbar',
    article: 'article',
    aside: 'complementary',
    hr: 'separator',
    option: 'option',
    form: 'form'
  }

  function roleOf(el) {
    const explicit = (el.getAttribute('role') || '').trim().split(/\s+/)[0]
    if (explicit) return explicit.toLowerCase()
    const tag = el.tagName.toLowerCase()
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : null
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'section') {
      return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : null
    }
    if (tag === 'img') return el.getAttribute('alt') === '' ? 'presentation' : 'img'
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || '').toLowerCase()
      if (type === 'hidden') return null
      if (el.hasAttribute('list') && ['', 'text', 'search', 'email', 'tel', 'url'].includes(type)) {
        return 'combobox'
      }
      return INPUT_ROLES[type] || 'textbox'
    }
    return TAG_ROLES[tag] || null
  }

  const NAME_FROM_CONTENT = new Set([
    'button',
    'link',
    'heading',
    'listitem',
    'option',
    'cell',
    'columnheader',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'checkbox',
    'radio',
    'switch',
    'row',
    'treeitem',
    'img'
  ])

  function labelTexts(el) {
    const texts = []
    if (el.id) {
      for (const label of doc.querySelectorAll('label')) {
        if (label.getAttribute('for') === el.id) texts.push(textOf(label))
      }
    }
    const wrapping = el.closest ? el.closest('label') : null
    if (wrapping) texts.push(textOf(wrapping))
    return texts
  }

  /**
   * The text of a name from content as Playwright computes it: a child element that is not
   * `display: inline` (a block, or a flex item, which the layout blockifies) is set off by spaces.
   */
  function contentText(el) {
    let text = ''
    for (const child of el.childNodes) {
      if (child.nodeType === 3) text += child.nodeValue
      if (child.nodeType !== 1) continue
      const inner = contentText(child)
      const display = win.getComputedStyle(child).display || 'inline'
      text += display !== 'inline' || child.tagName === 'BR' ? ` ${inner} ` : inner
    }
    return text
  }

  function nameOf(el) {
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => doc.getElementById(id))
        .filter(Boolean)
        .map(textOf)
        .join(' ')
      if (norm(text)) return norm(text)
    }
    const aria = el.getAttribute('aria-label')
    if (norm(aria)) return norm(aria)
    const tag = el.tagName.toLowerCase()
    if (['input', 'textarea', 'select'].includes(tag)) {
      const type = (el.getAttribute('type') || '').toLowerCase()
      if (tag === 'input' && ['button', 'submit', 'reset'].includes(type)) {
        const value = el.getAttribute('value')
        if (norm(value)) return norm(value)
        if (type === 'submit') return 'Submit'
        if (type === 'reset') return 'Reset'
      }
      const labels = labelTexts(el).join(' ')
      if (norm(labels)) return norm(labels)
    }
    const alt = el.getAttribute('alt')
    if (norm(alt) && (tag === 'img' || tag === 'area' || tag === 'input')) return norm(alt)
    if (NAME_FROM_CONTENT.has(roleOf(el) || '') && norm(contentText(el)))
      return norm(contentText(el))
    const title = el.getAttribute('title')
    if (norm(title)) return norm(title)
    const placeholder = el.getAttribute('placeholder')
    if (norm(placeholder)) return norm(placeholder)
    return ''
  }

  // ---- visibility ----------------------------------------------------------------------------

  /** Playwright's visible: a non-empty box and no `visibility: hidden`. */
  function isVisible(el) {
    const style = win.getComputedStyle(el)
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
    if (style.display === 'none') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  /** Not rendered at all: `display: none` anywhere up the tree, `hidden`, or `aria-hidden`. */
  function isExcludedFromRoles(el) {
    for (let node = el; node?.nodeType === 1; node = node.parentElement) {
      if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') return true
      if (win.getComputedStyle(node).display === 'none') return true
    }
    return false
  }

  function isDisabled(el) {
    if (el.closest?.('[aria-disabled="true"]')) return true
    if ('disabled' in el && el.disabled) return true
    const fieldset = el.closest ? el.closest('fieldset[disabled]') : null
    return !!fieldset
  }

  // ---- queries -------------------------------------------------------------------------------

  function inDocumentOrder(elements) {
    const unique = [...new Set(elements)]
    return unique.toSorted((a, b) => {
      if (a === b) return 0
      const position = a.compareDocumentPosition(b)
      return position & 4 ? -1 : 1
    })
  }

  const descendants = (contexts) =>
    inDocumentOrder(contexts.flatMap((ctx) => [...ctx.querySelectorAll('*')]))

  function deepestTextMatches(candidates, matcher, exact) {
    const hits = candidates.filter((el) => matches(textOf(el), matcher, exact))
    const set = new Set(hits)
    return hits.filter((el) => ![...el.children].some((child) => set.has(child)))
  }

  /** Top-level commas of a selector list; commas inside quotes, brackets and parens stay. */
  function splitSelectorList(selector) {
    const parts = []
    let depth = 0
    let quote = ''
    let start = 0
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i]
      if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '(' || ch === '[') depth++
      else if (ch === ')' || ch === ']') depth--
      else if (ch === ',' && depth === 0) {
        parts.push(selector.slice(start, i))
        start = i + 1
      }
    }
    parts.push(selector.slice(start))
    return parts.map((part) => part.trim()).filter(Boolean)
  }

  const TEXT_PSEUDO = /:(has-text|text)\(("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\)/g

  const VISIBLE_PSEUDO = /:visible$/

  /**
   * `querySelectorAll` plus Playwright's `:has-text("x")` (the element's text contains x,
   * ignoring case), `:text("x")` (the smallest element whose text contains x) and `:visible`
   * at the end of a selector (the match is visible).
   */
  function queryCss(ctx, selector) {
    const found = []
    for (const part of splitSelectorList(selector)) {
      const texts = []
      const plain = part.replace(TEXT_PSEUDO, (_all, kind, quoted) => {
        texts.push({
          kind,
          text: JSON.parse(quoted.startsWith("'") ? JSON.stringify(quoted.slice(1, -1)) : quoted)
        })
        return ''
      })
      const visibleOnly = VISIBLE_PSEUDO.test(plain.trim())
      const css = plain.trim().replace(VISIBLE_PSEUDO, '')
      let hits = [...ctx.querySelectorAll(css || '*')]
      if (visibleOnly) hits = hits.filter(isVisible)
      for (const { kind, text } of texts) {
        hits = hits.filter((el) => matches(textOf(el), text, false))
        if (kind === 'text') {
          const set = new Set(hits)
          hits = hits.filter((el) => ![...el.children].some((child) => set.has(child)))
        }
      }
      found.push(...hits)
    }
    return found
  }

  function applyStep(contexts, step) {
    switch (step.kind) {
      case 'css':
        return inDocumentOrder(contexts.flatMap((ctx) => queryCss(ctx, step.selector)))
      case 'testid':
        return descendants(contexts).filter((el) => el.getAttribute('data-testid') === step.id)
      case 'role':
        return descendants(contexts).filter((el) => {
          if (roleOf(el) !== step.role.toLowerCase()) return false
          if (isExcludedFromRoles(el)) return false
          return step.name === undefined || matches(nameOf(el), step.name, step.exact)
        })
      case 'text': {
        const all = descendants(contexts).filter(
          (el) =>
            !['script', 'style', 'head', 'title', 'meta', 'link'].includes(el.tagName.toLowerCase())
        )
        return deepestTextMatches(all, step.text, step.exact)
      }
      case 'label':
        return descendants(contexts).filter((el) => {
          if (
            matches(el.getAttribute('aria-label') || '', step.text, step.exact) &&
            el.hasAttribute('aria-label')
          ) {
            return true
          }
          if (!['input', 'textarea', 'select'].includes(el.tagName.toLowerCase())) return false
          return labelTexts(el).some((text) => matches(text, step.text, step.exact))
        })
      case 'placeholder':
        return descendants(contexts).filter(
          (el) =>
            el.hasAttribute('placeholder') &&
            matches(el.getAttribute('placeholder'), step.text, step.exact)
        )
      case 'filter':
        return contexts.filter((el) => {
          if (step.hasText !== undefined && !matches(textOf(el), step.hasText, false)) return false
          if (step.hasNotText !== undefined && matches(textOf(el), step.hasNotText, false))
            return false
          if (step.visible !== undefined && isVisible(el) !== step.visible) return false
          if (step.has !== undefined && step.has.steps.reduce(applyStep, [el]).length === 0)
            return false
          return true
        })
      case 'nth': {
        const element =
          step.index < 0 ? contexts[contexts.length + step.index] : contexts[step.index]
        return element ? [element] : []
      }
      default:
        throw new Error('unknown locator step ' + step.kind)
    }
  }

  /** The elements a locator spec resolves to, in document order. */
  function queryAll(spec) {
    let current = [doc]
    for (const step of spec.steps) current = applyStep(current, step)
    return current[0] === doc && spec.steps.length === 0 ? [doc.documentElement] : current
  }

  // ---- inspection ----------------------------------------------------------------------------

  function boxOf(el) {
    const rect = el.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }

  function isChecked(el) {
    if ('checked' in el && (el.type === 'checkbox' || el.type === 'radio')) return !!el.checked
    return el.getAttribute('aria-checked') === 'true'
  }

  function valueOf(el, kind, arg) {
    switch (kind) {
      case 'visible':
        return isVisible(el)
      case 'enabled':
        return !isDisabled(el)
      case 'checked':
        return isChecked(el)
      case 'focused':
        return doc.activeElement === el
      case 'text':
        return el.textContent
      case 'innerText':
        return el.innerText === undefined ? el.textContent : el.innerText
      case 'value':
        return 'value' in el ? el.value : null
      case 'attr':
        return el.getAttribute(arg)
      case 'class':
        return el.getAttribute('class') || ''
      case 'css':
        return win.getComputedStyle(el).getPropertyValue(arg)
      case 'box':
        return boxOf(el)
      case 'editable':
        return !isDisabled(el) && !el.readOnly
      default:
        throw new Error('unknown inspect kind ' + kind)
    }
  }

  /**
   * `{ count, value }`; `value` is read from the only match and is `undefined` when the locator
   * matches zero or several elements, so callers can tell a missing element from a false value.
   */
  function inspect(spec, kind, arg) {
    const elements = queryAll(spec)
    if (kind === 'count') return { count: elements.length }
    if (kind === 'texts')
      return { count: elements.length, value: elements.map((el) => el.textContent) }
    if (elements.length !== 1) return { count: elements.length }
    const value = valueOf(elements[0], kind, arg)
    return { count: 1, value: value === undefined ? null : value }
  }

  function coverOf(el) {
    const slot = el.closest('[data-slot]')?.getAttribute('data-slot')
    const cls = typeof el.className === 'string' ? el.className.slice(0, 80) : ''
    return `<${el.tagName.toLowerCase()} class="${cls}">${slot ? ` in [data-slot=${slot}]` : ''}`
  }

  /**
   * The state an action waits for. `scroll` brings the element into view when it is off the
   * viewport or covered. `hit` is true when the element is what sits at the centre of its box,
   * which rules out an overlay.
   */
  function target(spec, scroll) {
    const elements = queryAll(spec)
    if (elements.length !== 1) return { count: elements.length }
    const el = elements[0]
    let { box, cx, cy, top, hit } = probe(el)
    // As Playwright, only when needed: centering an element that is already clickable scrolls its
    // container, and a popup anchored inside that container moves under the pointer.
    if (scroll && el.scrollIntoView && !(hit && inViewport(box))) {
      el.scrollIntoView({ block: 'center', inline: 'center' })
      ;({ box, cx, cy, top, hit } = probe(el))
    }
    return {
      count: 1,
      visible: isVisible(el),
      enabled: !isDisabled(el),
      hit,
      // What a failed wait names as the cover: the element on top, or the point off the page.
      cover: hit
        ? undefined
        : top
          ? coverOf(top)
          : `nothing at (${cx}, ${cy}) in ${win.innerWidth}x${win.innerHeight}`,
      box,
      x: cx,
      y: cy
    }
  }

  /** `el`'s box, its centre, and whether `el` is what sits on that centre. */
  function probe(el) {
    const box = boxOf(el)
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    const top = doc.elementFromPoint(cx, cy)
    return { box, cx, cy, top, hit: !!top && (top === el || el.contains(top)) }
  }

  const inViewport = (box) =>
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= win.innerWidth &&
    box.y + box.height <= win.innerHeight

  // ---- actions that run in the page ----------------------------------------------------------

  const nativeSetter = (el) => {
    const proto =
      el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype
    return Object.getOwnPropertyDescriptor(proto, 'value').set
  }

  /**
   * Runs `move` (a native `focus()` or `blur()` of `el`) and fires the focus events it owes when
   * the browser held them back. Blink fires none while its window lacks system focus, which is
   * where the parallel Windows CI apps sit, so an `onBlur` save never ran there (#4547). Focus
   * that `el` takes from another element owes that element its blur first: a task title clicked
   * away from stayed in edit mode. Each event is fired only when the native call moved the focus
   * and did not fire it, so a focused window still sees one of each.
   */
  function moveFocus(el, move, gained) {
    const before = doc.activeElement
    const had = before === el
    const losing = gained && !had && before && before !== doc.body ? before : null
    const fired = new Set()
    const seen = (event) => fired.add(event.type)
    const own = gained ? 'focus' : 'blur'
    el.addEventListener(own, seen, true)
    losing?.addEventListener('blur', seen, true)
    try {
      move()
    } finally {
      el.removeEventListener(own, seen, true)
      losing?.removeEventListener('blur', seen, true)
    }
    if (had === gained || (doc.activeElement === el) !== gained) return
    if (losing && !fired.has('blur')) fireFocusEvents(losing, false, el)
    if (!fired.has(own)) fireFocusEvents(el, gained, losing)
  }

  function fireFocusEvents(el, gained, relatedTarget) {
    const [own, bubbling] = gained ? ['focus', 'focusin'] : ['blur', 'focusout']
    el.dispatchEvent(new win.FocusEvent(own, { relatedTarget }))
    el.dispatchEvent(new win.FocusEvent(bubbling, { bubbles: true, relatedTarget }))
  }

  /** Playwright's fill: focus, replace the whole value, fire `input` (and `change` is left to blur). */
  function fill(spec, text) {
    const elements = queryAll(spec)
    if (elements.length !== 1) return { count: elements.length }
    const el = elements[0]
    moveFocus(el, () => el.focus(), true)
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      nativeSetter(el).call(el, text)
      el.dispatchEvent(new win.Event('input', { bubbles: true }))
      return { count: 1, done: true }
    }
    if (el.isContentEditable) {
      const selection = win.getSelection()
      selection.selectAllChildren(el)
      if (text === '') doc.execCommand('delete')
      else doc.execCommand('insertText', false, text)
      return { count: 1, done: true }
    }
    return {
      count: 1,
      done: false,
      failure: 'element is not an input, textarea or contenteditable'
    }
  }

  function focus(spec) {
    const elements = queryAll(spec)
    if (elements.length !== 1) return { count: elements.length }
    const el = elements[0]
    moveFocus(el, () => el.focus(), true)
    return { count: 1, done: true }
  }

  function blur(spec) {
    const elements = queryAll(spec)
    if (elements.length !== 1) return { count: elements.length }
    const el = elements[0]
    moveFocus(el, () => el.blur(), false)
    return { count: 1, done: true }
  }

  // ---- typing --------------------------------------------------------------------------------

  /**
   * WebKitGTK's driver sends a typed key to a contenteditable as keydown and keyup only, with no
   * `beforeinput` and no text (#3545). A browser inserts the character of a keydown that no
   * handler prevented, as Playwright's `keyboard.type` gets it to do. `typeKeyStart` records the
   * next key's keydown and input events, and `typeKeyEnd` inserts the character when the key left
   * none in a focused contenteditable. A driver that inserts the text itself fires `beforeinput`,
   * and a prevented key (a shortcut, a submit on Enter) inserts nothing.
   *
   * tauri-plugin-wdio-webdriver 1.5.0 types into an input or textarea by appending the character
   * to its value (`executor.rs` `dispatch_regular_key`), ignoring the selection and the caret, so
   * text typed over a select-all came out as "ReviewClient review". A browser replaces the
   * selection. So the keydown cuts the field down to the text before the selection, where an
   * append lands as an insert at the selection, and `typeKeyEnd` puts back the text after it.
   */
  let typing = null

  function typeKeyStart() {
    typeKeyEnd(null)
    const state = { keydown: null, input: false, field: null }
    const onKeydown = (event) => {
      if (state.keydown) return
      state.keydown = event
      if (!event.ctrlKey && !event.metaKey && !event.altKey) state.field = cutAtSelection()
    }
    const onInput = () => {
      state.input = true
    }
    win.addEventListener('keydown', onKeydown, true)
    win.addEventListener('beforeinput', onInput, true)
    win.addEventListener('input', onInput, true)
    state.stop = () => {
      win.removeEventListener('keydown', onKeydown, true)
      win.removeEventListener('beforeinput', onInput, true)
      win.removeEventListener('input', onInput, true)
    }
    typing = state
  }

  function typeKeyEnd(char) {
    const state = typing
    typing = null
    if (!state) return false
    state.stop()
    if (state.field && char !== null) restoreAfterSelection(state.field, char)
    // No keydown at all reads as prevented.
    if (char === null || state.input || state.keydown?.defaultPrevented !== false) return false
    if (!doc.activeElement?.isContentEditable) return false
    doc.execCommand('insertText', false, char)
    return true
  }

  /**
   * Cuts the focused input or textarea down to the text before its selection, with no event, and
   * answers what was cut. Answers null when the caret sits at the end, where an append is right.
   */
  function cutAtSelection() {
    const el = doc.activeElement
    if (el?.tagName !== 'INPUT' && el?.tagName !== 'TEXTAREA') return null
    // null for an input type without a selection (number, email).
    const { selectionStart: start, selectionEnd: end, value } = el
    if (start === null || end === null || (start === end && end === value.length)) return null
    const head = value.slice(0, start)
    nativeSetter(el).call(el, head)
    el.setSelectionRange(start, start)
    return { el, head, tail: value.slice(end) }
  }

  /** Appends the text after the selection once the key put `char` where the selection was. */
  function restoreAfterSelection({ el, head, tail }, char) {
    if (!tail || el.value !== head + char) return
    nativeSetter(el).call(el, head + char + tail)
    el.setSelectionRange(head.length + char.length, head.length + char.length)
    el.dispatchEvent(
      new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: char })
    )
  }

  function scrollIntoView(spec) {
    const elements = queryAll(spec)
    if (elements.length !== 1) return { count: elements.length }
    elements[0].scrollIntoView({ block: 'center', inline: 'center' })
    return { count: 1, done: true }
  }

  const frame = () =>
    new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (!done) {
          done = true
          resolve(undefined)
        }
      }
      win.requestAnimationFrame(finish)
      // A window in the background may not paint; do not wait for it forever.
      win.setTimeout(finish, 50)
    })

  const sameBox = (a, b) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

  /**
   * Playwright's actionability: `target` sampled on three consecutive frames. `stable` is true
   * when the box did not move, which lets the caller act after one round trip.
   */
  async function settle(spec, scroll) {
    const first = target(spec, scroll)
    if (first.count !== 1 || !first.visible) return first
    await frame()
    const second = target(spec, false)
    if (second.count !== 1 || !sameBox(first.box, second.box)) return { ...second, stable: false }
    await frame()
    const third = target(spec, false)
    return { ...third, stable: third.count === 1 && sameBox(second.box, third.box) }
  }

  // ---- what a driver may leave out of a click -----------------------------------------------

  const FOCUSABLE =
    'input, textarea, select, button, a[href], [tabindex], [contenteditable=""], [contenteditable="true"]'
  let seen = {}
  let watching = null
  const POINTER_BEFORE = { mousedown: 'pointerdown', mouseup: 'pointerup' }
  const PRESS_START = new Set(['pointerdown', 'mousedown'])
  const CLICKS = new Set(['click', 'dblclick'])
  const PRESS = new Set([
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'click',
    'dblclick',
    'contextmenu'
  ])

  /**
   * Starts recording which events the driver itself dispatches for the next input. A driver that
   * sends `mousedown` and `mouseup` without pointer events gets them here, just ahead of each and
   * on its target, as a real press orders them: added after the click, a `pointerdown` lands on
   * whatever the click left at the point, such as the outside of a popover the click reshaped.
   *
   * `spec` names the element a locator click aims at, as Playwright's hit-target check does. The
   * driver presses a round trip after `settle` found the element stable, and a late layout shift
   * in that gap moves another element under the point (Windows: the inbox note editor grew 30 px,
   * and the press meant for "File to" switched the type selector to Task). A press that lands
   * outside the element is stopped here, before any handler of the page, and `fixup` reports it.
   * The driver also hit-tests its `click` again, apart from its `mouseup`: a shift between the two
   * sent the click to the chip that moved under the point. A real click goes to what got both
   * `mousedown` and `mouseup`, so when one element still in the page got both, the click is sent
   * there. Any other press keeps the driver's click: a re-render between the two (Base UI options)
   * or a button that moves away on its press ("Start import") is left as the driver sends it.
   * Only the driver's own events are checked: it sends each from its own script, while an event
   * the page fires during one (a label's click on its control, a handler's `el.click()`) arrives
   * before that script's microtasks run. `unwatch` ends the check when the driver fails
   * mid-click and `fixup` never runs.
   */
  function watch(spec) {
    const aimed = spec ? queryAll(spec) : []
    seen = {
      activeBefore: doc.activeElement,
      watching: true,
      aimed: aimed.length === 1 ? aimed[0] : null
    }
    if (watching) return true
    watching = (event) => {
      if (!seen.watching) return
      const nested = seen.dispatching
      if (!nested) {
        const current = seen
        current.dispatching = true
        queueMicrotask(() => {
          current.dispatching = false
        })
      }
      if (seen.aimed && !nested && PRESS.has(event.type)) {
        if (seen.misdirected === undefined && PRESS_START.has(event.type)) {
          seen.misdirected = !(seen.aimed === event.target || seen.aimed.contains(event.target))
        }
        if (event.type === 'mousedown') seen.down = event.target
        if (event.type === 'mouseup') seen.up = event.target
        const clickTarget =
          CLICKS.has(event.type) && seen.down === seen.up && seen.down?.isConnected
            ? seen.down
            : null
        if (seen.misdirected || (clickTarget && clickTarget !== event.target)) {
          event.stopImmediatePropagation()
          event.preventDefault()
          if (!seen.misdirected) redirect(event, clickTarget)
          return
        }
      }
      const pointer = POINTER_BEFORE[event.type]
      if (pointer && !seen[pointer] && typeof win.PointerEvent === 'function') {
        event.target.dispatchEvent(
          new win.PointerEvent(pointer, {
            ...mouseInit(event.clientX, event.clientY, event.button, 0, event.buttons),
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true
          })
        )
      }
      seen[event.type] = true
      if (event.type === 'mouseover') seen.overTarget = event.target
      // A real press moves focus as the default action of `mousedown`: after its handlers, before
      // any frame or timer they start. Base UI's Select opens a frame after the press and closes
      // when its trigger gains focus while open, as it would from the fixup after `mouseup`.
      if (event.type === 'mousedown' && !event.isTrusted) queueMicrotask(() => pressFocus(event))
    }
    for (const type of [
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'click',
      'dblclick',
      'contextmenu',
      'mouseover',
      'pointerover'
    ]) {
      win.addEventListener(type, watching, true)
    }
    return true
  }

  /** Sends a copy of the driver's `event` to `to` instead of where the driver aimed it. */
  function redirect(event, to) {
    const init = {
      ...mouseInit(event.clientX, event.clientY, event.button, event.detail, event.buttons),
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey
    }
    const copy = event.type.startsWith('pointer')
      ? new win.PointerEvent(event.type, {
          ...init,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          isPrimary: event.isPrimary
        })
      : new win.MouseEvent(event.type, init)
    to.dispatchEvent(copy)
  }

  /** Ends the current click's checks without the fixup, for a click the driver failed. */
  function unwatch() {
    seen.watching = false
    return true
  }

  let held = null
  let holding = null
  const redispatched = new WeakSet()

  /**
   * The modifiers a click or a key chord holds (`{ metaKey, ctrlKey, shiftKey, altKey }`, or null
   * once it is done). tauri-plugin-wdio-webdriver 1.5.0 builds its synthetic mouse and pointer
   * events without the held modifiers, and its named keys (Enter, Escape, Backspace, the arrows)
   * too; only a character key gets them. So a Cmd click reads as a plain one and Cmd+Enter as
   * Enter (#7563). While modifiers are held, each such event the driver sends is stopped and sent
   * again with them. A modifier key's own events are left as the driver sent them.
   */
  function hold(modifiers) {
    held = modifiers
    if (holding) return true
    holding = (event) => {
      if (!held || event.isTrusted || redispatched.has(event)) return
      if (Object.keys(held).every((flag) => event[flag] === held[flag])) return
      const key = event.type.startsWith('key')
      if (key && ['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return
      event.stopImmediatePropagation()
      event.preventDefault()
      const copy = key
        ? new win.KeyboardEvent(event.type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: win,
            key: event.key,
            code: event.code,
            location: event.location,
            repeat: event.repeat,
            ...held
          })
        : event.type.startsWith('pointer')
          ? new win.PointerEvent(event.type, {
              ...mouseInit(event.clientX, event.clientY, event.button, event.detail, event.buttons),
              ...held,
              pointerId: event.pointerId,
              pointerType: event.pointerType,
              isPrimary: event.isPrimary
            })
          : new win.MouseEvent(event.type, {
              ...mouseInit(event.clientX, event.clientY, event.button, event.detail, event.buttons),
              ...held
            })
      redispatched.add(copy)
      event.target.dispatchEvent(copy)
    }
    for (const type of [
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'click',
      'keydown',
      'keyup'
    ]) {
      win.addEventListener(type, holding, true)
    }
    return true
  }

  function mouseInit(x, y, button, detail, buttons) {
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: x,
      clientY: y,
      button,
      buttons,
      detail
    }
  }

  /**
   * Focuses what a press on `el` focuses, or blurs the focus when nothing there takes it. The
   * driver's press is synthetic, so this native call is the only thing that moves focus, and in a
   * window without system focus it fires no event: `moveFocus` fires them (#3967).
   */
  function focusAt(el) {
    const focusable = el.closest(FOCUSABLE)
    if (focusable) {
      if (doc.activeElement !== focusable) moveFocus(focusable, () => focusable.focus(), true)
    } else if (doc.activeElement && doc.activeElement !== doc.body) {
      const active = doc.activeElement
      moveFocus(active, () => active.blur(), false)
    }
  }

  /**
   * Runs once the driver's `mousedown` reached every handler. A cancelled press keeps focus where
   * it is; either way the press has settled focus, and the fixup leaves it to the page.
   */
  function pressFocus(event) {
    seen.pressFocused = true
    if (event.defaultPrevented || event.button !== 0) return
    if (doc.activeElement === seen.activeBefore) focusAt(event.target)
  }

  /**
   * Some embedded drivers (macOS WKWebView) dispatch synthetic `mousedown`, `mouseup` and `click`
   * only. Add what a real click does and was not seen: pointer events, focus, `dblclick` and
   * `contextmenu`. Idempotent against drivers that already did it. A real click moves focus on
   * `mousedown`, before any handler runs, so focus a handler moved during the click is left where
   * it put it.
   */
  function fixup(x, y, button, clickCount) {
    seen.watching = false
    if (seen.misdirected) return 'misdirected'
    const el = doc.elementFromPoint(x, y)
    if (!el) return false
    const buttons = button === 0 ? 1 : button === 2 ? 2 : 4
    if (!seen.pointerdown && typeof win.PointerEvent === 'function') {
      const init = {
        ...mouseInit(x, y, button, 0, buttons),
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true
      }
      el.dispatchEvent(new win.PointerEvent('pointerdown', init))
      el.dispatchEvent(new win.PointerEvent('pointerup', { ...init, buttons: 0 }))
    }
    if (button === 0 && !seen.pressFocused && doc.activeElement === seen.activeBefore) focusAt(el)
    if (clickCount >= 2 && !seen.dblclick) {
      el.dispatchEvent(new win.MouseEvent('dblclick', mouseInit(x, y, button, 2, 0)))
    }
    if (button === 2 && !seen.contextmenu) {
      el.dispatchEvent(new win.MouseEvent('contextmenu', mouseInit(x, y, button, 0, 0)))
    }
    return true
  }

  let hovered = null

  /**
   * Adds the over and out events a driver left out of a pointer move: out on what the last added
   * over hovered, over on the new target, each naming the other as its related target, which is
   * how React derives enter and leave. Without the out a hover never ends (a sonner toast stays
   * expanded and never times out). Only an over on the target counts as the driver's: under Xvfb
   * the parked X pointer gets trusted overs on whatever moves under it (#3967). A driver that
   * sends its own over sends its own out.
   */
  function fixupHover(x, y) {
    seen.watching = false
    const el = doc.elementFromPoint(x, y)
    if (!el || el === hovered) return false
    if (seen.overTarget === el) {
      hovered = null
      return false
    }
    const from = hovered?.isConnected ? hovered : null
    hovered = el
    const send = (on, type, relatedTarget) => {
      const init = { ...mouseInit(x, y, 0, 0, 0), relatedTarget }
      if (typeof win.PointerEvent === 'function') {
        on.dispatchEvent(
          new win.PointerEvent(`pointer${type}`, {
            ...init,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true
          })
        )
      }
      on.dispatchEvent(new win.MouseEvent(`mouse${type}`, init))
    }
    if (from) send(from, 'out', el)
    send(el, 'over', from)
    return true
  }

  win.__memryPw = {
    queryAll,
    inspect,
    target,
    settle,
    watch,
    unwatch,
    hold,
    fixup,
    fixupHover,
    fill,
    focus,
    blur,
    typeKeyStart,
    typeKeyEnd,
    scrollIntoView,
    roleOf,
    nameOf
  }
  return win.__memryPw
}

/** The script that installs the helpers once per page load. */
export const INSTALL_SCRIPT = `if (!window.__memryPw) { (${memryPwInstall.toString()})(window); }`
