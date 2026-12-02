import { chordPendingRef } from './chord-pending-ref'

/**
 * ⌘K as a chord prefix, the VS Code model. ⌘K outside a text field waits up to
 * `PANE_CHORD_TIMEOUT_MS` for a second key. A pane chord key (⌘K ⌘M, ⌘K ⌘→, ...)
 * runs its pane action, Escape cancels, and any other key or the timeout runs what
 * ⌘K alone means (search), handing on the character the key types. The command
 * dispatcher feeds every keydown here ahead of its own commands, and
 * `useChordShortcuts` supplies the pane actions.
 */
export const PANE_CHORD_TIMEOUT_MS = 1000

/** Runs the pane action for the key after ⌘K; false when the key is not a pane chord. */
export type PaneChordRunner = (key: string, shift: boolean) => boolean
/** What ⌘K alone means, given the character typed after it, if any. */
export type PaneChordFallback = (typed: string | null) => void

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt', 'AltGraph', 'OS'])

let runner: PaneChordRunner | null = null
let pending: { fallback: PaneChordFallback | null; timer: ReturnType<typeof setTimeout> } | null =
  null
const listeners = new Set<() => void>()

function setPending(next: typeof pending): void {
  if (pending) clearTimeout(pending.timer)
  pending = next
  chordPendingRef.current = next !== null
  listeners.forEach((listener) => listener())
}

/** Ends the pending chord and returns what ⌘K alone would have run. */
function settle(): PaneChordFallback | null {
  const fallback = pending?.fallback ?? null
  setPending(null)
  return fallback
}

/** The pane actions, while a workspace is mounted. Unregistering cancels a pending chord. */
export function registerPaneChordRunner(run: PaneChordRunner): () => void {
  runner = run
  return () => {
    if (runner !== run) return
    runner = null
    setPending(null)
  }
}

export function isPaneChordPending(): boolean {
  return pending !== null
}

export function subscribePaneChord(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * ⌘K was pressed outside a text field: wait for a chord key instead of running
 * `fallback` now. False when no pane actions are mounted, so ⌘K runs as usual.
 */
export function armPaneChord(fallback: PaneChordFallback | null): boolean {
  if (runner === null) return false
  const timer = setTimeout(() => settle()?.(null), PANE_CHORD_TIMEOUT_MS)
  setPending({ fallback, timer })
  return true
}

/**
 * The keydown after ⌘K. Returns true when the pending chord consumed it. Modifier
 * presses (⌘ held for ⌘M) and a held key's repeats keep the chord pending.
 */
export function takePaneChordKey(e: KeyboardEvent, mac: boolean): boolean {
  if (pending === null || MODIFIER_KEYS.has(e.key)) return false
  if (e.repeat) return true

  const fallback = settle()
  if (e.key === 'Escape') return true
  const metaOrCtrl = mac ? e.metaKey : e.ctrlKey
  if ((metaOrCtrl || e.shiftKey) && runner?.(e.key, e.shiftKey) === true) return true

  const typesCharacter = !e.metaKey && !e.ctrlKey && e.key.length === 1
  fallback?.(typesCharacter ? e.key : null)
  return true
}
