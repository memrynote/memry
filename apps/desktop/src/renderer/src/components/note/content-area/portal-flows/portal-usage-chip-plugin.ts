/**
 * The count chip on a source block: how many notes show it through a portal.
 *
 * A ProseMirror plugin, not a React overlay, so the chip scrolls, wraps and
 * re-lays out with the block it belongs to. The plugin also tells the hook
 * which anchors the document carries (`anchors`), so usage is only looked up
 * for blocks that can be portaled. Counts come in by transaction meta and are
 * never stored in the document: the index is the truth.
 *
 * @module note/content-area/portal-flows/portal-usage-chip-plugin
 */

import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { extractAnchor } from '@memry/shared/portal-block'
import {
  expandToTextblocks,
  getTransactionChangedRange,
  isFullDocRange,
  replaceDecorationsInRange
} from '../pm-changed-range'

export const PORTAL_USAGE_CHIP_CLASS = 'memry-portal-usage-chip'

const COUNTS_META = 'portalUsageCounts'

interface UsageCountsPayload {
  counts: ReadonlyMap<string, number>
  options?: PortalUsageChipOptions
}

interface AnchoredBlockHit {
  pos: number
  anchor: string
  endPos: number
}

export interface PortalUsageChipState {
  /** Anchors the document's blocks end with, in document order. */
  anchors: readonly string[]
  /** Notes showing each anchor; an anchor absent here has no chip. */
  counts: ReadonlyMap<string, number>
  decorations: DecorationSet
  /** Internal sorted anchor positions for incremental updates. */
  anchoredBlocks: readonly AnchoredBlockHit[]
}

export const PORTAL_USAGE_CHIP_KEY = new PluginKey<PortalUsageChipState>('portalUsageChip')

export interface PortalUsageChipOptions {
  /** aria-label for a chip, already translated. */
  label: (count: number) => string
  onOpen: (anchor: string, chip: HTMLElement) => void
}

const EMPTY_HITS: readonly AnchoredBlockHit[] = []
const EMPTY_ANCHORS: readonly string[] = []

function scanAnchoredBlocksInRange(
  doc: ProseMirrorNode,
  from: number,
  to: number
): AnchoredBlockHit[] {
  const found: AnchoredBlockHit[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true
    if (pos < from || pos + node.nodeSize > to) return false
    const text = node.textContent
    if (text.includes('^')) {
      const anchor = extractAnchor(text)
      if (anchor) found.push({ pos, anchor, endPos: pos + 1 + node.content.size })
    }
    return false
  })
  return found
}

/** Where each anchored block's text ends: the widget goes there, after the text. */
export function scanAnchoredBlocks(doc: ProseMirrorNode): { anchor: string; endPos: number }[] {
  return scanAnchoredBlocksInRange(doc, 0, doc.content.size).map(({ anchor, endPos }) => ({
    anchor,
    endPos
  }))
}

function renderChip(anchor: string, count: number, options: PortalUsageChipOptions): HTMLElement {
  const chip = document.createElement('button')
  chip.type = 'button'
  chip.className = `${PORTAL_USAGE_CHIP_CLASS} ms-1.5 inline-flex min-w-[18px] cursor-pointer select-none items-center justify-center rounded-[5px] bg-surface px-1.5 align-middle text-[11px] font-medium leading-[18px] text-text-secondary transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground/60`
  // Inside a contenteditable: the attribute stops the browser editing the
  // button, and tabIndex keeps it out of the tab order so Tab still indents.
  chip.contentEditable = 'false'
  chip.tabIndex = -1
  chip.dataset.anchor = anchor
  chip.setAttribute('aria-label', options.label(count))
  chip.textContent = String(count)
  chip.addEventListener('mousedown', (event) => event.preventDefault())
  chip.addEventListener('click', () => options.onOpen(anchor, chip))
  return chip
}

function buildWidgetsForHits(
  hits: readonly { anchor: string; endPos: number }[],
  counts: ReadonlyMap<string, number>,
  options: PortalUsageChipOptions
): Decoration[] {
  if (counts.size === 0 || hits.length === 0) return []
  const decorations: Decoration[] = []
  for (const { anchor, endPos } of hits) {
    const count = counts.get(anchor) ?? 0
    if (count <= 0) continue
    decorations.push(
      Decoration.widget(endPos, () => renderChip(anchor, count, options), {
        // Keyed by count so a changed number redraws and an unchanged one does
        // not, which would drop hover mid-click.
        key: `${PORTAL_USAGE_CHIP_CLASS}:${anchor}:${count}`,
        side: 1,
        ignoreSelection: true
      })
    )
  }
  return decorations
}

function build(
  doc: ProseMirrorNode,
  counts: ReadonlyMap<string, number>,
  options: PortalUsageChipOptions,
  hits: readonly { anchor: string; endPos: number }[]
): DecorationSet {
  const decorations = buildWidgetsForHits(hits, counts, options)
  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

function sameAnchors(prev: readonly string[], next: readonly AnchoredBlockHit[]): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i].anchor) return false
  }
  return true
}

export function createPortalUsageChipPlugin(options: PortalUsageChipOptions): Plugin {
  let activeOptions = options
  return new Plugin<PortalUsageChipState>({
    key: PORTAL_USAGE_CHIP_KEY,
    state: {
      init: (_config, state) => {
        const hits = scanAnchoredBlocksInRange(state.doc, 0, state.doc.content.size)
        return {
          anchors: hits.length > 0 ? hits.map((hit) => hit.anchor) : EMPTY_ANCHORS,
          counts: new Map(),
          decorations: DecorationSet.empty,
          anchoredBlocks: hits.length > 0 ? hits : EMPTY_HITS
        }
      },
      apply: (tr, prev, oldState, newState) => {
        const meta: ReadonlyMap<string, number> | UsageCountsPayload | undefined =
          tr.getMeta(COUNTS_META)
        if (!meta && !tr.docChanged) return prev
        const incoming = meta ? ('counts' in meta ? meta.counts : meta) : undefined
        if (meta && 'counts' in meta && meta.options) activeOptions = meta.options
        const counts = incoming ?? prev.counts

        if (!tr.docChanged) {
          if (counts.size === 0) {
            return prev.decorations === DecorationSet.empty && counts === prev.counts
              ? prev
              : { ...prev, counts, decorations: DecorationSet.empty }
          }
          return {
            ...prev,
            counts,
            decorations: build(newState.doc, counts, activeOptions, prev.anchoredBlocks)
          }
        }

        const changed = getTransactionChangedRange(tr, oldState.doc)
        if (!changed || isFullDocRange(changed, newState.doc)) {
          const hits = scanAnchoredBlocksInRange(newState.doc, 0, newState.doc.content.size)
          const anchors = sameAnchors(prev.anchors, hits)
            ? prev.anchors
            : hits.length > 0
              ? hits.map((hit) => hit.anchor)
              : EMPTY_ANCHORS
          return {
            anchors,
            counts,
            decorations: build(newState.doc, counts, activeOptions, hits),
            anchoredBlocks: hits.length > 0 ? hits : EMPTY_HITS
          }
        }

        const oldBounds = expandToTextblocks(oldState.doc, changed.oldFrom, changed.oldTo)
        const newBounds = expandToTextblocks(newState.doc, changed.newFrom, changed.newTo)
        const newRangeHits = scanAnchoredBlocksInRange(newState.doc, newBounds.from, newBounds.to)

        // Fast path: document had no anchors and edited range still has none.
        if (prev.anchoredBlocks.length === 0 && newRangeHits.length === 0) {
          if (counts === prev.counts && prev.decorations === DecorationSet.empty) return prev
          return {
            anchors: EMPTY_ANCHORS,
            counts,
            decorations: DecorationSet.empty,
            anchoredBlocks: EMPTY_HITS
          }
        }

        const nextHits: AnchoredBlockHit[] = []
        let inserted = false
        for (const hit of prev.anchoredBlocks) {
          if (hit.pos >= oldBounds.from && hit.pos < oldBounds.to) continue
          if (!inserted && hit.pos >= oldBounds.to) {
            nextHits.push(...newRangeHits)
            inserted = true
          }
          nextHits.push({
            pos: tr.mapping.map(hit.pos, 1),
            endPos: tr.mapping.map(hit.endPos, 1),
            anchor: hit.anchor
          })
        }
        if (!inserted) nextHits.push(...newRangeHits)

        const anchors = sameAnchors(prev.anchors, nextHits)
          ? prev.anchors
          : nextHits.length > 0
            ? nextHits.map((hit) => hit.anchor)
            : EMPTY_ANCHORS

        let decorations: DecorationSet
        if (counts.size === 0) {
          decorations = DecorationSet.empty
        } else if (meta) {
          decorations = build(newState.doc, counts, activeOptions, nextHits)
        } else {
          const mapped = prev.decorations.map(tr.mapping, newState.doc)
          const nextWidgets = buildWidgetsForHits(newRangeHits, counts, activeOptions)
          decorations = replaceDecorationsInRange(
            newState.doc,
            mapped,
            newBounds.from,
            newBounds.to,
            nextWidgets
          )
        }

        return {
          anchors,
          counts,
          decorations,
          anchoredBlocks: nextHits.length > 0 ? nextHits : EMPTY_HITS
        }
      }
    },
    props: {
      decorations: (state) => PORTAL_USAGE_CHIP_KEY.getState(state)?.decorations
    }
  })
}

/** The transaction meta that hands a view its counts (and optional live handlers). */
export function usageCountsMeta(
  counts: ReadonlyMap<string, number>,
  options?: PortalUsageChipOptions
): [string, unknown] {
  return [COUNTS_META, options ? { counts, options } : counts]
}
