/**
 * An editor refuses its own changes of the document while the window holds typing for an outside
 * edit of the note (`sync/typing-hold.ts`): typing made before the edit's frame arrives would land
 * in blocks the edit deletes, and be lost. Updates from the document (the edit itself, another
 * window's) still apply, and a composition is never cut: the hold waits for it to end before it
 * starts, and the transactions of one that still ran then pass. A composition that begins during
 * the hold is held like typing: had its text reached the document, it would land in blocks the
 * edit deletes. A refused transaction leaves the IME's text in the DOM and the composition
 * running, and ProseMirror reads the block again at the composition's next change or end, so the
 * text goes in after the release. Other refused changes (keystrokes, a paste) are queued and
 * replayed once the hold ends, over the edit (`refused-typing.ts`); when the editor closes during
 * the hold, they go into the document then, with no editor. Undo and redo write the
 * document directly, past the filter, so they do nothing while held. When the edit's frame applies, the editor keeps its selection where
 * it was, mapped through the edit (`outside-edit-selection.ts`).
 *
 * @module note/content-area/typing-hold-plugin
 */

import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Transform } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { ySyncPluginKey, yUndoPluginKey } from 'y-prosemirror'
import type * as Y from 'yjs'
import type { TypingHold } from '@/sync/typing-hold'
import { createLogger } from '@/lib/logger'
import { selectionThroughOutsideEdit } from './outside-edit-selection'
import { RefusedTyping } from './refused-typing'

const log = createLogger('TypingHold')

interface PendingComposition {
  currentDoc: Node
  transform: Transform
  composingBlockId: string | null
}

export function createTypingHoldPlugin(hold: TypingHold): Plugin {
  let view: EditorView | null = null
  let views = 0
  let compositionBase: Node | null = null
  let pendingComposition: PendingComposition | null = null
  const refused = new RefusedTyping()
  return new Plugin({
    key: new PluginKey('typingHold'),
    view(editorView) {
      view = editorView
      views++
      const undoManager: Y.UndoManager | undefined = yUndoPluginKey.getState(
        editorView.state
      )?.undoManager
      const fragment: Y.XmlFragment | undefined = ySyncPluginKey.getState(editorView.state)?.type
      const restoreUndo = undoManager && holdUndo(undoManager, hold)
      const stopBeforeFeed = hold.onBeforeFeed(() => {
        if (compositionBase === null || view === null) return
        pendingComposition = captureCompositionDiff(
          compositionBase,
          view.state.doc,
          view.state.selection.head
        )
        compositionBase = null
      })
      const stopAfterFeed = hold.onAfterFeed((external) => {
        const pending = pendingComposition
        pendingComposition = null
        if (pending === null || view === null || view.isDestroyed) return
        if (view.state.doc === pending.currentDoc) return
        const blockGone =
          pending.composingBlockId !== null
            ? !hasBlockContainerId(view.state.doc, pending.composingBlockId)
            : external
        if (!blockGone) return
        const rescue = new RefusedTyping()
        rescue.add(pending.transform)
        const replay = rescue.replay(view.state)
        if (replay) view.dispatch(replay)
      })
      const stopAfterSettled = hold.onAfterCompositionSettled(() => {
        if (!hold.composing) compositionBase = null
      })
      const stopReplay = hold.onRelease(() => {
        const replay = view && refused.replay(view.state)
        if (replay) view?.dispatch(replay)
      })
      return {
        destroy() {
          const shouldEnd = view?.composing === true || (compositionBase !== null && hold.composing)
          view = null
          compositionBase = null
          pendingComposition = null
          restoreUndo?.()
          stopBeforeFeed()
          stopAfterFeed()
          stopAfterSettled()
          stopReplay()
          // An editor that goes mid-composition must not leave the hold waiting for its end.
          if (shouldEnd) hold.compositionEnded(false)
          // A reconfigured state makes the plugin's view again at once, and that one replays the
          // queue. No new view means the plugin went: the editor closed, or it stays without it.
          // The queue then goes into the document when the hold ends, which the note's binding
          // waits for (`YjsIpcProvider.disconnect`).
          const made = views
          queueMicrotask(() => {
            if (views !== made || refused.size === 0) return
            if (hold.held && fragment) {
              const stop = hold.onRelease(() => {
                stop()
                // A throw would skip the release's later listeners, the closing note's binding among them.
                try {
                  refused.writeTo(fragment)
                } catch (error) {
                  log.error('Typing held for an outside edit did not go in after its editor', {
                    dropped: refused.clear(),
                    error
                  })
                }
              })
              return
            }
            log.warn('Typing refused by a hold went with its editor plugin', {
              dropped: refused.clear()
            })
          })
        }
      }
    },
    filterTransaction(tr) {
      if (!hold.held || !tr.docChanged || tr.getMeta(ySyncPluginKey)?.isChangeOrigin === true) {
        return true
      }
      const composition = tr.getMeta('composition') !== undefined || view?.composing === true
      if (composition) {
        if (hold.takesComposition) return true
        // After compositionend while still held, ProseMirror will not re-read the DOM: queue the
        // final committed text so it replays on release instead of being dropped (#4109).
        if (
          view?.composing !== true &&
          tr.getMeta('composition') !== undefined &&
          tr.getMeta('appendedTransaction') === undefined
        ) {
          refused.add(tr)
        }
        return false
      }
      // A change another plugin appends to an update of the document is not typing; it stays
      // refused.
      if (tr.getMeta('appendedTransaction') === undefined) refused.add(tr)
      return false
    },
    // Only the edit's own transaction: ProseMirror calls this again for those other plugins append
    // to it (the anchor plugin moving a caret out of a hidden ` ^anchor`), and mapping the old
    // selection over theirs would undo it, and they would redo it, forever.
    appendTransaction(trs, before, after) {
      if (!hold.feedingEdit || !trs.some((tr) => tr.getMeta(ySyncPluginKey)?.isChangeOrigin)) {
        return null
      }
      const selection = selectionThroughOutsideEdit(before.selection, before.doc, after.doc)
      if (selection.eq(after.selection)) return null
      return after.tr.setSelection(selection).setMeta('addToHistory', false)
    },
    props: {
      handleDOMEvents: {
        compositionstart: () => {
          if (compositionBase === null && view !== null) compositionBase = view.state.doc
          hold.compositionStarted()
          return false
        },
        compositionend: () => {
          hold.compositionEnded(true)
          return false
        }
      }
    }
  })
}

function captureCompositionDiff(
  base: Node,
  currentDoc: Node,
  selectionHead: number
): PendingComposition | null {
  const start = base.content.findDiffStart(currentDoc.content)
  if (start === null) return null
  const end = base.content.findDiffEnd(currentDoc.content)
  if (end === null) return null
  const overlap = Math.max(0, start - Math.min(end.a, end.b))
  const transform = new Transform(base).replace(
    start,
    end.a + overlap,
    currentDoc.slice(start, end.b + overlap)
  )
  if (!transform.docChanged) return null
  const composingBlockId =
    enclosingBlockContainerId(base, start) ?? enclosingBlockContainerId(currentDoc, selectionHead)
  return { currentDoc, transform, composingBlockId }
}

function enclosingBlockContainerId(doc: Node, pos: number): string | null {
  const $pos = doc.resolve(Math.min(pos, doc.content.size))
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const node = $pos.node(depth)
    if (node.type.name === 'blockContainer') {
      const id = node.attrs.id
      return typeof id === 'string' && id !== '' ? id : null
    }
  }
  return null
}

function hasBlockContainerId(doc: Node, id: string): boolean {
  let found = false
  doc.descendants((node) => {
    if (found) return false
    if (node.type.name === 'blockContainer' && node.attrs.id === id) {
      found = true
      return false
    }
    return !node.isTextblock
  })
  return found
}

/** Makes `undoManager`'s undo and redo do nothing while `hold` is held; returns the undo of that. */
function holdUndo(undoManager: Y.UndoManager, hold: TypingHold): () => void {
  const undo = undoManager.undo.bind(undoManager)
  const redo = undoManager.redo.bind(undoManager)
  const heldUndo = (): ReturnType<typeof undo> => (hold.held ? null : undo())
  const heldRedo = (): ReturnType<typeof redo> => (hold.held ? null : redo())
  undoManager.undo = heldUndo
  undoManager.redo = heldRedo
  return () => {
    if (undoManager.undo === heldUndo) undoManager.undo = undo
    if (undoManager.redo === heldRedo) undoManager.redo = redo
  }
}
