/**
 * Folding a bullet list item's children from a chevron in its gutter.
 *
 * The editor already has a fold — `toggleListItem`, BlockNote's own toggle
 * block — but that is a block TYPE: turning an outline into something foldable
 * means converting every parent line to a different block. Outliners fold the
 * bullets themselves, which is what this adds (user feedback, "toggle section
 * UI"): every `bulletListItem` that has nested blocks gets a chevron beside its
 * marker, and clicking it hides that block's `blockGroup`.
 *
 * The fold is VIEW state, deliberately, and the opposite call from the one
 * `toggle-list-item-block.ts` makes for the toggle block. A toggle carries its
 * fold in a block prop because its `open` prop is part of its serialization
 * contract; a bullet's is not. Notes are stored as markdown, and markdown has
 * no syntax for "this bullet is folded" — a prop would be dropped on the next
 * parse, so persisting it would mean inventing vault syntax for a display
 * preference. Nothing here dispatches a document change: the collapsed set
 * lives in plugin state, the transaction that flips it is selection-only, and
 * neither sync nor the vault file ever sees it.
 *
 * Headings fold the same way (issue #3198), but what they hide is their
 * section, not nested children: every following sibling up to the next heading
 * of the same or a higher level, plus any blocks nested under the heading
 * itself. Toggleable headings are skipped — BlockNote gives them their own
 * persisted toggle, and two chevrons on one row would fight.
 */

import { Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import {
  BULLET_COLLAPSE_PLUGIN_KEY,
  findCollapsibleBlockById,
  findCollapsibleBlocks,
  findCollapsibleBlocksForDecorations,
  findCollapsedHeadingSection,
  findCollapsedHeadingSections,
  type BulletCollapseState,
  type CollapsibleBlock,
  type HeadingSectionRange,
  type NodeRange
} from './bullet-collapse-state'
import { handleCollapsedHeadingDrop } from './collapsed-heading-drag'
import { isSingleBlockTextEdit } from './pm-changed-range'

export {
  BULLET_COLLAPSE_PLUGIN_KEY,
  findCollapsibleBlocks,
  findCollapsedHeadingSection,
  findCollapsedHeadingSections,
  type BulletCollapseState,
  type CollapsibleBlock,
  type HeadingSectionRange,
  type NodeRange
}

/** Class the stylesheet keys the chevron's placement and reveal-on-hover off. */
export const BULLET_TOGGLE_CLASS = 'memry-bullet-toggle'

/**
 * Width, in px, of the gutter the chevron claims inline-start of the block.
 * `base.css` places the button in it and `ContentArea` moves BlockNote's drag
 * handle out of it by the same amount, so the two never share a pixel.
 */
export const BULLET_FOLD_GUTTER = 20

/** Class that hides a folded block's nested group or section siblings. */
export const COLLAPSED_CHILDREN_CLASS = 'memry-collapsed-children'

const TOGGLE_META = 'bulletCollapseToggle'
const TOGGLE_BLOCK_META = 'bulletCollapseToggleBlock'

export interface BulletCollapseLabels {
  expand: string
  collapse: string
  expandSection: string
  collapseSection: string
}

const CHEVRON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>'

function renderToggle(
  block: CollapsibleBlock,
  isCollapsed: boolean,
  labels: BulletCollapseLabels
): HTMLElement {
  const blockId = block.id
  const button = document.createElement('button')
  button.type = 'button'
  button.className = BULLET_TOGGLE_CLASS
  // Both halves matter inside a contenteditable: the attribute keeps the
  // browser from editing the button, and `tabIndex` keeps it out of the tab
  // order so Tab still indents the block it sits on.
  button.contentEditable = 'false'
  button.tabIndex = -1
  button.setAttribute('data-block-id', blockId)
  button.setAttribute('data-collapsed', String(isCollapsed))
  button.setAttribute('aria-expanded', String(!isCollapsed))
  const heading = block.kind === 'heading'
  button.setAttribute(
    'aria-label',
    isCollapsed
      ? heading
        ? labels.expandSection
        : labels.expand
      : heading
        ? labels.collapseSection
        : labels.collapse
  )
  button.innerHTML = CHEVRON_SVG
  return button
}

function pushBlockDecorations(
  target: Decoration[],
  block: CollapsibleBlock,
  isCollapsed: boolean,
  labels: BulletCollapseLabels
): void {
  target.push(
    // Anchored at the `blockGroup`'s open position with `side: -1`, so the
    // button lands between `.bn-block-content` and `.bn-block-group` — the
    // sibling order the `.bn-block-content:hover ~` reveal rule needs. Its
    // own placement is absolute, so DOM order costs no layout.
    Decoration.widget(block.togglePos, () => renderToggle(block, isCollapsed, labels), {
      // Without a key ProseMirror rebuilds the button on every redraw, which
      // would drop the hover state mid-click.
      key: `${BULLET_TOGGLE_CLASS}:${block.id}:${isCollapsed}`,
      side: -1,
      ignoreSelection: true,
      ownerId: block.id
    })
  )
  if (isCollapsed) {
    for (const range of block.hidden) {
      target.push(
        Decoration.node(
          range.from,
          range.to,
          { class: COLLAPSED_CHILDREN_CLASS },
          { ownerId: block.id }
        )
      )
    }
  }
}

function buildDecorations(
  doc: ProseMirrorNode,
  collapsed: ReadonlySet<string>,
  labels: BulletCollapseLabels,
  blocks?: readonly CollapsibleBlock[]
): DecorationSet {
  const decorations: Decoration[] = []
  const resolved = blocks ?? findCollapsibleBlocksForDecorations(doc, collapsed)
  for (const block of resolved) {
    pushBlockDecorations(decorations, block, collapsed.has(block.id), labels)
  }
  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

function updateDecorationsForToggle(
  doc: ProseMirrorNode,
  current: DecorationSet,
  block: CollapsibleBlock,
  isCollapsed: boolean,
  labels: BulletCollapseLabels
): DecorationSet {
  const owned = current.find(
    block.from,
    block.sectionTo,
    (spec: { ownerId?: string }) => spec.ownerId === block.id
  )
  const next: Decoration[] = []
  pushBlockDecorations(next, block, isCollapsed, labels)
  return current.remove(owned).add(doc, next)
}

/**
 * Pull the caret out of a subtree that is about to be hidden.
 *
 * `display: none` does not move the selection, so folding around the caret
 * would leave typing going into content nobody can see.
 */
function moveSelectionOutOfSubtree(
  state: EditorState,
  tr: Transaction,
  block: CollapsibleBlock
): void {
  const { from, to } = state.selection
  const hiddenFrom = block.hidden[0].from
  const hiddenTo = block.hidden[block.hidden.length - 1].to
  if (to <= hiddenFrom || from >= hiddenTo) return
  // `togglePos - 1` is inside the block's own content node, at its end.
  tr.setSelection(TextSelection.near(tr.doc.resolve(block.togglePos - 1), -1))
}

function isPreResolvedBlock(value: unknown, blockId: string): value is CollapsibleBlock {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    'hidden' in value &&
    'from' in value &&
    'sectionTo' in value &&
    value.id === blockId &&
    Array.isArray(value.hidden)
  )
}

/** Flips one block's fold. Exported for tests and for any future shortcut. */
export function toggleBulletCollapse(view: EditorView, blockId: string): boolean {
  const pluginState = BULLET_COLLAPSE_PLUGIN_KEY.getState(view.state)
  if (!pluginState) return false

  const tr = view.state.tr.setMeta(TOGGLE_META, blockId)
  if (!pluginState.collapsed.has(blockId)) {
    const block = findCollapsibleBlockById(view.state.doc, blockId)
    if (block) {
      moveSelectionOutOfSubtree(view.state, tr, block)
      tr.setMeta(TOGGLE_BLOCK_META, block)
    }
  }
  view.dispatch(tr)
  return true
}

export function createBulletCollapsePlugin(labels: BulletCollapseLabels): Plugin {
  return new Plugin<BulletCollapseState>({
    key: BULLET_COLLAPSE_PLUGIN_KEY,

    state: {
      init: (_config, state) => {
        const collapsed = new Set<string>()
        return { collapsed, decorations: buildDecorations(state.doc, collapsed, labels) }
      },

      apply(tr, value, oldState, newState) {
        const toggleMeta: unknown = tr.getMeta(TOGGLE_META)
        const toggledId = typeof toggleMeta === 'string' ? toggleMeta : undefined
        if (toggledId !== undefined) {
          const collapsed = new Set(value.collapsed)
          const isCollapsed = !collapsed.delete(toggledId)
          if (isCollapsed) collapsed.add(toggledId)

          if (!tr.docChanged) {
            const preResolved: unknown = tr.getMeta(TOGGLE_BLOCK_META)
            const block = isPreResolvedBlock(preResolved, toggledId)
              ? preResolved
              : findCollapsibleBlockById(newState.doc, toggledId)
            if (!block) return { collapsed, decorations: value.decorations }
            return {
              collapsed,
              decorations: updateDecorationsForToggle(
                newState.doc,
                value.decorations,
                block,
                isCollapsed,
                labels
              )
            }
          }

          return { collapsed, decorations: buildDecorations(newState.doc, collapsed, labels) }
        }

        if (!tr.docChanged) return value

        // Plain inline text edits inside a single block cannot change block
        // types, heading levels, nesting, or sibling structure: map existing
        // widget and collapsed-section positions directly without rescanning.
        if (isSingleBlockTextEdit(tr, oldState.doc)) {
          return {
            collapsed: value.collapsed,
            decorations: value.decorations.map(tr.mapping, newState.doc)
          }
        }

        // A block that lost its children or section (or was deleted) has no
        // chevron left to un-fold it with, so its id must not linger — content
        // added under it later would otherwise come back mysteriously folded.
        const blocks = findCollapsibleBlocksForDecorations(newState.doc, value.collapsed)
        let collapsed: ReadonlySet<string> = value.collapsed
        if (value.collapsed.size > 0) {
          const live = new Set(blocks.map((block) => block.id))
          let pruned = false
          for (const id of value.collapsed) {
            if (!live.has(id)) {
              pruned = true
              break
            }
          }
          if (pruned) {
            collapsed = new Set([...value.collapsed].filter((id) => live.has(id)))
          }
        }
        return { collapsed, decorations: buildDecorations(newState.doc, collapsed, labels, blocks) }
      }
    },

    props: {
      decorations(state) {
        return BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.decorations ?? null
      },

      handleDrop(view, event, slice, moved) {
        return handleCollapsedHeadingDrop(view, event, slice, moved)
      },

      handleDOMEvents: {
        // mousedown, not click: the button is inside a contenteditable, and
        // letting the default run first would put the caret in the block and
        // scroll it into view before the fold is applied.
        mousedown(view, event) {
          const target = event.target instanceof Element ? event.target : null
          const button = target?.closest(`.${BULLET_TOGGLE_CLASS}`)
          const blockId = button?.getAttribute('data-block-id')
          if (!blockId) return false
          event.preventDefault()
          return toggleBulletCollapse(view, blockId)
        }
      }
    }
  })
}
