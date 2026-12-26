import { useEffect, useSyncExternalStore } from 'react'
import { useTabIdentity } from '@/contexts/tabs/tab-identity'
import { getActiveContext } from './store'

/**
 * The part of a BlockNote editor the editor commands drive. Method syntax keeps
 * BlockNote's narrower block types assignable.
 */
export interface EditorHandle {
  toggleStyles(styles: Record<string, unknown>): void
  getTextCursorPosition(): { block: unknown } | undefined
  updateBlock(ref: unknown, update: { type: string; props?: Record<string, unknown> }): void
  insertBlocks(blocks: unknown[], ref: unknown, placement: 'after'): void
  undo(): boolean
  redo(): boolean
  focus(): void
  setTextCursorPosition(block: string, placement: 'start' | 'end'): void
  insertInlineContent(content: string[]): void
  readonly domElement?: HTMLElement
}

interface Entry {
  readonly editor: EditorHandle
  /** A portal edits another note; it may be targeted only while it holds focus. */
  readonly focusOnly: boolean
  /** Registration order; breaks ties between editors that were never focused. */
  readonly order: number
  focusedAt: number
}

/** Editors outside any tab (tests) register here and never resolve for a command. */
const NO_TAB = ''

/**
 * Editable editors by the tab they render in. A tab can hold several (the
 * journal shows one per day). After the editor holding focus, only ordinary tab
 * editors can be fallbacks: last focused, then most recently mounted.
 */
const entries = new Map<string, Set<Entry>>()
const listeners = new Set<() => void>()
let clock = 0

function rank(entry: Entry): [number, number] {
  return [entry.focusedAt, entry.order]
}

function newestDefault(candidates: Iterable<Entry>): Entry | undefined {
  let best: Entry | undefined
  for (const entry of candidates) {
    if (entry.focusOnly) continue
    if (!best) best = entry
    else {
      const [bestFocus, bestOrder] = rank(best)
      const [focus, order] = rank(entry)
      if (focus > bestFocus || (focus === bestFocus && order > bestOrder)) best = entry
    }
  }
  return best
}

function notify(): void {
  for (const listener of Array.from(listeners)) listener()
}

function mountedEditors(): Entry[] {
  return [...entries.values()].flatMap((tabEntries) => [...tabEntries])
}

/** A portal's contenteditable can be a DOM descendant of its host editor. */
function editorContaining(candidates: Iterable<Entry>, element: Element | null): Entry | undefined {
  if (!element) return undefined
  let closest: Entry | undefined
  let closestRoot: HTMLElement | undefined
  for (const entry of candidates) {
    const root = entry.editor.domElement
    if (root?.contains(element) && (!closestRoot || closestRoot.contains(root))) {
      closest = entry
      closestRoot = root
    }
  }
  return closest
}

function onFocusIn(event: FocusEvent): void {
  if (!(event.target instanceof Element)) return
  const focused = editorContaining(mountedEditors(), event.target)
  if (focused && !focused.focusOnly) focused.focusedAt = ++clock
  notify()
}

function onFocusOut(): void {
  // Blur can leave the page without a following focusin. Read the new active
  // element after the browser finishes changing focus.
  queueMicrotask(notify)
}

/** Focus in this tab wins. Without it, a portal is never the default editor. */
export function getEditorTarget(tabId: string | null): EditorHandle | undefined {
  if (tabId === null) return undefined
  const candidates = entries.get(tabId)
  if (!candidates) return undefined
  return (editorContaining(candidates, document.activeElement) ?? newestDefault(candidates))?.editor
}

/** The innermost editor holding the element, in any tab. Undo and redo follow current focus. */
export function findEditorContaining(element: Element | null): EditorHandle | undefined {
  return editorContaining(mountedEditors(), element)?.editor
}

function registerEditor(tabId: string, editor: EditorHandle, focusOnly: boolean): () => void {
  let tabEntries = entries.get(tabId)
  if (!tabEntries) {
    tabEntries = new Set()
    entries.set(tabId, tabEntries)
  }
  if (entries.size === 1 && tabEntries.size === 0) {
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
  }
  const entry: Entry = { editor, focusOnly, order: ++clock, focusedAt: 0 }
  tabEntries.add(entry)
  notify()

  return () => {
    tabEntries.delete(entry)
    if (tabEntries.size === 0 && entries.get(tabId) === tabEntries) entries.delete(tabId)
    if (entries.size === 0) {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
    }
    notify()
  }
}

/**
 * Register the editable editor of this subtree as an editor-command target for
 * the tab it renders in. Read-only editors (template preview) pass `null`.
 * Nested editors of a different note opt out of being a fallback target.
 */
export function useEditorTarget(
  editor: EditorHandle | null,
  { focusOnly = false }: { focusOnly?: boolean } = {}
): void {
  const tabId = useTabIdentity()?.tabId ?? NO_TAB

  useEffect(() => {
    if (!editor) return undefined
    return registerEditor(tabId, editor, focusOnly)
  }, [editor, tabId, focusOnly])
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether `tabId` holds an editor a format or insert command could act on. */
export function useHasEditorTarget(tabId: string | null): boolean {
  return useSyncExternalStore(subscribe, () => getEditorTarget(tabId) !== undefined)
}

/**
 * E2E instrumentation: the active tab target, else the focused or newest ordinary
 * editor anywhere. Nothing in the app reads it; commands go through
 * `getEditorTarget`.
 */
Object.defineProperty(window, '__memryActiveEditor', {
  configurable: true,
  get: () =>
    getEditorTarget(getActiveContext().activeTabId) ??
    findEditorContaining(document.activeElement) ??
    newestDefault(mountedEditors())?.editor
})
