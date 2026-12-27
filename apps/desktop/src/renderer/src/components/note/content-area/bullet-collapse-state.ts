import { PluginKey } from '@tiptap/pm/state'
import type { EditorState } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode, NodeType } from '@tiptap/pm/model'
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

interface CollapseNodeTypes {
  blockContainer: NodeType | undefined
  blockGroup: NodeType | undefined
  heading: NodeType | undefined
  bulletListItem: NodeType | undefined
}

function getCollapseNodeTypes(doc: ProseMirrorNode): CollapseNodeTypes {
  const { nodes } = doc.type.schema
  return {
    blockContainer: nodes.blockContainer,
    blockGroup: nodes.blockGroup,
    heading: nodes.heading,
    bulletListItem: nodes.bulletListItem
  }
}

function headingLevelFromContent(
  content: ProseMirrorNode | null,
  headingType: NodeType | undefined
): number | null {
  if (!content || content.type !== headingType) return null
  if (content.attrs.isToggleable === true) return null
  const level = Number(content.attrs.level)
  return Number.isFinite(level) ? level : null
}

/**
 * Any heading — toggleable or not — closes open heading sections of the same
 * or lower (numerically >=) level.
 */
function closingHeadingLevelFromContent(
  content: ProseMirrorNode | null,
  headingType: NodeType | undefined
): number | null {
  if (!content || content.type !== headingType) return null
  const level = Number(content.attrs.level)
  return Number.isNaN(level) ? null : level
}

function shouldRecurseIntoBlockContainer(container: ProseMirrorNode): boolean {
  if (container.childCount > 1) return true
  const first = container.firstChild
  return Boolean(first && !first.isLeaf && !first.isTextblock)
}

function buildCollapsibleBlock(
  node: ProseMirrorNode,
  pos: number,
  parent: ProseMirrorNode | null,
  index: number,
  types: CollapseNodeTypes
): CollapsibleBlock | null {
  const content = node.firstChild
  const id = typeof node.attrs.id === 'string' ? node.attrs.id : ''
  if (!content || !id) return null
  const togglePos = pos + 1 + content.nodeSize
  const blockTo = pos + node.nodeSize
  const group = node.lastChild
  const ownGroup: NodeRange[] =
    types.blockGroup && group?.type === types.blockGroup
      ? [{ from: togglePos, to: togglePos + group.nodeSize }]
      : []

  if (content.type === types.bulletListItem) {
    if (ownGroup.length === 0) return null
    return {
      id,
      kind: 'bullet',
      from: pos,
      togglePos,
      blockTo,
      sectionTo: blockTo,
      hidden: ownGroup
    }
  }

  const level = headingLevelFromContent(content, types.heading)
  if (level === null || !parent) return null

  const hidden = [...ownGroup]
  let siblingPos = blockTo
  for (let i = index + 1; i < parent.childCount; i++) {
    const sibling = parent.child(i)
    // Any heading ends the section at its level, toggleable or not.
    const siblingLevel = closingHeadingLevelFromContent(sibling.firstChild, types.heading)
    if (siblingLevel !== null && siblingLevel <= level) {
      break
    }
    hidden.push({ from: siblingPos, to: siblingPos + sibling.nodeSize })
    siblingPos += sibling.nodeSize
  }
  if (hidden.length === 0) return null

  return {
    id,
    kind: 'heading',
    from: pos,
    togglePos,
    blockTo,
    sectionTo: siblingPos,
    level,
    hidden
  }
}

function collectCollapsibleBlocksForDecorations(
  parent: ProseMirrorNode,
  contentStart: number,
  collapsed: ReadonlySet<string>,
  types: CollapseNodeTypes,
  blocks: CollapsibleBlock[]
): void {
  const openCollapsed: Array<{ block: CollapsibleBlock; level: number }> = []
  const childCount = parent.childCount
  const { blockContainer, blockGroup, heading, bulletListItem } = types

  parent.forEach((child, offset, i) => {
    const childPos = contentStart + offset
    const childEnd = childPos + child.nodeSize
    const content = child.firstChild

    if (openCollapsed.length > 0) {
      const stopLevel = closingHeadingLevelFromContent(content, heading)
      if (stopLevel !== null) {
        while (
          openCollapsed.length > 0 &&
          openCollapsed[openCollapsed.length - 1].level >= stopLevel
        ) {
          const closed = openCollapsed.pop()
          if (closed) closed.block.sectionTo = childPos
        }
      }
      if (openCollapsed.length > 0) {
        const range: NodeRange = { from: childPos, to: childEnd }
        for (let k = 0; k < openCollapsed.length; k++) {
          openCollapsed[k].block.hidden.push(range)
        }
      }
    }

    if (child.type === blockContainer) {
      if (content && (content.type === bulletListItem || content.type === heading)) {
        const id = typeof child.attrs.id === 'string' ? child.attrs.id : ''
        if (id) {
          const togglePos = childPos + 1 + content.nodeSize
          const group = child.lastChild
          const ownGroup: NodeRange[] =
            blockGroup && group?.type === blockGroup
              ? [{ from: togglePos, to: togglePos + group.nodeSize }]
              : []

          if (content.type === bulletListItem) {
            if (ownGroup.length > 0) {
              blocks.push({
                id,
                kind: 'bullet',
                from: childPos,
                togglePos,
                blockTo: childEnd,
                sectionTo: childEnd,
                hidden: ownGroup
              })
            }
          } else {
            const level = headingLevelFromContent(content, heading)
            if (level !== null) {
              const nextSibling = i + 1 < childCount ? parent.child(i + 1) : null
              const nextStopLevel = nextSibling
                ? closingHeadingLevelFromContent(nextSibling.firstChild, heading)
                : null
              const hasSiblingInSection =
                nextSibling !== null && (nextStopLevel === null || nextStopLevel > level)

              if (ownGroup.length > 0 || hasSiblingInSection) {
                const block: CollapsibleBlock = {
                  id,
                  kind: 'heading',
                  from: childPos,
                  togglePos,
                  blockTo: childEnd,
                  sectionTo: childEnd,
                  level,
                  hidden: ownGroup
                }
                blocks.push(block)
                if (collapsed.has(id) && hasSiblingInSection) {
                  openCollapsed.push({ block, level })
                }
              }
            }
          }
        }
      }

      if (shouldRecurseIntoBlockContainer(child)) {
        collectCollapsibleBlocksForDecorations(child, childPos + 1, collapsed, types, blocks)
      }
    } else if (!child.isLeaf && !child.isTextblock) {
      collectCollapsibleBlocksForDecorations(child, childPos + 1, collapsed, types, blocks)
    }
  })

  if (openCollapsed.length > 0) {
    const parentEnd = contentStart + parent.content.size
    for (let i = 0; i < openCollapsed.length; i++) {
      openCollapsed[i].block.sectionTo = parentEnd
    }
  }
}

/**
 * Collects every foldable block for decoration rendering in a single O(N) pass
 * using a monotonic heading stack, skipping leaf/textblock internals and
 * collecting section ranges only for collapsed headings.
 */
export function findCollapsibleBlocksForDecorations(
  doc: ProseMirrorNode,
  collapsed: ReadonlySet<string>
): CollapsibleBlock[] {
  const blocks: CollapsibleBlock[] = []
  collectCollapsibleBlocksForDecorations(doc, 0, collapsed, getCollapseNodeTypes(doc), blocks)
  return blocks
}

/**
 * Finds one foldable block by id without computing sections for unrelated
 * headings. Walks block containers in document order and stops on the first
 * collapsible match.
 */
export function findCollapsibleBlockById(
  doc: ProseMirrorNode,
  blockId: string
): CollapsibleBlock | null {
  if (!blockId) return null
  return walkForBlockById(doc, 0, blockId, getCollapseNodeTypes(doc))
}

function walkForBlockById(
  parent: ProseMirrorNode,
  contentStart: number,
  blockId: string,
  types: CollapseNodeTypes
): CollapsibleBlock | null {
  const { blockContainer } = types
  let found: CollapsibleBlock | null = null
  let childPos = contentStart
  const childCount = parent.childCount
  for (let i = 0; i < childCount; i++) {
    const child = parent.child(i)
    if (child.type === blockContainer) {
      if (child.attrs.id === blockId) {
        found = buildCollapsibleBlock(child, childPos, parent, i, types)
        if (found) return found
      }
      if (shouldRecurseIntoBlockContainer(child)) {
        found = walkForBlockById(child, childPos + 1, blockId, types)
        if (found) return found
      }
    } else if (!child.isLeaf && !child.isTextblock) {
      found = walkForBlockById(child, childPos + 1, blockId, types)
      if (found) return found
    }
    childPos += child.nodeSize
  }
  return null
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
  const types = getCollapseNodeTypes(doc)
  const blocks: CollapsibleBlock[] = []
  doc.descendants((node, pos, parent, index) => {
    if (node.type !== types.blockContainer) return true
    const block = buildCollapsibleBlock(node, pos, parent, index, types)
    if (block) blocks.push(block)
    return true
  })
  return blocks
}

function collectCollapsedHeadingSections(
  parent: ProseMirrorNode,
  contentStart: number,
  collapsed: ReadonlySet<string>,
  types: CollapseNodeTypes,
  sections: HeadingSectionRange[]
): void {
  const openHeadings: HeadingSectionRange[] = []
  const childCount = parent.childCount
  const { blockContainer, blockGroup, heading } = types

  parent.forEach((child, offset, i) => {
    const childPos = contentStart + offset
    const content = child.firstChild

    if (heading && content?.type === heading) {
      const stopLevel = Number(content.attrs.level)
      if (!Number.isNaN(stopLevel) && openHeadings.length > 0) {
        while (
          openHeadings.length > 0 &&
          openHeadings[openHeadings.length - 1].level >= stopLevel
        ) {
          const closed = openHeadings.pop()
          if (closed) closed.to = childPos
        }
      }

      if (
        blockContainer &&
        child.type === blockContainer &&
        content.attrs.isToggleable !== true &&
        Number.isFinite(stopLevel)
      ) {
        const id = typeof child.attrs.id === 'string' ? child.attrs.id : ''
        if (id && collapsed.has(id)) {
          const hasOwnGroup = Boolean(blockGroup && child.lastChild?.type === blockGroup)
          const nextSibling = i + 1 < childCount ? parent.child(i + 1) : null
          const nextStopLevel = nextSibling
            ? closingHeadingLevelFromContent(nextSibling.firstChild, heading)
            : null
          const hasSiblingInSection =
            nextSibling !== null && (nextStopLevel === null || nextStopLevel > stopLevel)

          if (hasOwnGroup || hasSiblingInSection) {
            const childEnd = childPos + child.nodeSize
            const section: HeadingSectionRange = {
              id,
              from: childPos,
              togglePos: childPos + 1 + content.nodeSize,
              headingTo: childEnd,
              to: childEnd,
              level: stopLevel
            }
            sections.push(section)
            if (hasSiblingInSection) {
              openHeadings.push(section)
            }
          }
        }
      }

      if (child.childCount > 1) {
        collectCollapsedHeadingSections(child, childPos + 1, collapsed, types, sections)
      }
      return
    }

    if (child.type === blockContainer) {
      if (shouldRecurseIntoBlockContainer(child)) {
        collectCollapsedHeadingSections(child, childPos + 1, collapsed, types, sections)
      }
    } else if (!child.isLeaf && !child.isTextblock) {
      collectCollapsedHeadingSections(child, childPos + 1, collapsed, types, sections)
    }
  })

  if (openHeadings.length > 0) {
    const parentEnd = contentStart + parent.content.size
    for (let i = 0; i < openHeadings.length; i++) {
      openHeadings[i].to = parentEnd
    }
  }
}

/** Every currently collapsed heading section in document order. */
export function findCollapsedHeadingSections(state: EditorState): HeadingSectionRange[] {
  const collapsed = BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.collapsed
  if (!collapsed || collapsed.size === 0) return []
  const sections: HeadingSectionRange[] = []
  collectCollapsedHeadingSections(
    state.doc,
    0,
    collapsed,
    getCollapseNodeTypes(state.doc),
    sections
  )
  return sections
}

export function findCollapsedHeadingSection(
  state: EditorState,
  blockId: string
): HeadingSectionRange | null {
  const collapsed = BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.collapsed
  if (!collapsed?.has(blockId)) return null
  const block = findCollapsibleBlockById(state.doc, blockId)
  if (block?.kind !== 'heading' || block.level === undefined) return null
  return {
    id: block.id,
    from: block.from,
    togglePos: block.togglePos,
    headingTo: block.blockTo,
    to: block.sectionTo,
    level: block.level
  }
}
