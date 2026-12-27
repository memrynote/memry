/**
 * Single-pass ProseMirror block lookup and batched block updates.
 *
 * BlockNote's `editor.getBlock(id)` and `editor.updateBlock(id, ...)` each walk
 * the document from block 0 via `getNodeById`, making multi-block marquee
 * operations `O(K * N)`. These helpers walk the document once (`O(N)`), skip
 * `blockContent` subtrees that can never hold nested `bnBlock` nodes, and apply
 * updates in reverse document order inside one transaction so every position
 * remains valid and undo reverts the batch in one step.
 *
 * @module note/content-area/block-batch-ops
 */

/* oxlint-disable typescript/no-explicit-any -- Memry's editors carry
   different block schemas; callers type them as `<any, any, any>`. */

import { getNodeId, isNodeBlock, updateBlockTr, type PartialBlock } from '@blocknote/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { getLiveProseMirrorView } from './live-prosemirror-view'

export interface BlockNodeMatch {
  node: ProseMirrorNode
  posBeforeNode: number
}

/**
 * Resolve every requested block id in one pre-order walk of `doc`.
 *
 * Returned map entries sit in strictly ascending `posBeforeNode` order (the
 * traversal order of `descendants`), match `getNodeById`'s first-match
 * semantics, and preserve `y-attributed-delete` ids via `getNodeId`.
 */
export function collectBlockNodesById(
  doc: ProseMirrorNode,
  ids: readonly string[]
): Map<string, BlockNodeMatch> {
  const found = new Map<string, BlockNodeMatch>()
  if (ids.length === 0) return found

  const root = doc.firstChild
  if (!root) return found

  const wanted = new Set(ids)
  root.descendants((node, pos) => {
    if (found.size === wanted.size) return false
    if (!isNodeBlock(node)) {
      return node.type.name === 'blockGroup' || node.type.isInGroup('childContainer')
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ProseMirror attrs are untyped; BlockNote's bnBlock nodes carry a string id attr
    const rawId = node.attrs.id as string | undefined
    if (rawId) {
      const id = node.marks.length > 0 ? getNodeId(node, doc) : rawId
      if (wanted.has(id) && !found.has(id)) {
        found.set(id, { node, posBeforeNode: pos + 1 })
        if (found.size === wanted.size) return false
      }
    }
    if (node.type.name === 'blockContainer') {
      return node.childCount > 1 || node.firstChild?.type.name === 'blockGroup'
    }
    return true
  })

  return found
}

/**
 * Live ProseMirror document for `editor`, without tripping TipTap 3's unmounted
 * view Proxy or BlockNote's `prosemirrorState`-inside-`transact` guard.
 */
export function getEditorProseMirrorDoc(editor: unknown): ProseMirrorNode | undefined {
  const view = getLiveProseMirrorView(editor)
  if (view?.state?.doc) return view.state.doc
  if (typeof editor !== 'object' || editor === null) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- reading TipTap's internal state field on unmounted BlockNote editors
  const host = editor as { _tiptapEditor?: { state?: { doc?: ProseMirrorNode } } }
  return host._tiptapEditor?.state?.doc
}

export type BlockTarget = string | { id: string }

/**
 * Apply `update` to every block in `targets` in one transaction and one
 * document scan. Descending `posBeforeNode` order guarantees each edit lands
 * strictly after every remaining position (both earlier siblings and enclosing
 * parents).
 */
export function updateBlocksBatch(
  editor: any,
  targets: readonly BlockTarget[],
  update: PartialBlock<any, any, any>
): void {
  if (targets.length === 0) return

  editor.transact((tr?: Transaction) => {
    const doc = tr?.doc
    if (doc && typeof doc.descendants === 'function' && doc.firstChild) {
      const ids = targets.map((target) => (typeof target === 'string' ? target : target.id))
      const matches = Array.from(collectBlockNodesById(doc, ids).values())
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        updateBlockTr(tr, matches[i].posBeforeNode, update)
      }
      return
    }
    const seen = new Set<string>()
    for (const target of targets) {
      const id = typeof target === 'string' ? target : target.id
      if (seen.has(id)) continue
      seen.add(id)
      editor.updateBlock(target, update)
    }
  })
}
