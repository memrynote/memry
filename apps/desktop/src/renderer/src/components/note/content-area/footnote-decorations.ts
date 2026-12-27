import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { scanFootnotes } from '@memry/shared/footnotes'
import { expandToTextblocks, getTransactionChangedRange, isFullDocRange } from './pm-changed-range'

/**
 * Footnotes stay plain text in the document (BBF-24): no node, no schema
 * change, so the file and older builds see the same bytes. This plugin only
 * decorates. A reference shows as its number until the caret enters it, and a
 * definition line reads subdued in place.
 */

interface FootnoteDefinitionView {
  number: number | null
  text: string
}

interface FootnoteRefRange {
  from: number
  to: number
  number: number
  key: string
}

interface DocFootnotes {
  /** Keyed by lower-cased label. */
  definitions: Map<string, FootnoteDefinitionView>
  references: FootnoteRefRange[]
  definitionRanges: Array<{ from: number; to: number }>
  hasFootnoteSyntax: boolean
  decorations: DecorationSet
  activeRefMask: string
}

export interface FootnoteHover {
  number: number
  text: string
  /** Viewport point under the marker's line, where the card opens. */
  anchor: { left: number; top: number }
}

export const FOOTNOTE_PLUGIN_KEY = new PluginKey<DocFootnotes>('footnotes')

const OBJECT_REPLACEMENT = '\uFFFC'
const DEFINITION_MARKER = /^\[\^[^\s[\]]+\]:[ \t]*/
const CONTINUATION_BLOCK_INDENT = /^(?: {4}|\t)/
const EMPTY_DEFINITIONS = new Map<string, FootnoteDefinitionView>()
const EMPTY_REFERENCES: FootnoteRefRange[] = []
const EMPTY_DEFINITION_RANGES: Array<{ from: number; to: number }> = []
const EMPTY_FOOTNOTES: DocFootnotes = {
  definitions: EMPTY_DEFINITIONS,
  references: EMPTY_REFERENCES,
  definitionRanges: EMPTY_DEFINITION_RANGES,
  hasFootnoteSyntax: false,
  decorations: DecorationSet.empty,
  activeRefMask: ''
}

/** What an inline node reads as in the hover card: a wiki link as its label. */
function leafText(node: ProseMirrorNode): string {
  if (node.type.name === 'hardBreak') return '\n'
  const { alias, target } = node.attrs as { alias?: string; target?: string }
  return alias || target || node.textContent
}

function rangeHasFootnoteSyntax(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (!node.isTextblock) return true
    if (!node.type.spec.code && node.textContent.includes('[^')) {
      found = true
    }
    return false
  })
  return found
}

function rangeHasIndentedContinuation(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (!node.isTextblock) return true
    if (!node.type.spec.code && CONTINUATION_BLOCK_INDENT.test(node.textContent)) {
      found = true
    }
    return false
  })
  return found
}

/** O(1) check of the single textblock immediately following `afterPos` for a GFM continuation indent. */
function nextTextblockIsIndentedContinuation(doc: ProseMirrorNode, afterPos: number): boolean {
  if (afterPos >= doc.content.size) return false
  let checked = false
  let indented = false
  doc.nodesBetween(afterPos, doc.content.size, (node, pos) => {
    if (checked) return false
    if (!node.isTextblock) return true
    if (pos < afterPos) return false
    checked = true
    indented = !node.type.spec.code && CONTINUATION_BLOCK_INDENT.test(node.textContent)
    return false
  })
  return indented
}

function docHasFootnoteSyntax(doc: ProseMirrorNode): boolean {
  return rangeHasFootnoteSyntax(doc, 0, doc.content.size)
}

function computeActiveRefMask(
  references: readonly FootnoteRefRange[],
  selection: Selection
): string {
  if (references.length === 0) return ''
  const { from: caretFrom, to: caretTo } = selection
  let mask = ''
  for (let i = 0; i < references.length; i++) {
    const ref = references[i]
    if (caretFrom <= ref.to && caretTo >= ref.from) {
      mask += mask ? `,${i}` : String(i)
    }
  }
  return mask
}

function buildFootnoteDecorations(
  doc: ProseMirrorNode,
  definitionRanges: readonly { from: number; to: number }[],
  references: readonly FootnoteRefRange[],
  selection: Selection
): { decorations: DecorationSet; activeRefMask: string } {
  if (definitionRanges.length === 0 && references.length === 0) {
    return { decorations: DecorationSet.empty, activeRefMask: '' }
  }
  const { from: caretFrom, to: caretTo } = selection
  const decorations: Decoration[] = []
  for (const { from, to } of definitionRanges) {
    decorations.push(Decoration.inline(from, to, { class: 'footnote-def' }))
  }
  let activeRefMask = ''
  for (let i = 0; i < references.length; i++) {
    const { from, to, number, key } = references[i]
    const editing = caretFrom <= to && caretTo >= from
    if (editing) activeRefMask += activeRefMask ? `,${i}` : String(i)
    decorations.push(
      Decoration.inline(from, to, {
        class: editing ? 'footnote-ref footnote-ref-editing' : 'footnote-ref',
        'data-footnote-number': String(number),
        'data-footnote-label': key
      })
    )
  }
  return {
    decorations: DecorationSet.create(doc, decorations),
    activeRefMask
  }
}

/**
 * The document as markdown-shaped text for `scanFootnotes`, with the doc
 * position of every character. Blocks are separated by a blank line, inline
 * code is masked, and an inline node is one placeholder character.
 */
function docText(doc: ProseMirrorNode): { text: string; positions: number[] } {
  let text = ''
  const positions: number[] = []
  const append = (chunk: string, pos: number | null): void => {
    text += chunk
    for (let i = 0; i < chunk.length; i++) positions.push(pos === null ? -1 : pos + i)
  }

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    if (text) append('\n\n', null)
    if (node.type.spec.code) return false
    node.forEach((child, offset) => {
      const at = pos + 1 + offset
      if (child.isText) {
        const value = child.text ?? ''
        const code = child.marks.some((mark) => mark.type.name === 'code')
        append(code ? ' '.repeat(value.length) : value, at)
      } else {
        append(child.type.name === 'hardBreak' ? '\n' : OBJECT_REPLACEMENT, at)
      }
    })
    return false
  })
  return { text, positions }
}

function collect(doc: ProseMirrorNode, selection: Selection): DocFootnotes {
  if (!docHasFootnoteSyntax(doc)) return EMPTY_FOOTNOTES

  const { text, positions } = docText(doc)
  const { references, definitions } = scanFootnotes(text)
  const range = (start: number, end: number) => ({
    from: positions[start],
    to: positions[end - 1] + 1
  })

  const byLabel = new Map<string, FootnoteDefinitionView>()
  for (const definition of definitions) {
    const key = definition.label.toLowerCase()
    if (byLabel.has(key)) continue
    const marker = DEFINITION_MARKER.exec(text.slice(definition.start))?.[0].length ?? 0
    const { from, to } = range(definition.start + marker, definition.end)
    byLabel.set(key, {
      number: definition.number,
      text: from < to ? doc.textBetween(from, to, '\n', leafText) : ''
    })
  }
  const refRanges = references.map((ref) => ({
    ...range(ref.start, ref.end),
    number: ref.number,
    key: ref.label.toLowerCase()
  }))
  const defRanges = definitions.map((definition) => range(definition.start, definition.end))
  const { decorations, activeRefMask } = buildFootnoteDecorations(
    doc,
    defRanges,
    refRanges,
    selection
  )
  return {
    definitions: byLabel,
    references: refRanges,
    definitionRanges: defRanges,
    hasFootnoteSyntax: true,
    decorations,
    activeRefMask
  }
}

export function createFootnotePlugin(onHover?: (hover: FootnoteHover | null) => void): Plugin {
  return new Plugin<DocFootnotes>({
    key: FOOTNOTE_PLUGIN_KEY,
    state: {
      init: (_config, state) => collect(state.doc, state.selection),
      apply(tr, value, oldState, newState) {
        if (!tr.docChanged) {
          if (!value.hasFootnoteSyntax || value.references.length === 0) return value
          const nextMask = computeActiveRefMask(value.references, newState.selection)
          if (nextMask === value.activeRefMask) return value
          const { decorations, activeRefMask } = buildFootnoteDecorations(
            newState.doc,
            value.definitionRanges,
            value.references,
            newState.selection
          )
          return { ...value, decorations, activeRefMask }
        }

        const changed = getTransactionChangedRange(tr, oldState.doc)
        if (!changed || isFullDocRange(changed, newState.doc)) {
          return collect(newState.doc, newState.selection)
        }

        const oldBounds = expandToTextblocks(oldState.doc, changed.oldFrom, changed.oldTo)
        const newBounds = expandToTextblocks(newState.doc, changed.newFrom, changed.newTo)
        const newHasSyntax = rangeHasFootnoteSyntax(newState.doc, newBounds.from, newBounds.to)

        // Fast path: note has zero `[^` syntax and edited range still has none.
        if (!value.hasFootnoteSyntax && !newHasSyntax) return value

        const oldHasSyntax = rangeHasFootnoteSyntax(oldState.doc, oldBounds.from, oldBounds.to)
        if (value.hasFootnoteSyntax && !oldHasSyntax && !newHasSyntax) {
          const touchesDef = value.definitionRanges.some(
            (def) => oldBounds.to > def.from && oldBounds.from < def.to
          )
          const exposedContinuation =
            value.definitionRanges.length > 0 &&
            newBounds.from === newBounds.to &&
            nextTextblockIsIndentedContinuation(newState.doc, newBounds.to)
          if (
            !touchesDef &&
            !exposedContinuation &&
            !rangeHasIndentedContinuation(newState.doc, newBounds.from, newBounds.to)
          ) {
            const mappedRefs = value.references.map((ref) => ({
              ...ref,
              from: tr.mapping.map(ref.from, 1),
              to: tr.mapping.map(ref.to, -1)
            }))
            const mappedDefs = value.definitionRanges.map((def) => ({
              from: tr.mapping.map(def.from, 1),
              to: tr.mapping.map(def.to, -1)
            }))
            const nextMask = computeActiveRefMask(mappedRefs, newState.selection)
            if (nextMask === value.activeRefMask) {
              return {
                ...value,
                references: mappedRefs,
                definitionRanges: mappedDefs,
                decorations: value.decorations.map(tr.mapping, newState.doc)
              }
            }
            const { decorations, activeRefMask } = buildFootnoteDecorations(
              newState.doc,
              mappedDefs,
              mappedRefs,
              newState.selection
            )
            return {
              ...value,
              references: mappedRefs,
              definitionRanges: mappedDefs,
              decorations,
              activeRefMask
            }
          }
        }

        return collect(newState.doc, newState.selection)
      }
    },
    props: {
      decorations(state) {
        return FOOTNOTE_PLUGIN_KEY.getState(state)?.decorations ?? null
      },
      handleDOMEvents: {
        mouseover(view, event) {
          const target =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>('.footnote-ref:not(.footnote-ref-editing)')
              : undefined
          const key = target?.dataset.footnoteLabel
          const definition = key
            ? FOOTNOTE_PLUGIN_KEY.getState(view.state)?.definitions.get(key)
            : undefined
          if (target && definition?.number) {
            // The marker's own box is zero-height (its text is font-size 0),
            // so the card opens under the line the text before it sits on.
            const line = view.coordsAtPos(view.posAtDOM(target, 0), -1)
            onHover?.({
              number: definition.number,
              text: definition.text,
              anchor: { left: target.getBoundingClientRect().left, top: line.bottom }
            })
          }
          return false
        },
        mousedown() {
          onHover?.(null)
          return false
        },
        mouseout(_view, event) {
          if (event.target instanceof Element && event.target.closest('.footnote-ref'))
            onHover?.(null)
          return false
        }
      }
    }
  })
}
