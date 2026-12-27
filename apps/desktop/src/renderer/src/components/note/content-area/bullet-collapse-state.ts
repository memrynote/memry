import { PluginKey } from '@tiptap/pm/state'
import type { EditorState } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { DecorationSet } from '@tiptap/pm/view'

export const BULLET_COLLAPSE_PLUGIN_KEY = new PluginKey<BulletCollapseState>('bulletCollapse')

export interface BulletCollapseState {
  /** Ids of the `blockContainer`s whose children are hidden. */
  collapsed: ReadonlySet<string>
  decorations: DecorationSet
}

export interface NodeRange {
  from: number
  to: number
}

export interface CollapsibleBlock {
  id: string
  kind: 'bullet' | 'heading'
  /** Offset right before the block's `blockContainer`. */
  from: number
  /**
   * Where the chevron widget goes: right after the block's content node, which
   * is the `blockGroup`'s open position when the block has children.
   */
  togglePos: number
  /** Offset right after the block's own `blockContainer`. */
  blockTo: number
  /**
   * Offset right after the last sibling hidden by this block. Equals `blockTo`
   * for bullets and for headings that only have nested children.
   */
  sectionTo: number
  /** Heading level (1..6) when `kind === 'heading'`. */
  level?: number
  /** Nodes hidden while folded, in document order and contiguous. */
  hidden: NodeRange[]
}

export interface HeadingSectionRange {
  id: string
  /** Offset right before the heading's `blockContainer`. */
  from: number
  /** Offset right after the heading's content node (start of own nested `blockGroup`, if any). */
  togglePos: number
  /** Offset right after the heading's own `blockContainer`. */
  headingTo: number
  /** Offset right after the last sibling block in this heading's section (equals `headingTo` when only nested children exist). */
  to: number
  level: number
}

function headingLevel(container: ProseMirrorNode): number | null {
  const content = container.firstChild
  if (content?.type.name !== 'heading') return null
  if (content.attrs.isToggleable === true) return null
  const level = Number(content.attrs.level)
  return Number.isFinite(level) ? level : null
}

/**
 * Collects every foldable block for decoration rendering. When `collapsed` is
 * provided, skips the O(N) sibling scan on uncollapsed headings (an O(1) check
 * of the immediately following sibling suffices to know whether the heading has
 * a section), keeping structural rebuilds linear even on heading-dense notes.
 */
export function findCollapsibleBlocksForDecorations(
  doc: ProseMirrorNode,
  collapsed: ReadonlySet<string>
): CollapsibleBlock[] {
  const blocks: CollapsibleBlock[] = []
  doc.descendants((node, pos, parent, index) => {
    if (node.type.name !== 'blockContainer') return true
    const content = node.firstChild
    const id = typeof node.attrs.id === 'string' ? node.attrs.id : ''
    if (!content || !id) return true
    const togglePos = pos + 1 + content.nodeSize
    const blockTo = pos + node.nodeSize
    const group = node.lastChild
    const ownGroup: NodeRange[] =
      group?.type.name === 'blockGroup' ? [{ from: togglePos, to: togglePos + group.nodeSize }] : []

    if (content.type.name === 'bulletListItem') {
      if (ownGroup.length > 0) {
        blocks.push({
          id,
          kind: 'bullet',
          from: pos,
          togglePos,
          blockTo,
          sectionTo: blockTo,
          hidden: ownGroup
        })
      }
      return true
    }

    const level = headingLevel(node)
    if (level === null || !parent) return true

    if (!collapsed.has(id)) {
      const nextSibling = index + 1 < parent.childCount ? parent.child(index + 1) : null
      const nextContent = nextSibling?.firstChild
      const nextStopsSection =
        nextContent?.type.name === 'heading' && Number(nextContent.attrs.level) <= level
      if (ownGroup.length > 0 || (nextSibling !== null && !nextStopsSection)) {
        blocks.push({
          id,
          kind: 'heading',
          from: pos,
          togglePos,
          blockTo,
          sectionTo: blockTo,
          level,
          hidden: ownGroup
        })
      }
      return true
    }

    const hidden = [...ownGroup]
    let siblingPos = blockTo
    for (let i = index + 1; i < parent.childCount; i++) {
      const sibling = parent.child(i)
      // Any heading ends the section at its level, toggleable or not.
      const siblingContent = sibling.firstChild
      if (siblingContent?.type.name === 'heading' && Number(siblingContent.attrs.level) <= level) {
        break
      }
      hidden.push({ from: siblingPos, to: siblingPos + sibling.nodeSize })
      siblingPos += sibling.nodeSize
    }
    if (hidden.length > 0) {
      blocks.push({
        id,
        kind: 'heading',
        from: pos,
        togglePos,
        blockTo,
        sectionTo: siblingPos,
        level,
        hidden
      })
    }
    return true
  })
  return blocks
}

/**
 * Every foldable block: bullet list items with nested blocks, and headings with
 * a non-empty section.
 *
 * A `blockContainer`'s content is `blockContent blockGroup?`, so "has children"
 * is exactly "its last child is a `blockGroup`" — a container with no nesting
 * has the content node as both first and last child, which the type check
 * below rejects.
 */
export function findCollapsibleBlocks(doc: ProseMirrorNode): CollapsibleBlock[] {
  const blocks: CollapsibleBlock[] = []
  doc.descendants((node, pos, parent, index) => {
    if (node.type.name !== 'blockContainer') return true
    const content = node.firstChild
    const id = typeof node.attrs.id === 'string' ? node.attrs.id : ''
    if (!content || !id) return true
    const togglePos = pos + 1 + content.nodeSize
    const blockTo = pos + node.nodeSize
    const group = node.lastChild
    const ownGroup: NodeRange[] =
      group?.type.name === 'blockGroup' ? [{ from: togglePos, to: togglePos + group.nodeSize }] : []

    if (content.type.name === 'bulletListItem') {
      if (ownGroup.length > 0) {
        blocks.push({
          id,
          kind: 'bullet',
          from: pos,
          togglePos,
          blockTo,
          sectionTo: blockTo,
          hidden: ownGroup
        })
      }
      return true
    }

    const level = headingLevel(node)
    if (level === null || !parent) return true
    const hidden = [...ownGroup]
    let siblingPos = blockTo
    for (let i = index + 1; i < parent.childCount; i++) {
      const sibling = parent.child(i)
      // Any heading ends the section at its level, toggleable or not.
      const siblingContent = sibling.firstChild
      if (siblingContent?.type.name === 'heading' && Number(siblingContent.attrs.level) <= level) {
        break
      }
      hidden.push({ from: siblingPos, to: siblingPos + sibling.nodeSize })
      siblingPos += sibling.nodeSize
    }
    if (hidden.length > 0) {
      blocks.push({
        id,
        kind: 'heading',
        from: pos,
        togglePos,
        blockTo,
        sectionTo: siblingPos,
        level,
        hidden
      })
    }
    return true
  })
  return blocks
}

/** Every currently collapsed heading section in document order. */
export function findCollapsedHeadingSections(state: EditorState): HeadingSectionRange[] {
  const collapsed = BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.collapsed
  if (!collapsed || collapsed.size === 0) return []
  const sections: HeadingSectionRange[] = []
  for (const block of findCollapsibleBlocks(state.doc)) {
    if (block.kind !== 'heading' || block.level === undefined || !collapsed.has(block.id)) {
      continue
    }
    sections.push({
      id: block.id,
      from: block.from,
      togglePos: block.togglePos,
      headingTo: block.blockTo,
      to: block.sectionTo,
      level: block.level
    })
  }
  return sections
}

export function findCollapsedHeadingSection(
  state: EditorState,
  blockId: string
): HeadingSectionRange | null {
  return findCollapsedHeadingSections(state).find((section) => section.id === blockId) ?? null
}
