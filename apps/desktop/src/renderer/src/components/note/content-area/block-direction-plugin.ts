import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Mapping } from '@tiptap/pm/transform'

/**
 * A bilingual note has Persian or Arabic blocks next to English ones, and the UI
 * language owns only one of them. Each text block takes the direction of its first
 * strong character, and so does the block container around it, so alignment, list
 * marker side and nested indent follow the text a block holds. A block holding lines
 * in both directions keeps its first line's direction; editor-rtl.css then gives each
 * line its own. Decoration only: the
 * document, the markdown file and synced data are unchanged.
 *
 * It sets an explicit `dir` instead of `dir="auto"` because auto skips descendants
 * that carry their own `dir`, so a container could never resolve from its content.
 *
 * Why a persistent node-keyed DecorationSet subclass instead of DecorationSet.create
 * or DecorationSet.map:
 * BlockNote puts every top-level `blockContainer` as a direct child of one `blockGroup`.
 * On a 5,000-block note, ProseMirror's stock DecorationSet hits four O(N^2) loops:
 * `buildTree` (takeSpansForNode), `mapInner` (NodeType.valid -> Fragment.findIndex),
 * `mapChildren` rebuild on splits/merges, and `forChild` linear scans during `docView.update`.
 * Because each node's `dir` depends solely on that immutable ProseMirror node, keying
 * both resolved directions and per-node DecorationSets by node identity in WeakMaps
 * makes selection transactions O(1) (same set reference), edits O(changed blocks) for
 * text inspection, and `forChild`/`eq` O(1) for every unchanged block.
 */

type Direction = 'ltr' | 'rtl'

const FIRST_LETTER = /\p{L}/u
const RTL_SCRIPT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/
const LTR_ATTRS = { dir: 'ltr' } as const
const RTL_ATTRS = { dir: 'rtl' } as const
const NO_DECORATIONS: Decoration[] = []
// Non-multiple-of-3 length distinguishes BlockDirectionDecorationSet from every
// stock DecorationSet (whose `children` is flat `[from, to, child]` triples,
// including `DecorationSet.empty` with length 0), so `stockSet.eq(this)` always
// short-circuits to `false` without reading any element of `this.children`.
const NON_PLAIN_CHILDREN_SENTINEL: readonly unknown[] = [null]

const directionCache = new WeakMap<ProseMirrorNode, Direction | null>()
const decorationSetCache = new WeakMap<ProseMirrorNode, DecorationSet>()

export const BLOCK_DIRECTION_PLUGIN_KEY = new PluginKey<DecorationSet>('blockDirection')

/** Direction of the first letter in `text`, or null when it has none. */
export function firstStrongDirection(text: string): Direction | null {
  for (const char of text) {
    if (FIRST_LETTER.test(char)) return RTL_SCRIPT.test(char) ? 'rtl' : 'ltr'
  }
  return null
}

/** A block whose own text sets its direction. Code always reads left to right. */
function isTextBlock(node: ProseMirrorNode): boolean {
  return node.type.spec.group === 'blockContent' && node.inlineContent && !node.type.spec.code
}

/**
 * Resolved direction for a single node, cached by immutable ProseMirror node identity.
 * A task block has no inline content: its row renders the `title` prop, so the title
 * decides its container's direction.
 */
function nodeDirection(node: ProseMirrorNode): Direction | null {
  const cached = directionCache.get(node)
  if (cached !== undefined) return cached

  let dir: Direction | null = null
  if (node.type.name === 'blockContainer') {
    const first = node.firstChild
    if (first) {
      if (isTextBlock(first)) {
        dir = nodeDirection(first)
      } else if (first.type.name === 'taskBlock') {
        const title: unknown = first.attrs.title
        dir = typeof title === 'string' ? firstStrongDirection(title) : null
      }
    }
  } else if (isTextBlock(node)) {
    dir = firstStrongDirection(node.textContent)
  }

  directionCache.set(node, dir)
  return dir
}

function makeNodeDecoration(from: number, to: number, dir: Direction): Decoration {
  return Decoration.node(from, to, dir === 'rtl' ? RTL_ATTRS : LTR_ATTRS)
}

class BlockDirectionDecorationSet extends DecorationSet {
  private node!: ProseMirrorNode
  private cachedLocals: Decoration[] | null = null

  static createForNode(node: ProseMirrorNode): BlockDirectionDecorationSet {
    // prosemirror-view's runtime DecorationSet constructor expects `(local, children)`
    // and reads `.length` on both, while its .d.ts omits constructor parameters.
    const instance: unknown = Reflect.construct(
      DecorationSet,
      [NO_DECORATIONS, NON_PLAIN_CHILDREN_SENTINEL],
      BlockDirectionDecorationSet
    )
    if (!(instance instanceof BlockDirectionDecorationSet)) {
      throw new TypeError('Failed to construct BlockDirectionDecorationSet')
    }
    instance.node = node
    instance.cachedLocals = null
    return instance
  }

  localsInner(): Decoration[] {
    if (this.cachedLocals !== null) return this.cachedLocals
    const parent = this.node
    let result: Decoration[] | null = null
    let offset = 0
    for (let i = 0; i < parent.childCount; i++) {
      const child = parent.child(i)
      const dir = nodeDirection(child)
      if (dir !== null) {
        if (result === null) result = []
        result.push(makeNodeDecoration(offset, offset + child.nodeSize, dir))
      }
      offset += child.nodeSize
    }
    this.cachedLocals = result ?? NO_DECORATIONS
    return this.cachedLocals
  }

  locals(): Decoration[] {
    return this.localsInner()
  }

  override forChild(_offset: number, child: ProseMirrorNode): DecorationSet {
    return decorationsForNode(child)
  }

  eq(other: DecorationSet): boolean {
    if (this === other) return true
    if (other instanceof BlockDirectionDecorationSet) return this.node === other.node
    return false
  }

  override map(_mapping: Mapping, doc: ProseMirrorNode): DecorationSet {
    return decorationsForNode(doc)
  }

  override find(
    start?: number,
    end?: number,
    predicate?: (spec: unknown) => boolean
  ): Decoration[] {
    const result: Decoration[] = []
    this.collectInto(start ?? 0, end ?? 1e9, result, 0, predicate)
    return result
  }

  override add(doc: ProseMirrorNode, decorations: Decoration[]): DecorationSet {
    if (decorations.length === 0) return this
    return DecorationSet.create(doc, this.find()).add(doc, decorations)
  }

  override remove(decorations: Decoration[]): DecorationSet {
    if (decorations.length === 0) return this
    return DecorationSet.create(this.node, this.find()).remove(decorations)
  }

  private collectInto(
    start: number,
    end: number,
    result: Decoration[],
    offset: number,
    predicate?: (spec: unknown) => boolean
  ): void {
    const parent = this.node
    let childPos = 0
    for (let i = 0; i < parent.childCount; i++) {
      const child = parent.child(i)
      const childEnd = childPos + child.nodeSize
      if (childPos <= end && childEnd >= start) {
        const dir = nodeDirection(child)
        if (dir !== null) {
          const deco = makeNodeDecoration(childPos + offset, childEnd + offset, dir)
          if (!predicate || predicate(deco.spec)) result.push(deco)
        }
      }
      childPos = childEnd
      if (childPos > end) break
    }
    childPos = 0
    for (let i = 0; i < parent.childCount; i++) {
      const child = parent.child(i)
      const childEnd = childPos + child.nodeSize
      if (childPos < end && childEnd > start) {
        const sub = decorationsForNode(child)
        if (sub instanceof BlockDirectionDecorationSet) {
          const childOff = childPos + 1
          sub.collectInto(start - childOff, end - childOff, result, offset + childOff, predicate)
        }
      }
      childPos = childEnd
      if (childPos >= end) break
    }
  }
}

function decorationsForNode(node: ProseMirrorNode): DecorationSet {
  if (node.isLeaf || node.inlineContent || node.childCount === 0) return DecorationSet.empty
  if (node.childCount === 1) {
    const only = node.firstChild
    if (only && (only.isLeaf || only.inlineContent) && !isTextBlock(only)) {
      return DecorationSet.empty
    }
  }
  const cached = decorationSetCache.get(node)
  if (cached !== undefined) return cached
  const set = BlockDirectionDecorationSet.createForNode(node)
  decorationSetCache.set(node, set)
  return set
}

export function buildBlockDirectionDecorations(doc: ProseMirrorNode): DecorationSet {
  return decorationsForNode(doc)
}

export function createBlockDirectionPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: BLOCK_DIRECTION_PLUGIN_KEY,
    state: {
      init: (_config, state) => buildBlockDirectionDecorations(state.doc),
      apply(tr, prev, _oldState, newState) {
        if (!tr.docChanged) return prev
        return buildBlockDirectionDecorations(newState.doc)
      }
    },
    props: {
      decorations: (state) => BLOCK_DIRECTION_PLUGIN_KEY.getState(state) ?? DecorationSet.empty
    }
  })
}
