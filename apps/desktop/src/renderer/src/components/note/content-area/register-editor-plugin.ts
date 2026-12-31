import { yUndoPluginKey } from 'y-prosemirror'
import type { EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import type * as Y from 'yjs'

/**
 * Registering a ProseMirror plugin on a live editor kills collaborative undo.
 *
 * ProseMirror rebuilds every plugin VIEW whenever `state.plugins` changes
 * identity, which `registerPlugin` / `unregisterPlugin` both do, and
 * y-prosemirror's yUndo view destroys the shared `Y.UndoManager` on teardown.
 * `reconfigure` keeps plugin STATE, so the view created in its place hands back
 * that same, already-destroyed manager: it is off the doc's `afterTransaction`
 * and out of its own `trackedOrigins`, so nothing is captured again and Ctrl+Z
 * is a silent no-op for the rest of the session — on every surface, because the
 * manager belongs to the note's Y.Doc, not to the plugin.
 *
 * Re-arming is the exact inverse of `UndoManager.destroy()`. The replacement
 * view re-adds its own `stack-item-*` listeners to the same instance, so those
 * are not ours to restore.
 */
export function rearmUndoManager(undoManager: Y.UndoManager | undefined): boolean {
  const handler = (undoManager as UndoManagerInternals | undefined)?.afterTransactionHandler
  if (!undoManager || !handler) return false

  undoManager.trackedOrigins.add(undoManager)
  // `off` first: a manager that was never destroyed must not end up with the
  // handler registered twice, which would double every stack item.
  undoManager.doc.off('afterTransaction', handler)
  undoManager.doc.on('afterTransaction', handler)
  return true
}

/** The one private field we depend on — see `rearmUndoManager`. */
interface UndoManagerInternals {
  afterTransactionHandler?: (transaction: Y.Transaction) => void
}

interface TiptapEditorLike {
  isDestroyed?: boolean
  state?: EditorState
  registerPlugin?: (
    plugin: Plugin,
    handlePlugins?: (plugin: Plugin, plugins: Plugin[]) => Plugin[]
  ) => void
  unregisterPlugin?: (nameOrPluginKey: unknown) => void
}

function hasTiptapEditor(editor: unknown): editor is { _tiptapEditor?: TiptapEditorLike } {
  return typeof editor === 'object' && editor !== null
}

function getTiptapEditor(editor: unknown): TiptapEditorLike | undefined {
  const tiptap = hasTiptapEditor(editor) ? editor._tiptapEditor : undefined
  if (!tiptap?.registerPlugin || !tiptap?.unregisterPlugin) return undefined
  return tiptap
}

/** True when a plugin with `key` is already registered on the editor's ProseMirror state. */
export function hasEditorPlugin(editor: unknown, key: PluginKey): boolean {
  const state = hasTiptapEditor(editor) ? editor._tiptapEditor?.state : undefined
  if (!state || typeof state !== 'object' || !('config' in state) || !state.config) return false
  return Boolean(typeof key?.get === 'function' && key.get(state))
}

export function rearmEditorUndoManager(tiptap: TiptapEditorLike | undefined): void {
  // Tiptap keeps the last state after unmount. That view must not capture another pane's edits.
  const state = tiptap?.state
  if (!state || tiptap.isDestroyed) return
  rearmUndoManager(yUndoPluginKey.getState(state)?.undoManager)
}

function collectPluginKeys(plugins: readonly Plugin[]): PluginKey[] {
  return plugins.map(({ spec }) => {
    if (!spec.key) throw new Error('Grouped editor plugins require a PluginKey')
    return spec.key
  })
}

/** Append plugins with one lifetime in a single view rebuild, including on teardown. */
export function registerEditorPlugins(editor: unknown, plugins: [Plugin, ...Plugin[]]) {
  return registerEditorPluginBatch(editor, { append: plugins })
}

/**
 * Register any mix of prepended and appended plugins in a single `reconfigure`,
 * and unregister them together in a single `reconfigure` on teardown.
 *
 * `prepend` keeps the array's exact front-to-back order ahead of existing plugins.
 */
export function registerEditorPluginBatch(
  editor: unknown,
  batch: { prepend?: readonly Plugin[]; append?: readonly Plugin[] }
): (() => void) | undefined {
  const tiptap = getTiptapEditor(editor)
  if (!tiptap) return undefined

  const prepend = batch.prepend ?? []
  const append = batch.append ?? []
  const first = prepend[0] ?? append[0]
  if (!first) return undefined

  const keys = collectPluginKeys([...prepend, ...append])
  tiptap.registerPlugin?.(first, (_, existing) => [...prepend, ...existing, ...append])
  return finishRegistration(tiptap, keys)
}

function finishRegistration(tiptap: TiptapEditorLike, keys: PluginKey | PluginKey[] | undefined) {
  rearmEditorUndoManager(tiptap)

  return () => {
    tiptap.unregisterPlugin?.(keys)
    rearmEditorUndoManager(tiptap)
  }
}

/**
 * Register a ProseMirror plugin on a mounted BlockNote editor and return the
 * matching cleanup, with collaborative undo kept alive across both halves.
 *
 * Returns `undefined` when the editor has no tiptap instance to register on, so
 * callers can `return` it straight out of an effect.
 */
export function registerEditorPlugin(
  editor: unknown,
  plugin: Plugin,
  handlePlugins?: (plugin: Plugin, plugins: Plugin[]) => Plugin[]
): (() => void) | undefined {
  const tiptap = getTiptapEditor(editor)
  if (!tiptap) return undefined

  // Passed through positionally rather than as an explicit `undefined`, so the
  // call reaching tiptap is byte-identical to the hand-written ones this
  // replaced (its default arg appends; some callers must prepend instead).
  if (handlePlugins) tiptap.registerPlugin?.(plugin, handlePlugins)
  else tiptap.registerPlugin?.(plugin)
  return finishRegistration(tiptap, plugin.spec.key)
}
