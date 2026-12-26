import type { DropCursorHooks } from '@blocknote/core'
import { Fragment, Slice, type Node as ProseMirrorNode, type ResolvedPos } from '@tiptap/pm/model'
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  SelectionRange,
  TextSelection,
  type EditorState
} from '@tiptap/pm/state'
import { dropPoint, type Mappable } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import {
  BULLET_COLLAPSE_PLUGIN_KEY,
  findCollapsedHeadingSection,
  findCollapsedHeadingSections,
  type HeadingSectionRange
} from './bullet-collapse-state'

export const COLLAPSED_HEADING_SHIFT_PLUGIN_KEY = new PluginKey('collapsedHeadingShift')

const DROP_CURSOR_WIDTH_PX = 5
const DROP_CURSOR_COLOR = '#ddeeff'
const DROP_CURSOR_TIMEOUT_MS = 5000

/**
 * Multi-block selection spanning `[from, to]` in a `blockGroup`.
 *
 * BlockNote's `SideMenuExtension.blockDragStart` promotes the active selection
 * into its internal `MultipleNodeSelection` (which is not exported and lacks
 * `static fromJSON`) when two conditions hold:
 * 1. `from` and `to` resolve outside `blockContent` (so BlockNote passes
 *    `[from, to]` through verbatim even when the section ends on a non-text
 *    block like a table or image), and
 * 2. `$anchor.node() !== $head.node()`.
 *
 * Putting `$anchor` in `blockGroup`, `$head` inside the first `blockContainer`,
 * and `ranges` across `[from, to]` satisfies both conditions cleanly, so
 * BlockNote's own drag handler creates a genuine `MultipleNodeSelection` and
 * serializes the whole collapsed section.
 */
class CollapsedSectionSelection extends Selection {
  private readonly nodes: ProseMirrorNode[]

  constructor(doc: ProseMirrorNode, from: number, to: number) {
    const $from = doc.resolve(from)
    const $to = doc.resolve(to)
    const $head = doc.resolve(Math.min(from + 1, to))
    super($from, $head, [new SelectionRange($from, $to)])
    const parent = $from.node()
    this.nodes = []
    doc.nodesBetween(from, to, (node, _pos, nodeParent) => {
      if (nodeParent?.eq(parent)) {
        this.nodes.push(node)
        return false
      }
      return true
    })
  }

  override content(): Slice {
    return new Slice(Fragment.from(this.nodes), 0, 0)
  }

  override eq(other: Selection): boolean {
    return (
      other instanceof CollapsedSectionSelection && other.from === this.from && other.to === this.to
    )
  }

  override map(doc: ProseMirrorNode, mapping: Mappable): Selection {
    const mappedFrom = mapping.mapResult(this.from)
    const mappedTo = mapping.mapResult(this.to)
    if (mappedTo.deleted) return Selection.near(doc.resolve(mappedFrom.pos))
    if (mappedFrom.deleted) return Selection.near(doc.resolve(mappedTo.pos))
    return new CollapsedSectionSelection(doc, mappedFrom.pos, mappedTo.pos)
  }

  override toJSON(): { type: string; anchor: number; head: number } {
    return { type: 'collapsed-section', anchor: this.from, head: this.to }
  }
}

function selectionJsonType(selection: Selection): string | null {
  const json: unknown = selection.toJSON()
  if (typeof json !== 'object' || json === null || !('type' in json)) return null
  return typeof json.type === 'string' ? json.type : null
}

function isMultiBlockNodeSelection(selection: Selection): boolean {
  const type = selectionJsonType(selection)
  return type === 'multiple-node' || type === 'collapsed-section'
}

function draggingNode(dragging: EditorView['dragging']): NodeSelection | undefined {
  if (!dragging || !('node' in dragging)) return undefined
  return dragging.node instanceof NodeSelection ? dragging.node : undefined
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform)
}

function hasHiddenSiblings(section: HeadingSectionRange): boolean {
  return section.to > section.headingTo
}

function safeHeadingSelection(doc: ProseMirrorNode, headingFrom: number): Selection {
  const pos = Math.min(headingFrom + 1, doc.content.size)
  return TextSelection.near(doc.resolve(pos), 1)
}

/**
 * Expand selection across a collapsed heading's full section right before
 * BlockNote's drag-handle `dragstart` handler serializes the dragged blocks.
 */
export function selectCollapsedHeadingSectionForDrag(
  view: EditorView | undefined,
  blockId: string
): boolean {
  if (!view) return false
  const { state } = view
  const section = findCollapsedHeadingSection(state, blockId)
  if (!section || !hasHiddenSiblings(section)) return false

  const { doc, selection } = state
  const $sectionFrom = doc.resolve(section.from)
  const sectionDepth = $sectionFrom.depth
  const sectionParent = $sectionFrom.parent

  let from = section.from
  let to = section.to

  let existingSpan: { from: number; to: number } | null = null
  if (isMultiBlockNodeSelection(selection)) {
    if (
      selection.$from.depth === sectionDepth &&
      selection.$from.parent === sectionParent &&
      selection.from <= section.from &&
      section.from < selection.to
    ) {
      existingSpan = { from: selection.from, to: selection.to }
    }
  } else if (
    selection.$anchor.node() !== selection.$head.node() &&
    selection.$from.depth > sectionDepth &&
    selection.$to.depth > sectionDepth &&
    selection.$from.node(sectionDepth) === sectionParent &&
    selection.$to.node(sectionDepth) === sectionParent
  ) {
    const containerFrom = selection.$from.before(sectionDepth + 1)
    const containerTo = selection.$to.after(sectionDepth + 1)
    if (containerFrom <= section.from && section.from < containerTo) {
      existingSpan = { from: containerFrom, to: containerTo }
    }
  }

  if (existingSpan && (existingSpan.from < section.from || existingSpan.to > section.to)) {
    from = Math.min(existingSpan.from, section.from)
    to = Math.max(existingSpan.to, section.to)
    const allSections = findCollapsedHeadingSections(state)
    let expanded = true
    while (expanded) {
      expanded = false
      for (const other of allSections) {
        if (
          other.from >= from &&
          other.from < to &&
          other.to > to &&
          doc.resolve(other.from).parent === sectionParent
        ) {
          to = other.to
          expanded = true
        }
      }
    }
  }

  if (isMultiBlockNodeSelection(selection) && selection.from === from && selection.to === to) {
    return true
  }

  view.dispatch(state.tr.setSelection(new CollapsedSectionSelection(doc, from, to)))
  return true
}

/**
 * Collapse a drag-prepared multi-block selection back into the heading when
 * `dragend` fires without a drop, so hidden sibling blocks never stay selected.
 */
export function restoreCollapsedHeadingSelectionAfterCancel(
  view: EditorView | undefined,
  blockId?: string
): void {
  if (!view) return
  const { state } = view
  const { selection } = state
  if (!isMultiBlockNodeSelection(selection)) return
  const section = blockId
    ? findCollapsedHeadingSection(state, blockId)
    : (findCollapsedHeadingSections(state).find(
        (candidate) => candidate.from >= selection.from && candidate.to <= selection.to
      ) ?? null)
  if (!section) return
  if (selection.from > section.from || selection.to < section.to) return
  view.dispatch(state.tr.setSelection(safeHeadingSelection(state.doc, section.from)))
}

/**
 * Advance a candidate drop position past every collapsed heading section whose
 * hidden body contains it, handling nested collapsed headings.
 */
export function adjustDropPosPastCollapsedSection(state: EditorState, insertPos: number): number {
  let adjusted = insertPos
  for (const section of findCollapsedHeadingSections(state)) {
    if (section.togglePos <= insertPos && insertPos < section.to && section.to > adjusted) {
      adjusted = section.to
    }
  }
  return adjusted
}

export function handleCollapsedHeadingDrop(
  view: EditorView,
  event: DragEvent,
  slice: Slice,
  moved: boolean
): boolean {
  const eventPos = view.posAtCoords({ left: event.clientX, top: event.clientY })
  if (!eventPos) return false

  const { state } = view
  const rawInsertPos = dropPoint(state.doc, eventPos.pos, slice) ?? eventPos.pos
  const adjustedPos = adjustDropPosPastCollapsedSection(state, rawInsertPos)

  const sel = state.selection
  const sections = findCollapsedHeadingSections(state)
  const draggedCollapsedSection = moved
    ? (sections.find((section) => section.from === sel.from && section.to <= sel.to) ?? null)
    : null
  const selectionContainsCollapsedSection =
    moved && sections.some((section) => section.from >= sel.from && section.to <= sel.to)
  const isMovingCollapsedHeading =
    draggedCollapsedSection !== null || selectionContainsCollapsedSection

  if (adjustedPos === rawInsertPos && !isMovingCollapsedHeading) return false

  if (moved && adjustedPos >= sel.from && adjustedPos <= sel.to) {
    if (isMovingCollapsedHeading) {
      const targetHeadingFrom = draggedCollapsedSection?.from ?? sel.from
      view.dispatch(state.tr.setSelection(safeHeadingSelection(state.doc, targetHeadingFrom)))
    }
    return true
  }

  const tr = state.tr
  if (moved) {
    const node = draggingNode(view.dragging)
    if (node) {
      node.replace(tr)
    } else {
      tr.deleteSelection()
    }
  }

  const pos = tr.mapping.map(adjustedPos)
  const isSingleNode =
    slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1
  const beforeInsert = tr.doc
  if (isSingleNode && slice.content.firstChild) {
    tr.replaceRangeWith(pos, pos, slice.content.firstChild)
  } else {
    tr.replaceRange(pos, pos, slice)
  }
  if (tr.doc.eq(beforeInsert)) return true

  const collapsedIds = BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.collapsed
  const firstChild = slice.content.firstChild
  const insertedStartsWithCollapsedHeading =
    isMovingCollapsedHeading ||
    (firstChild?.type.name === 'blockContainer' &&
      typeof firstChild.attrs.id === 'string' &&
      Boolean(collapsedIds?.has(firstChild.attrs.id)))

  const $pos = tr.doc.resolve(pos)
  if (insertedStartsWithCollapsedHeading) {
    tr.setSelection(safeHeadingSelection(tr.doc, pos))
  } else if (
    isSingleNode &&
    firstChild &&
    NodeSelection.isSelectable(firstChild) &&
    $pos.nodeAfter?.sameMarkup(firstChild)
  ) {
    tr.setSelection(new NodeSelection($pos))
  } else {
    tr.setSelection(safeHeadingSelection(tr.doc, pos))
  }

  view.focus()
  view.dispatch(tr.setMeta('uiEvent', 'drop'))
  return true
}

interface EnclosingBlock {
  node: ProseMirrorNode
  pos: number
  end: number
}

function enclosingBlockContainer($pos: ResolvedPos): EnclosingBlock | null {
  for (let d = $pos.depth; d >= 1; d -= 1) {
    const node = $pos.node(d)
    if (node.type.name === 'blockContainer') {
      return { node, pos: $pos.before(d), end: $pos.after(d) }
    }
  }
  return null
}

function singleSelectedBlock(state: EditorState): EnclosingBlock | null {
  const { selection } = state
  if (selection instanceof NodeSelection && selection.node.type.name === 'blockContainer') {
    return { node: selection.node, pos: selection.from, end: selection.to }
  }
  const fromBlock = enclosingBlockContainer(selection.$from)
  const toBlock = enclosingBlockContainer(selection.$to)
  if (!fromBlock || !toBlock || fromBlock.pos !== toBlock.pos) return null
  return fromBlock
}

function moveSiblingRangePreservingSelection(
  view: EditorView,
  moveFrom: number,
  moveTo: number,
  targetPos: number
): boolean {
  const { state } = view
  const { doc, selection } = state
  const slice = doc.slice(moveFrom, moveTo)
  if (slice.content.childCount === 0) return false

  const anchorOffset = selection.anchor - moveFrom
  const headOffset = selection.head - moveFrom

  const tr = state.tr
  tr.delete(moveFrom, moveTo)
  const insertedFrom = tr.mapping.map(targetPos)
  tr.insert(insertedFrom, slice.content)

  if (selection instanceof NodeSelection) {
    tr.setSelection(NodeSelection.create(tr.doc, insertedFrom))
  } else if (selection instanceof TextSelection) {
    const maxPos = tr.doc.content.size
    const newAnchor = Math.max(0, Math.min(insertedFrom + anchorOffset, maxPos))
    const newHead = Math.max(0, Math.min(insertedFrom + headOffset, maxPos))
    tr.setSelection(TextSelection.create(tr.doc, newAnchor, newHead))
  } else {
    tr.setSelection(safeHeadingSelection(tr.doc, insertedFrom))
  }

  view.dispatch(tr.scrollIntoView())
  return true
}

/**
 * Shift a collapsed heading section (or a regular block adjacent to one) up or
 * down as a single atomic unit, preserving the caret offset inside the block.
 *
 * Returns `false` when no collapsed heading section is affected so BlockNote's
 * default `moveBlocksUp` / `moveBlocksDown` runs untouched.
 */
export function shiftCollapsedHeadingSection(view: EditorView, direction: 'up' | 'down'): boolean {
  const { state } = view
  const block = singleSelectedBlock(state)
  if (!block) return false

  const { doc } = state
  const $block = doc.resolve(block.pos)
  const parent = $block.parent
  const parentStart = $block.start()
  const parentEnd = $block.end()

  const sameParentSections = findCollapsedHeadingSections(state).filter(
    (section) => doc.resolve(section.from).parent === parent
  )
  if (sameParentSections.length === 0) return false

  const blockId = typeof block.node.attrs.id === 'string' ? block.node.attrs.id : ''
  const ownSection =
    sameParentSections.find((section) => section.id === blockId && section.from === block.pos) ??
    null

  if (ownSection && hasHiddenSiblings(ownSection)) {
    if (direction === 'up') {
      if (ownSection.from <= parentStart) return true
      const prevSibling = doc.resolve(ownSection.from).nodeBefore
      if (!prevSibling) return true
      let targetPos = ownSection.from - prevSibling.nodeSize
      for (const section of sameParentSections) {
        if (section.from < ownSection.from && section.to === ownSection.from) {
          targetPos = Math.min(targetPos, section.from)
        }
      }
      return moveSiblingRangePreservingSelection(view, ownSection.from, ownSection.to, targetPos)
    }

    if (ownSection.to >= parentEnd) return true
    const nextSibling = doc.resolve(ownSection.to).nodeAfter
    if (!nextSibling) return true
    let targetPos = ownSection.to + nextSibling.nodeSize
    for (const section of sameParentSections) {
      if (section.from === ownSection.to) {
        targetPos = Math.max(targetPos, section.to)
      }
    }
    return moveSiblingRangePreservingSelection(view, ownSection.from, ownSection.to, targetPos)
  }

  if (direction === 'up') {
    let targetPos: number | null = null
    for (const section of sameParentSections) {
      if (section.to === block.pos && hasHiddenSiblings(section)) {
        targetPos = targetPos === null ? section.from : Math.min(targetPos, section.from)
      }
    }
    if (targetPos === null) return false
    return moveSiblingRangePreservingSelection(view, block.pos, block.end, targetPos)
  }

  let targetPos: number | null = null
  for (const section of sameParentSections) {
    if (section.from === block.end && hasHiddenSiblings(section)) {
      targetPos = targetPos === null ? section.to : Math.max(targetPos, section.to)
    }
  }
  if (targetPos === null) return false
  return moveSiblingRangePreservingSelection(view, block.pos, block.end, targetPos)
}

export function createCollapsedHeadingShiftPlugin(): Plugin {
  return new Plugin({
    key: COLLAPSED_HEADING_SHIFT_PLUGIN_KEY,
    props: {
      handleKeyDown(view, event) {
        if (!view.editable) return false
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
        if (!event.shiftKey || event.altKey) return false
        const modPressed = isMacPlatform()
          ? event.metaKey && !event.ctrlKey
          : event.ctrlKey && !event.metaKey
        if (!modPressed) return false
        const direction = event.key === 'ArrowUp' ? 'up' : 'down'
        if (!shiftCollapsedHeadingSection(view, direction)) return false
        event.preventDefault()
        return true
      }
    }
  })
}

function getParentOffsets(parent: HTMLElement | null): { parentLeft: number; parentTop: number } {
  if (!parent || (parent === document.body && getComputedStyle(parent).position === 'static')) {
    return { parentLeft: -window.pageXOffset, parentTop: -window.pageYOffset }
  }
  const rect = parent.getBoundingClientRect()
  const scaleX = parent.offsetWidth > 0 && rect.width > 0 ? rect.width / parent.offsetWidth : 1
  const scaleY = parent.offsetHeight > 0 && rect.height > 0 ? rect.height / parent.offsetHeight : 1
  return {
    parentLeft: rect.left - parent.scrollLeft * scaleX,
    parentTop: rect.top - parent.scrollTop * scaleY
  }
}

function matchingCollapsedSectionsForCursor(
  state: EditorState,
  pos: number
): HeadingSectionRange[] {
  return findCollapsedHeadingSections(state).filter(
    (section) =>
      (section.togglePos <= pos && pos < section.to) ||
      (pos === section.to && hasHiddenSiblings(section))
  )
}

/**
 * Wrap a BlockNote dropCursor option (such as `multiColumnDropCursor`) so that
 * hovering over a collapsed heading's hidden boundary renders a horizontal bar
 * between the outermost visible collapsed heading and the next visible block,
 * instead of BlockNote's broken zero-rect bar against `display: none` nodes.
 */
export function withCollapsedSectionDropCursor<T extends { hooks?: DropCursorHooks }>(
  base: T
): T & { hooks: DropCursorHooks } {
  let indicatorEl: HTMLDivElement | null = null
  let hideTimer: ReturnType<typeof setTimeout> | null = null
  let boundDom: HTMLElement | null = null
  let unbindListeners: (() => void) | null = null

  const clearIndicator = (): void => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    if (indicatorEl?.parentNode) {
      indicatorEl.parentNode.removeChild(indicatorEl)
    }
    indicatorEl = null
  }

  const ensureCleanupListeners = (dom: HTMLElement): void => {
    if (boundDom === dom) return
    unbindListeners?.()
    const onDragLeave = (event: DragEvent): void => {
      if (!(event.relatedTarget instanceof Node) || !dom.contains(event.relatedTarget)) {
        clearIndicator()
      }
    }
    dom.addEventListener('dragleave', onDragLeave)
    dom.addEventListener('drop', clearIndicator)
    dom.addEventListener('dragend', clearIndicator)
    boundDom = dom
    unbindListeners = () => {
      dom.removeEventListener('dragleave', onDragLeave)
      dom.removeEventListener('drop', clearIndicator)
      dom.removeEventListener('dragend', clearIndicator)
      boundDom = null
      unbindListeners = null
    }
  }

  return {
    ...base,
    hooks: {
      ...base.hooks,
      computeDropPosition(context) {
        const result = base.hooks?.computeDropPosition?.(context) ?? context.defaultPosition
        if (result?.orientation !== 'block-horizontal') {
          clearIndicator()
          return result
        }

        const { view } = context
        const matching = matchingCollapsedSectionsForCursor(view.state, result.pos)
        if (matching.length === 0) {
          clearIndicator()
          return result
        }

        let outerSection = matching[0]
        let adjustedPos = result.pos
        for (const section of matching) {
          if (section.from < outerSection.from) outerSection = section
          if (section.to > adjustedPos) adjustedPos = section.to
        }

        const headingDom = view.nodeDOM(outerSection.from)
        if (!(headingDom instanceof HTMLElement)) {
          clearIndicator()
          return null
        }

        const headingRect = headingDom.getBoundingClientRect()
        let y = headingRect.bottom
        const $adjusted = view.state.doc.resolve(adjustedPos)
        if ($adjusted.nodeAfter) {
          const nextDom = view.nodeDOM(adjustedPos)
          if (nextDom instanceof HTMLElement) {
            const nextRect = nextDom.getBoundingClientRect()
            if (nextRect.width > 0 || nextRect.height > 0) {
              y = (headingRect.bottom + nextRect.top) / 2
            }
          }
        }

        const editorRect = view.dom.getBoundingClientRect()
        const scaleX =
          view.dom.offsetWidth > 0 && editorRect.width > 0
            ? editorRect.width / view.dom.offsetWidth
            : 1
        const scaleY =
          view.dom.offsetHeight > 0 && editorRect.height > 0
            ? editorRect.height / view.dom.offsetHeight
            : 1
        const offsetParent =
          view.dom.offsetParent instanceof HTMLElement ? view.dom.offsetParent : document.body
        const { parentLeft, parentTop } = getParentOffsets(offsetParent)
        const halfHeight = (DROP_CURSOR_WIDTH_PX / 2) * scaleY
        const top = y - halfHeight
        const bottom = y + halfHeight

        if (!indicatorEl || indicatorEl.parentNode !== offsetParent) {
          clearIndicator()
          indicatorEl = offsetParent.appendChild(document.createElement('div'))
          indicatorEl.className =
            'prosemirror-dropcursor-block prosemirror-dropcursor-block-horizontal'
          indicatorEl.style.cssText = `position: absolute; z-index: 50; pointer-events: none; background-color: ${DROP_CURSOR_COLOR};`
        }

        indicatorEl.style.left = `${(headingRect.left - parentLeft) / scaleX}px`
        indicatorEl.style.top = `${(top - parentTop) / scaleY}px`
        indicatorEl.style.width = `${(headingRect.right - headingRect.left) / scaleX}px`
        indicatorEl.style.height = `${(bottom - top) / scaleY}px`

        ensureCleanupListeners(view.dom)
        if (hideTimer !== null) clearTimeout(hideTimer)
        hideTimer = setTimeout(clearIndicator, DROP_CURSOR_TIMEOUT_MS)

        return null
      }
    }
  }
}
