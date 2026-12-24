/**
 * The key a keydown names, across engines. WebKitGTK (Tauri on Linux) reports
 * Shift+Tab (ISO_Left_Tab) as `key: "Unidentified"`, `code: "Tab"`, where
 * Chromium and WebKit on macOS report `key: "Tab"`, so handlers read keys
 * through here instead of `e.key`.
 */

type KeyEvent = Pick<KeyboardEvent, 'key' | 'code'>

const PUNCTUATION_BY_CODE: Record<string, string> = {
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Slash: '/',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Tab: 'Tab'
}

/**
 * The US-layout character printed on a physical key, e.g. `KeyW` -> `w`, or
 * the named key (`Tab`).
 */
export const physicalKey = (code: string): string | null => {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit\d$/.test(code)) return code.slice(5)
  return PUNCTUATION_BY_CODE[code] ?? null
}

/**
 * `e.key` that no chord could name: an Option-composed character on macOS
 * (⌥⌘W reports `∑`), a dead key, a letter from a non-Latin layout, or a key
 * the engine left unnamed (WebKitGTK reports Shift+Tab as `Unidentified`).
 */
export const isComposedKey = (key: string): boolean =>
  key === 'Dead' || key === 'Unidentified' || (key.length === 1 && (key < ' ' || key > '~'))

/**
 * The key a recorded chord should store: `e.key`, unless the layout composed
 * it into a character that would only ever match on the same layout.
 */
export const chordKeyFromEvent = (e: KeyEvent): string =>
  isComposedKey(e.key) ? (physicalKey(e.code) ?? e.key) : e.key

/** Tab or Shift+Tab, including the unidentified Shift+Tab of WebKitGTK. */
export const isTabKey = (e: KeyEvent): boolean => chordKeyFromEvent(e) === 'Tab'
