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

import { Fragment, type Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Transform } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { initProseMirrorDoc, ySyncPluginKey, yUndoPluginKey } from 'y-prosemirror'
import type * as Y from 'yjs'
import type { TypingHold } from '@/sync/typing-hold'
import { createLogger } from '@/lib/logger'
import { selectionThroughOutsideEdit } from './outside-edit-selection'
import { RefusedTyping } from './refused-typing'

const log = createLogger('TypingHold')

/**
 * Pre-composition base document shared across every pane attached to one `TypingHold` during an
 * unbroken composition batch (including back-to-back handoffs inside the 50 ms settle window).
 */
const batchBases = new WeakMap<TypingHold, Node>()

interface BlockDiffEntry {
  blockId: string | null
  transform: Transform
}

interface PendingComposition {
  base: Node
  currentDoc: Node
  entries: readonly BlockDiffEntry[]
}

export const TYPING_HOLD_PLUGIN_KEY = new PluginKey('typingHold')

export function createTypingHoldPlugin(hold: TypingHold): Plugin {
  const owner = Symbol('typingHoldComposer')
  let view: EditorView | null = null
  let views = 0
  let pendingComposition: PendingComposition | null = null
  const refused = new RefusedTyping()
  return new Plugin({
    key: TYPING_HOLD_PLUGIN_KEY,
    view(editorView) {
      view = editorView
      views++
      const undoManager: Y.UndoManager | undefined = yUndoPluginKey.getState(
        editorView.state
      )?.undoManager
      const fragment: Y.XmlFragment | undefined = ySyncPluginKey.getState(editorView.state)?.type
      const restoreUndo = undoManager && holdUndo(undoManager, hold)
      const stopBeforeFeed = hold.onBeforeFeed(() => {
        if (!hold.isActiveComposer(owner) || view === null) return
        const base = batchBases.get(hold)
        if (base === undefined) return
        pendingComposition = captureCompositionDiff(base, view.state.doc, view.state.selection.head)
        batchBases.delete(hold)
      })
      const stopAfterFeed = hold.onAfterFeed((external) => {
        const pending = pendingComposition
        pendingComposition = null
        if (pending === null || view === null || view.isDestroyed) return
        const rescue = buildRescueTyping(pending, view.state.doc, external)
        const replay = rescue?.replay(view.state)
        if (replay) view.dispatch(replay)
      })
      const stopAfterSettled = hold.onAfterCompositionSettled(() => {
        if (!hold.composing) batchBases.delete(hold)
      })
      const stopReplay = hold.onRelease(() => {
        const replay = view && refused.replay(view.state)
        if (replay) view?.dispatch(replay)
      })
      return {
        destroy() {
          const currentView = view
          const isComposingNow = currentView?.composing === true
          const ownsComposition = hold.isActiveComposer(owner)
          const shouldEnd =
            (ownsComposition && hold.composing) || (isComposingNow && hold.canEndComposition(owner))
          let pendingOnDestroy: PendingComposition | null = null
          if (shouldEnd) {
            const base = batchBases.get(hold)
            if (!isComposingNow && base !== undefined && currentView !== null) {
              pendingOnDestroy = captureCompositionDiff(
                base,
                currentView.state.doc,
                currentView.state.selection.head
              )
            }
            batchBases.delete(hold)
          }
          view = null
          pendingComposition = null
          restoreUndo?.()
          stopBeforeFeed()
          stopAfterFeed()
          stopAfterSettled()
          stopReplay()
          // An editor that goes mid-composition or inside its settle window must not leave the
          // hold waiting, and must rescue committed text or refused typing if ending composition
          // synchronously drains a deferred outside edit or release.
          if (shouldEnd) {
            if (fragment && (pendingOnDestroy !== null || refused.size > 0)) {
              const stopTempAfterFeed = hold.onAfterFeed((external) => {
                const pending = pendingOnDestroy
                pendingOnDestroy = null
                if (pending === null) return
                try {
                  const { doc } = initProseMirrorDoc(fragment, pending.base.type.schema)
                  buildRescueTyping(pending, doc, external)?.writeTo(fragment)
                } catch (error) {
                  log.error('Committed composition text did not go in after its editor', { error })
                }
              })
              const stopTempRelease = hold.onRelease(() => {
                if (refused.size === 0) return
                try {
                  refused.writeTo(fragment)
                } catch (error) {
                  log.error('Typing held for an outside edit did not go in after its editor', {
                    dropped: refused.clear(),
                    error
                  })
                }
              })
              try {
                hold.compositionEnded(false, owner)
              } finally {
                stopTempAfterFeed()
                stopTempRelease()
              }
            } else {
              hold.compositionEnded(false, owner)
            }
          }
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
          if (!batchBases.has(hold) && view !== null) batchBases.set(hold, view.state.doc)
          hold.compositionStarted(owner)
          return false
        },
        compositionend: () => {
          hold.compositionEnded(true, owner)
          return false
        }
      }
    }
  })
}

function buildRescueTyping(
  pending: PendingComposition,
  targetDoc: Node,
  external: boolean
): RefusedTyping | null {
  if (targetDoc === pending.currentDoc || targetDoc.eq(pending.currentDoc)) return null
  const rescue = new RefusedTyping()
  for (const entry of pending.entries) {
    const lost = entry.blockId !== null ? !hasBlockContainerId(targetDoc, entry.blockId) : external
    if (lost) rescue.add(entry.transform)
  }
  return rescue.size > 0 ? rescue : null
}

function captureCompositionDiff(
  base: Node,
  currentDoc: Node,
  selectionHead: number
): PendingComposition | null {
  // Two panes on the same Y.Doc own distinct ProseMirror Schema instances; normalize across panes
  // so NodeType/MarkType checks and Transform steps match `currentDoc`'s schema.
  const normalizedBase =
    base.type.schema === currentDoc.type.schema
      ? base
      : currentDoc.type.schema.nodeFromJSON(base.toJSON())
  if (normalizedBase === currentDoc || normalizedBase.eq(currentDoc)) return null
  const entries: BlockDiffEntry[] = []
  collectDiffEntries(
    normalizedBase,
    currentDoc,
    0,
    0,
    normalizedBase,
    currentDoc,
    selectionHead,
    entries
  )
  if (entries.length === 0) return null
  return { base: normalizedBase, currentDoc, entries }
}

function collectDiffEntries(
  baseNode: Node,
  currNode: Node,
  baseContentStart: number,
  currContentStart: number,
  baseDoc: Node,
  currDoc: Node,
  selectionHead: number,
  out: BlockDiffEntry[]
): void {
  if (baseNode === currNode || baseNode.eq(currNode)) return
  if (hasBlockContainerChildren(baseNode) && hasBlockContainerChildren(currNode)) {
    diffBlockContainerList(
      baseNode,
      currNode,
      baseContentStart,
      currContentStart,
      baseDoc,
      currDoc,
      out
    )
    return
  }
  if (
    baseNode.childCount === currNode.childCount &&
    baseNode.childCount > 0 &&
    hasNonTextblockContainer(baseNode) &&
    childrenMatchMarkup(baseNode, currNode)
  ) {
    let basePos = baseContentStart
    let currPos = currContentStart
    for (let i = 0; i < baseNode.childCount; i++) {
      const baseChild = baseNode.child(i)
      const currChild = currNode.child(i)
      if (!baseChild.eq(currChild)) {
        collectDiffEntries(
          baseChild,
          currChild,
          basePos + 1,
          currPos + 1,
          baseDoc,
          currDoc,
          selectionHead,
          out
        )
      }
      basePos += baseChild.nodeSize
      currPos += currChild.nodeSize
    }
    return
  }
  const entry = diffFragmentRange(
    baseNode.content,
    currNode.content,
    baseContentStart,
    currContentStart,
    baseDoc,
    currDoc,
    (fromA) =>
      enclosingBlockContainerId(baseDoc, fromA) ?? enclosingBlockContainerId(currDoc, selectionHead)
  )
  if (entry) out.push(entry)
}

function diffBlockContainerList(
  baseGroup: Node,
  currGroup: Node,
  baseStart: number,
  currStart: number,
  baseDoc: Node,
  currDoc: Node,
  out: BlockDiffEntry[]
): void {
  const baseOffsets = childOffsets(baseGroup, baseStart)
  const currOffsets = childOffsets(currGroup, currStart)
  const currIndexById = new Map<string, number>()
  for (let j = 0; j < currGroup.childCount; j++) {
    const id = blockContainerId(currGroup.child(j))
    if (id !== null && !currIndexById.has(id)) currIndexById.set(id, j)
  }
  const matches: Array<[number, number]> = []
  let lastJ = -1
  for (let i = 0; i < baseGroup.childCount; i++) {
    const id = blockContainerId(baseGroup.child(i))
    if (id === null) continue
    const j = currIndexById.get(id)
    if (j !== undefined && j > lastJ) {
      matches.push([i, j])
      lastJ = j
    }
  }
  matches.push([baseGroup.childCount, currGroup.childCount])
  let prevI = 0
  let prevJ = 0
  for (const [i, j] of matches) {
    if (prevI < i || prevJ < j) {
      // Anchor insertions/replacements on the first introduced block id (present after a normal
      // Yjs merge, absent after replace_doc_body). Pure deletions leave blockId null so rescue
      // only replays them on external replace_doc_body, never double-deleting on CRDT merges.
      let anchorId: string | null = null
      for (let k = prevJ; k < j && anchorId === null; k++) {
        anchorId = blockContainerId(currGroup.child(k))
      }
      const transform = new Transform(baseDoc).replace(
        baseOffsets[prevI],
        baseOffsets[i],
        currDoc.slice(currOffsets[prevJ], currOffsets[j])
      )
      if (transform.docChanged) out.push({ blockId: anchorId, transform })
    }
    if (i < baseGroup.childCount && j < currGroup.childCount) {
      const baseBlock = baseGroup.child(i)
      const currBlock = currGroup.child(j)
      if (baseBlock !== currBlock && !baseBlock.eq(currBlock)) {
        diffBlockContainer(
          baseBlock,
          currBlock,
          baseOffsets[i],
          currOffsets[j],
          baseDoc,
          currDoc,
          out
        )
      }
    }
    prevI = i + 1
    prevJ = j + 1
  }
}

function diffBlockContainer(
  baseBlock: Node,
  currBlock: Node,
  baseBlockPos: number,
  currBlockPos: number,
  baseDoc: Node,
  currDoc: Node,
  out: BlockDiffEntry[]
): void {
  const id = blockContainerId(baseBlock)
  if (!sameNodeMarkup(baseBlock, currBlock)) {
    const transform = new Transform(baseDoc).replace(
      baseBlockPos,
      baseBlockPos + baseBlock.nodeSize,
      currDoc.slice(currBlockPos, currBlockPos + currBlock.nodeSize)
    )
    if (transform.docChanged) out.push({ blockId: id, transform })
    return
  }
  const baseNested =
    baseBlock.childCount >= 2 && baseBlock.lastChild?.type.name === 'blockGroup'
      ? baseBlock.lastChild
      : null
  const currNested =
    currBlock.childCount >= 2 && currBlock.lastChild?.type.name === 'blockGroup'
      ? currBlock.lastChild
      : null
  if (baseNested !== null && currNested !== null && sameNodeMarkup(baseNested, currNested)) {
    const basePrefix = Fragment.from(
      Array.from({ length: baseBlock.childCount - 1 }, (_, k) => baseBlock.child(k))
    )
    const currPrefix = Fragment.from(
      Array.from({ length: currBlock.childCount - 1 }, (_, k) => currBlock.child(k))
    )
    const entry = diffFragmentRange(
      basePrefix,
      currPrefix,
      baseBlockPos + 1,
      currBlockPos + 1,
      baseDoc,
      currDoc,
      () => id
    )
    if (entry) out.push(entry)
    if (baseNested !== currNested && !baseNested.eq(currNested)) {
      diffBlockContainerList(
        baseNested,
        currNested,
        baseBlockPos + 1 + basePrefix.size + 1,
        currBlockPos + 1 + currPrefix.size + 1,
        baseDoc,
        currDoc,
        out
      )
    }
    return
  }
  const entry = diffFragmentRange(
    baseBlock.content,
    currBlock.content,
    baseBlockPos + 1,
    currBlockPos + 1,
    baseDoc,
    currDoc,
    () => id
  )
  if (entry) out.push(entry)
}

function diffFragmentRange(
  baseFrag: Fragment,
  currFrag: Fragment,
  baseStart: number,
  currStart: number,
  baseDoc: Node,
  currDoc: Node,
  blockIdFor: (fromA: number) => string | null
): BlockDiffEntry | null {
  const localStart = baseFrag.findDiffStart(currFrag)
  if (localStart === null) return null
  const localEnd = baseFrag.findDiffEnd(currFrag)
  if (localEnd === null) return null
  const overlap = Math.max(0, localStart - Math.min(localEnd.a, localEnd.b))
  const fromA = baseStart + localStart
  const toA = baseStart + localEnd.a + overlap
  const fromB = currStart + localStart
  const toB = currStart + localEnd.b + overlap
  const transform = new Transform(baseDoc).replace(fromA, toA, currDoc.slice(fromB, toB))
  if (!transform.docChanged) return null
  return { blockId: blockIdFor(fromA), transform }
}

function childOffsets(node: Node, start: number): number[] {
  const pos = [start]
  for (let i = 0; i < node.childCount; i++) pos.push(pos[pos.length - 1] + node.child(i).nodeSize)
  return pos
}

function blockContainerId(node: Node): string | null {
  if (node.type.name !== 'blockContainer') return null
  const id = node.attrs.id
  return typeof id === 'string' && id !== '' ? id : null
}

function hasBlockContainerChildren(node: Node): boolean {
  for (let i = 0; i < node.childCount; i++) {
    if (node.child(i).type.name === 'blockContainer') return true
  }
  return false
}

function hasNonTextblockContainer(node: Node): boolean {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    if (!child.isLeaf && !child.isTextblock) return true
  }
  return false
}

function childrenMatchMarkup(a: Node, b: Node): boolean {
  for (let i = 0; i < a.childCount; i++) {
    if (!sameNodeMarkup(a.child(i), b.child(i))) return false
  }
  return true
}

function sameNodeMarkup(a: Node, b: Node): boolean {
  return a.hasMarkup(b.type, b.attrs, b.marks)
}

function enclosingBlockContainerId(doc: Node, pos: number): string | null {
  const $pos = doc.resolve(Math.min(pos, doc.content.size))
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const id = blockContainerId($pos.node(depth))
    if (id !== null) return id
  }
  return null
}

function hasBlockContainerId(doc: Node, id: string): boolean {
  let found = false
  doc.descendants((node) => {
    if (found) return false
    if (blockContainerId(node) === id) {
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
