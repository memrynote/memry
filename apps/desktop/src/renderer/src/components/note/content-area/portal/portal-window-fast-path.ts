/**
 * Fast path and deferred span shifting for `portal-window-plugin`.
 *
 * Inline text or mark edits strictly inside one visible `blockContainer`'s
 * textblock cannot change block hierarchy, visibility, or hidden/protected
 * membership. Rather than walking the whole source document and reallocating
 * thousands of hidden spans per keystroke, we coalesce O(1) position shifts
 * and materialize `protectedSpans` / `hiddenSpans` only when a structural
 * check or caller reads them.
 *
 * @module note/content-area/portal/portal-window-fast-path
 */

import type { Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { extractAnchor, stripAnchor } from '@memry/shared/portal-block'
import { isSingleBlockTextEdit } from '../pm-changed-range'
import type { PortalWindowBlock, PortalWindowState } from './portal-window-plugin'

export const BLOCK_CONTAINER = 'blockContainer'

export interface Span {
  from: number
  to: number
}

export interface PosShift {
  /** Positions strictly greater than `after` shift by `delta`. */
  after: number
  delta: number
}

export interface PortalWindowInternals {
  visibleIndexById: ReadonlyMap<string, number>
  baseProtectedSpans: readonly Span[]
  baseHiddenSpans: readonly Span[]
  baseHiddenSiblings: PortalWindowBlock[]
  maxHiddenSiblingDepth: number
  baseHiddenChildren: Record<string, PortalWindowBlock[]>
  pendingShifts: readonly PosShift[]
}

export interface SingleBlockContainerEdit {
  blockId: string
  containerPos: number
  contentStart: number
  delta: number
  oldText: string
  newText: string
  anchorUnchanged: boolean
}

export interface SingleVisibleBlockEdit extends SingleBlockContainerEdit {
  visibleIndex: number
}

export const EMPTY_SHIFTS: readonly PosShift[] = []
const MAX_PENDING_SHIFTS = 32
const windowInternals = new WeakMap<PortalWindowState, PortalWindowInternals>()

function applyShifts(pos: number, shifts: readonly PosShift[]): number {
  let shifted = pos
  for (let i = 0; i < shifts.length; i++) {
    const shift = shifts[i]
    if (shifted > shift.after) shifted += shift.delta
  }
  return shifted
}

function materializeSpans(base: readonly Span[], shifts: readonly PosShift[]): readonly Span[] {
  if (shifts.length === 0 || base.length === 0) return base
  return base.map((span) => ({
    from: applyShifts(span.from, shifts),
    to: applyShifts(span.to, shifts)
  }))
}

function materializeBlocks(
  base: PortalWindowBlock[],
  shifts: readonly PosShift[]
): PortalWindowBlock[] {
  if (shifts.length === 0 || base.length === 0) return base
  return base.map((block) => {
    const nextPos = applyShifts(block.pos, shifts)
    return nextPos === block.pos ? block : { ...block, pos: nextPos }
  })
}

function materializeHiddenChildren(
  base: Record<string, PortalWindowBlock[]>,
  shifts: readonly PosShift[]
): Record<string, PortalWindowBlock[]> {
  if (shifts.length === 0) return base
  const entries = Object.entries(base)
  if (entries.length === 0) return base
  const out: Record<string, PortalWindowBlock[]> = {}
  for (const [parentId, children] of entries) {
    out[parentId] = materializeBlocks(children, shifts)
  }
  return out
}

/** O(1) hidden-sibling count without materializing shifted positions. */
export function getHiddenSiblingCount(state: PortalWindowState | undefined): number {
  if (!state) return 0
  return windowInternals.get(state)?.baseHiddenSiblings.length ?? state.hiddenSiblings.length
}

/** O(1) hidden-child count for one block without materializing shifted positions. */
export function getHiddenChildCount(state: PortalWindowState | undefined, blockId: string): number {
  if (!state) return 0
  const base = windowInternals.get(state)?.baseHiddenChildren
  return base ? (base[blockId]?.length ?? 0) : (state.hiddenChildren[blockId]?.length ?? 0)
}

export function createWindowState(
  fields: Omit<
    PortalWindowState,
    'protectedSpans' | 'hiddenSpans' | 'hiddenSiblings' | 'hiddenChildren'
  >,
  internals: PortalWindowInternals
): PortalWindowState {
  if (internals.pendingShifts.length === 0) {
    const state: PortalWindowState = {
      ...fields,
      hiddenSiblings: internals.baseHiddenSiblings,
      hiddenChildren: internals.baseHiddenChildren,
      protectedSpans: internals.baseProtectedSpans,
      hiddenSpans: internals.baseHiddenSpans
    }
    windowInternals.set(state, internals)
    return state
  }

  let cachedProtected: readonly Span[] | null = null
  let cachedHidden: readonly Span[] | null = null
  let cachedSiblings: PortalWindowBlock[] | null = null
  let cachedChildren: Record<string, PortalWindowBlock[]> | null = null
  const state: PortalWindowState = {
    ...fields,
    get hiddenSiblings(): PortalWindowBlock[] {
      cachedSiblings ??= materializeBlocks(internals.baseHiddenSiblings, internals.pendingShifts)
      return cachedSiblings
    },
    get hiddenChildren(): Record<string, PortalWindowBlock[]> {
      cachedChildren ??= materializeHiddenChildren(
        internals.baseHiddenChildren,
        internals.pendingShifts
      )
      return cachedChildren
    },
    get protectedSpans(): readonly Span[] {
      cachedProtected ??= materializeSpans(internals.baseProtectedSpans, internals.pendingShifts)
      return cachedProtected
    },
    get hiddenSpans(): readonly Span[] {
      cachedHidden ??= materializeSpans(internals.baseHiddenSpans, internals.pendingShifts)
      return cachedHidden
    }
  }
  windowInternals.set(state, internals)
  return state
}

function inspectSingleBlockContainerEdit(
  tr: Transaction,
  oldDoc: PMNode
): SingleBlockContainerEdit | null {
  if (!isSingleBlockTextEdit(tr, oldDoc)) return null
  if (tr.docs[0] !== oldDoc) return null
  let blockId: string | null = null
  let containerPos = -1
  let contentStart = -1
  let oldText = ''

  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]
    const docBefore = tr.docs[i] ?? (i === 0 ? oldDoc : undefined)
    if (!docBefore || !('from' in step) || typeof step.from !== 'number') return null
    const $from = docBefore.resolve(step.from)
    if ($from.depth < 2 || !$from.parent.isTextblock) return null
    const container = $from.node($from.depth - 1)
    if (container.type.name !== BLOCK_CONTAINER || $from.index($from.depth - 1) !== 0) {
      return null
    }
    const id = String(container.attrs.id)
    const stepContainerPos = $from.before($from.depth - 1)
    if (i === 0) {
      blockId = id
      containerPos = stepContainerPos
      contentStart = $from.before($from.depth)
      oldText = $from.parent.textContent
    } else if (id !== blockId || stepContainerPos !== containerPos) {
      return null
    }
  }

  if (blockId === null || contentStart < 0) return null
  const newContent = tr.doc.nodeAt(contentStart)
  if (!newContent?.isTextblock) return null
  const newText = newContent.textContent
  const anchorUnchanged =
    !oldText.includes('^') && !newText.includes('^')
      ? true
      : extractAnchor(oldText) === extractAnchor(newText)

  return {
    blockId,
    containerPos,
    contentStart,
    delta: tr.doc.content.size - oldDoc.content.size,
    oldText,
    newText,
    anchorUnchanged
  }
}

/** True when `tr` edits inline text/marks inside one blockContainer without changing its anchor. */
export function isAnchorPreservingSingleBlockEdit(tr: Transaction, oldDoc: PMNode): boolean {
  return inspectSingleBlockContainerEdit(tr, oldDoc)?.anchorUnchanged === true
}

/**
 * Matches a transaction that edits inline content or marks strictly inside one
 * visible `blockContainer`'s textblock, leaving block hierarchy untouched.
 */
export function matchSingleVisibleBlockEdit(
  tr: Transaction,
  oldDoc: PMNode,
  window: PortalWindowState
): SingleVisibleBlockEdit | null {
  const edit = inspectSingleBlockContainerEdit(tr, oldDoc)
  if (!edit) return null
  const internals = windowInternals.get(window)
  if (!internals) return null
  const visibleIndex = internals.visibleIndexById.get(edit.blockId)
  if (visibleIndex === undefined) return null
  if (window.visible[visibleIndex]?.pos !== edit.containerPos) return null
  return { ...edit, visibleIndex }
}

export function applySingleVisibleBlockEdit(
  value: PortalWindowState,
  tr: Transaction,
  edit: SingleVisibleBlockEdit
): PortalWindowState | null {
  const internals = windowInternals.get(value)
  if (!internals) return null

  const nextDisplayText = stripAnchor(edit.newText).trim()
  const edited = value.visible[edit.visibleIndex]
  const textChanged = nextDisplayText !== edited.text
  const editedDepth = edited.depth

  // Any hiddenSibling deeper than `editedDepth` may carry `edited` in its
  // `ancestorTexts` (note portals with nested hidden blocks or multi-depth
  // blocks portals); fall back to full recompute in that case.
  if (textChanged && internals.maxHiddenSiblingDepth > editedDepth) {
    return null
  }

  let baseHiddenChildren = internals.baseHiddenChildren
  const updateHiddenChildrenAncestor = (parentId: string): void => {
    const children = baseHiddenChildren[parentId]
    if (!children || children.length === 0) return
    if (baseHiddenChildren === internals.baseHiddenChildren) {
      baseHiddenChildren = { ...internals.baseHiddenChildren }
    }
    baseHiddenChildren[parentId] = children.map((child) => {
      const nextAncestors = child.ancestorTexts.slice()
      nextAncestors[editedDepth] = nextDisplayText
      return { ...child, ancestorTexts: nextAncestors }
    })
  }

  if (textChanged) {
    updateHiddenChildrenAncestor(edit.blockId)
  }

  let visible: PortalWindowBlock[] = value.visible
  if (textChanged || edit.delta !== 0) {
    visible = value.visible.slice()
    if (textChanged) {
      visible[edit.visibleIndex] = { ...edited, text: nextDisplayText }
    }
    let inSubtree = textChanged
    for (let i = edit.visibleIndex + 1; i < visible.length; i++) {
      const block = visible[i]
      if (inSubtree && block.depth <= editedDepth) inSubtree = false
      const nextPos = block.pos > edit.contentStart ? block.pos + edit.delta : block.pos
      if (inSubtree) {
        const nextAncestors = block.ancestorTexts.slice()
        nextAncestors[editedDepth] = nextDisplayText
        visible[i] = { ...block, pos: nextPos, ancestorTexts: nextAncestors }
        updateHiddenChildrenAncestor(block.blockId)
      } else if (nextPos !== block.pos) {
        visible[i] = { ...block, pos: nextPos }
      }
    }
  }

  let baseProtected = internals.baseProtectedSpans
  let baseHidden = internals.baseHiddenSpans
  let baseHiddenSiblings = internals.baseHiddenSiblings
  let pendingShifts = internals.pendingShifts
  if (edit.delta !== 0) {
    const last = pendingShifts.length > 0 ? pendingShifts[pendingShifts.length - 1] : null
    if (last && last.after === edit.contentStart) {
      const merged = last.delta + edit.delta
      pendingShifts =
        merged === 0
          ? pendingShifts.slice(0, -1)
          : [...pendingShifts.slice(0, -1), { after: last.after, delta: merged }]
    } else {
      pendingShifts = [...pendingShifts, { after: edit.contentStart, delta: edit.delta }]
    }
    if (pendingShifts.length > MAX_PENDING_SHIFTS) {
      baseProtected = materializeSpans(baseProtected, pendingShifts)
      baseHidden = materializeSpans(baseHidden, pendingShifts)
      baseHiddenSiblings = materializeBlocks(baseHiddenSiblings, pendingShifts)
      baseHiddenChildren = materializeHiddenChildren(baseHiddenChildren, pendingShifts)
      pendingShifts = EMPTY_SHIFTS
    }
  }

  return createWindowState(
    {
      spec: value.spec,
      decorations: value.decorations.map(tr.mapping, tr.doc),
      defaultHide: value.defaultHide ?? false,
      rootFound: value.rootFound,
      rootText: visible[0]?.text ?? null,
      visible,
      ancestors: value.ancestors,
      pending: value.pending,
      created: value.created
    },
    {
      visibleIndexById: internals.visibleIndexById,
      baseProtectedSpans: baseProtected,
      baseHiddenSpans: baseHidden,
      baseHiddenSiblings,
      maxHiddenSiblingDepth: internals.maxHiddenSiblingDepth,
      baseHiddenChildren,
      pendingShifts
    }
  )
}
