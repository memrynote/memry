import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from '@tiptap/pm/transform'
import type { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface ChangedRange {
  oldFrom: number
  oldTo: number
  newFrom: number
  newTo: number
}

export interface DocBounds {
  from: number
  to: number
}

function clamp(pos: number, max: number): number {
  if (pos < 0) return 0
  if (pos > max) return max
  return pos
}

/**
 * Computes the minimal bounding changed range in both `oldDoc` (`tr.docs[0]`)
 * and `tr.doc` across every step in `tr`, including mark steps and `AttrStep`
 * (which produce an empty `StepMap` and are skipped by `stepMap.forEach`).
 * Falls back to the full document for unknown/doc-level steps.
 */
export function getTransactionChangedRange(
  tr: Transaction,
  oldDoc: ProseMirrorNode
): ChangedRange | null {
  if (!tr.docChanged) return null

  const oldSize = oldDoc.content.size
  const newSize = tr.doc.content.size
  const fullRange = (): ChangedRange => ({ oldFrom: 0, oldTo: oldSize, newFrom: 0, newTo: newSize })

  const stepCount = tr.steps.length
  if (stepCount === 0) return fullRange()

  let oldFrom = Number.POSITIVE_INFINITY
  let oldTo = Number.NEGATIVE_INFINITY
  let newFrom = Number.POSITIVE_INFINITY
  let newTo = Number.NEGATIVE_INFINITY

  const includeMapped = (
    stepIndex: number,
    oStart: number,
    oEnd: number,
    nStart: number,
    nEnd: number
  ): void => {
    const tail = tr.mapping.slice(stepIndex + 1)
    const headInv = tr.mapping.slice(0, stepIndex).invert()
    const mappedNewFrom = clamp(tail.map(nStart, -1), newSize)
    const mappedNewTo = clamp(tail.map(nEnd, 1), newSize)
    const mappedOldFrom = clamp(headInv.map(oStart, -1), oldSize)
    const mappedOldTo = clamp(headInv.map(oEnd, 1), oldSize)

    if (mappedOldFrom < oldFrom) oldFrom = mappedOldFrom
    if (mappedOldTo > oldTo) oldTo = mappedOldTo
    if (mappedNewFrom < newFrom) newFrom = mappedNewFrom
    if (mappedNewTo > newTo) newTo = mappedNewTo
  }

  for (let i = 0; i < stepCount; i++) {
    const stepMap = tr.mapping.maps[i]
    const step = tr.steps[i]
    let visited = false

    stepMap.forEach((oStart, oEnd, nStart, nEnd) => {
      visited = true
      includeMapped(i, oStart, oEnd, nStart, nEnd)
    })

    if (visited) continue

    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      includeMapped(i, step.from, step.to, step.from, step.to)
      continue
    }

    if ('pos' in step && typeof step.pos === 'number') {
      const pos = step.pos
      const docAtStep = tr.docs[i]
      const node = docAtStep?.nodeAt(pos)
      const end = pos + (node ? node.nodeSize : 1)
      includeMapped(i, pos, end, pos, end)
      continue
    }

    return fullRange()
  }

  if (!Number.isFinite(oldFrom) || !Number.isFinite(newFrom)) return fullRange()

  return {
    oldFrom: Math.min(oldFrom, oldTo),
    oldTo: Math.max(oldFrom, oldTo),
    newFrom: Math.min(newFrom, newTo),
    newTo: Math.max(newFrom, newTo)
  }
}

/** True when `range` spans the entire document (e.g. remote Yjs full-doc replace). */
export function isFullDocRange(range: ChangedRange, doc: ProseMirrorNode): boolean {
  return range.newFrom === 0 && range.newTo >= doc.content.size
}

/** Expands `[from, to]` outward to enclosing textblock boundaries so partial text edits cover their full block. */
export function expandToTextblocks(doc: ProseMirrorNode, from: number, to: number): DocBounds {
  const max = doc.content.size
  let start = clamp(from, max)
  let end = clamp(to, max)
  if (end < start) {
    const tmp = start
    start = end
    end = tmp
  }

  const $start = doc.resolve(start)
  for (let depth = $start.depth; depth > 0; depth--) {
    if ($start.node(depth).isTextblock) {
      start = $start.before(depth)
      break
    }
  }

  const $end = doc.resolve(end)
  for (let depth = $end.depth; depth > 0; depth--) {
    if ($end.node(depth).isTextblock) {
      end = $end.after(depth)
      break
    }
  }

  return { from: start, to: end }
}

/** Expands `[from, to]` outward to enclosing `blockContainer` boundaries (falling back to textblocks). */
export function expandToBlockContainers(doc: ProseMirrorNode, from: number, to: number): DocBounds {
  const max = doc.content.size
  let start = clamp(from, max)
  let end = clamp(to, max)
  if (end < start) {
    const tmp = start
    start = end
    end = tmp
  }

  const $start = doc.resolve(start)
  let startExpanded = false
  for (let depth = $start.depth; depth > 0; depth--) {
    if ($start.node(depth).type.name === 'blockContainer') {
      start = $start.before(depth)
      startExpanded = true
      break
    }
  }
  if (!startExpanded) {
    for (let depth = $start.depth; depth > 0; depth--) {
      if ($start.node(depth).isTextblock) {
        start = $start.before(depth)
        break
      }
    }
  }

  const $end = doc.resolve(end)
  let endExpanded = false
  for (let depth = $end.depth; depth > 0; depth--) {
    if ($end.node(depth).type.name === 'blockContainer') {
      end = $end.after(depth)
      endExpanded = true
      break
    }
  }
  if (!endExpanded) {
    for (let depth = $end.depth; depth > 0; depth--) {
      if ($end.node(depth).isTextblock) {
        end = $end.after(depth)
        break
      }
    }
  }

  return { from: start, to: end }
}

/**
 * Replaces decorations strictly owned by `[from, to]` inside `mapped` without
 * touching decorations in surrounding blocks or allocating when nothing changed.
 */
export function replaceDecorationsInRange(
  doc: ProseMirrorNode,
  mapped: DecorationSet,
  from: number,
  to: number,
  nextDecorations: Decoration[]
): DecorationSet {
  const stale =
    from < to
      ? mapped.find(from, to).filter((decoration) => {
          if (decoration.from < from || decoration.to > to) return false
          // Exclude widgets anchored on the exact outer boundary of an adjacent block.
          if (
            decoration.from === decoration.to &&
            (decoration.from === from || decoration.from === to)
          ) {
            return false
          }
          return true
        })
      : []

  if (stale.length === 0 && nextDecorations.length === 0) return mapped
  let updated = stale.length > 0 ? mapped.remove(stale) : mapped
  if (nextDecorations.length > 0) updated = updated.add(doc, nextDecorations)
  return updated
}

/**
 * True when every step in `tr` only edits inline content or marks within a
 * single textblock, leaving block hierarchy, types, attrs, and nesting intact.
 */
export function isSingleBlockTextEdit(tr: Transaction, oldDoc: ProseMirrorNode): boolean {
  if (!tr.docChanged || tr.steps.length === 0) return false
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]
    const docBefore = tr.docs[i] ?? (i === 0 ? oldDoc : undefined)
    if (!docBefore) return false

    if (step instanceof ReplaceStep) {
      if (step.slice.openStart !== 0 || step.slice.openEnd !== 0) return false
      let inlineOnly = true
      step.slice.content.forEach((child) => {
        if (!child.isInline) inlineOnly = false
      })
      if (!inlineOnly) return false
      const $from = docBefore.resolve(step.from)
      const $to = docBefore.resolve(step.to)
      if (!$from.sameParent($to) || !$from.parent.isTextblock) return false
      continue
    }

    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      const $from = docBefore.resolve(step.from)
      const $to = docBefore.resolve(step.to)
      if (!$from.sameParent($to) || !$from.parent.isTextblock) return false
      continue
    }

    return false
  }
  return true
}
