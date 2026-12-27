import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, type PartialBlock } from '@blocknote/core'
import { EditorState, TextSelection, type Plugin, type Transaction } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import type { CriticMarkupMark } from '@memry/shared'
import { BULLET_COLLAPSE_PLUGIN_KEY, createBulletCollapsePlugin } from './bullet-collapse-plugin'
import {
  CRITIC_MARKUP_PLUGIN_KEY,
  createCriticMarkupDecorationPlugin
} from './critic-markup-decorations'
import { editorSchema } from './editor-schema'
import { FOOTNOTE_PLUGIN_KEY, createFootnotePlugin } from './footnote-decorations'
import {
  getTransactionChangedRange,
  isFullDocRange,
  isSingleBlockTextEdit
} from './pm-changed-range'
import {
  PORTAL_USAGE_CHIP_KEY,
  createPortalUsageChipPlugin,
  usageCountsMeta
} from './portal-flows/portal-usage-chip-plugin'
import {
  anchorVisibilityKey,
  createAnchorVisibilityPlugin
} from './portal/anchor-visibility-plugin'
import { WIKI_LINK_BROKEN_PLUGIN_KEY, createWikiLinkBrokenPlugin } from './wiki-link-broken-plugin'
import {
  CARD_BLOCK_ATTRIBUTE,
  WIKI_LINK_CARD_PLUGIN_KEY,
  SOLE_LINK_ATTRIBUTE,
  createWikiLinkCardPlugin
} from './wiki-link-card-plugin'

vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({ domain: '', title: '', favicon: '' })
}))

const LABELS = {
  expand: 'Expand nested items',
  collapse: 'Collapse nested items',
  expandSection: 'Expand section',
  collapseSection: 'Collapse section'
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** Build a real BlockNote ProseMirror document, then isolate the plugin(s) under test in a bare EditorState. */
function buildDoc(initialContent: PartialBlock[]): EditorState['doc'] {
  const editor = BlockNoteEditor.create({
    schema: editorSchema,
    initialContent: initialContent as never
  }) as unknown as BlockNoteEditor
  return editor._tiptapEditor.state.doc
}

function createIsolatedState(initialContent: PartialBlock[], plugins: Plugin[]): EditorState {
  return EditorState.create({ doc: buildDoc(initialContent), plugins })
}

function applyTr(state: EditorState, build: (tr: Transaction) => Transaction): EditorState {
  return state.apply(build(state.tr))
}

function findTextPos(doc: EditorState['doc'], needle: string, atEnd = true): number {
  let found = -1
  doc.descendants((node, pos) => {
    if (found !== -1) return false
    if (node.isText && node.text?.includes(needle)) {
      const idx = node.text.indexOf(needle)
      found = pos + idx + (atEnd ? needle.length : 0)
      return false
    }
    return true
  })
  if (found === -1) throw new Error(`Text not found: ${needle}`)
  return found
}

function serializeDecorations(set: DecorationSet | null | undefined) {
  if (!set) return []
  return set
    .find()
    .map((d) => ({
      from: d.from,
      to: d.to,
      spec: d.spec,
      attrs: (d as unknown as { type?: { attrs?: Record<string, string> } }).type?.attrs ?? null
    }))
    .toSorted((a, b) => a.from - b.from || a.to - b.to)
}

function manyParagraphs(count: number): PartialBlock[] {
  return Array.from({ length: count }, (_, i) => ({
    type: 'paragraph' as const,
    content: `Paragraph line ${i} with ordinary prose`
  }))
}

describe('pm-changed-range helpers', () => {
  it('captures ReplaceStep, AddMarkStep, AttrStep, and distinguishes single-block edits', () => {
    const state = createIsolatedState(
      [
        { type: 'paragraph', content: 'Alpha beta' },
        { type: 'heading', props: { level: 1 }, content: 'Title' }
      ],
      []
    )

    const pPos = findTextPos(state.doc, 'Alpha')
    const insertTr = state.tr.insertText('!', pPos)
    const insertRange = getTransactionChangedRange(insertTr, state.doc)
    expect(insertRange).toEqual({ oldFrom: pPos, oldTo: pPos, newFrom: pPos, newTo: pPos + 1 })
    expect(isSingleBlockTextEdit(insertTr, state.doc)).toBe(true)
    expect(isFullDocRange(insertRange!, insertTr.doc)).toBe(false)

    const boldMark = state.schema.marks.bold.create()
    const markTr = state.tr.addMark(pPos - 5, pPos, boldMark)
    const markRange = getTransactionChangedRange(markTr, state.doc)
    expect(markRange).toEqual({
      oldFrom: pPos - 5,
      oldTo: pPos,
      newFrom: pPos - 5,
      newTo: pPos
    })
    expect(isSingleBlockTextEdit(markTr, state.doc)).toBe(true)

    let headingPos = -1
    state.doc.descendants((node, pos) => {
      if (headingPos === -1 && node.type.name === 'heading') headingPos = pos
    })
    const attrTr = state.tr.setNodeMarkup(headingPos, undefined, { level: 2 })
    const attrRange = getTransactionChangedRange(attrTr, state.doc)
    expect(attrRange?.newFrom).toBe(headingPos)
    expect(attrRange!.newTo).toBeGreaterThan(headingPos)
    expect(isSingleBlockTextEdit(attrTr, state.doc)).toBe(false)

    const splitTr = state.tr.split(pPos, 2)
    expect(isSingleBlockTextEdit(splitTr, state.doc)).toBe(false)
  })
})

describe('incremental criticMarkupDecorations', () => {
  it('avoids DecorationSet.create on typing/selection with 0 marks and maps incrementally with active marks', () => {
    let marks: CriticMarkupMark[] = []
    let plain = 'Paragraph line 0 with unique-word prose'
    const plugin = createCriticMarkupDecorationPlugin(
      () => marks,
      () => plain,
      (offset) => offset
    )
    let state = createIsolatedState(
      [{ type: 'paragraph', content: plain }, ...manyParagraphs(80)],
      [plugin]
    )

    const createSpy = vi.spyOn(DecorationSet, 'create')
    const textBetweenSpy = vi.spyOn(Object.getPrototypeOf(state.doc), 'textBetween')
    const p0 = findTextPos(state.doc, 'Paragraph line 0')

    // 0 marks: typing & selection produce 0 DecorationSet.create and 0 textBetween calls.
    state = applyTr(state, (tr) => tr.insertText('x', p0))
    state = applyTr(state, (tr) => tr.setSelection(TextSelection.create(state.doc, p0)))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(textBetweenSpy).toHaveBeenCalledTimes(0)

    // Activate a comment mark and refresh via meta.
    plain = 'Paragraph line 0x with unique-word prose'
    const start = plain.indexOf('unique-word')
    marks = [
      {
        id: 'c1',
        kind: 'comment',
        visibleText: 'unique-word',
        body: 'Note',
        start,
        end: start + 'unique-word'.length
      }
    ]
    state = applyTr(state, (tr) => tr.setMeta('criticMarkupDecorations', true))
    expect(createSpy).toHaveBeenCalledTimes(1)
    const afterMeta = CRITIC_MARKUP_PLUGIN_KEY.getState(state)?.decorations.find() ?? []
    expect(afterMeta).toHaveLength(1)
    expect(state.doc.textBetween(afterMeta[0].from, afterMeta[0].to)).toBe('unique-word')

    // Selection-only tx reuses cached DecorationSet (0 DecorationSet.create, 0 textBetween).
    createSpy.mockClear()
    textBetweenSpy.mockClear()
    state = applyTr(state, (tr) => tr.setSelection(TextSelection.create(state.doc, p0 - 2)))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(textBetweenSpy).toHaveBeenCalledTimes(0)

    // Local typing before the mark shifts it via DecorationSet.map (0 DecorationSet.create).
    state = applyTr(state, (tr) => tr.insertText('ABC', p0 - 5))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(textBetweenSpy).toHaveBeenCalledTimes(0)
    const afterType = CRITIC_MARKUP_PLUGIN_KEY.getState(state)?.decorations.find() ?? []
    expect(afterType).toHaveLength(1)
    expect(state.doc.textBetween(afterType[0].from, afterType[0].to)).toBe('unique-word')

    // Deleting the commented word then retyping it before any meta refresh (same `marks` ref)
    // must restore the highlight rather than leaving it permanently dropped.
    const markStart = afterType[0].from
    const markEnd = afterType[0].to
    state = applyTr(state, (tr) => tr.delete(markStart, markEnd))
    expect(CRITIC_MARKUP_PLUGIN_KEY.getState(state)?.decorations.find()).toHaveLength(0)

    state = applyTr(state, (tr) => tr.insertText('unique-word', markStart))
    const restored = CRITIC_MARKUP_PLUGIN_KEY.getState(state)?.decorations.find() ?? []
    expect(restored).toHaveLength(1)
    expect(state.doc.textBetween(restored[0].from, restored[0].to)).toBe('unique-word')
  })
})

describe('incremental portalUsageChip plugin', () => {
  it('skips DecorationSet.create and full doc.descendants on 0-anchor typing and matches full scan across edits', () => {
    const options = { label: (count: number) => `${count}`, onOpen: () => {} }
    let state = createIsolatedState(manyParagraphs(120), [createPortalUsageChipPlugin(options)])

    const p10 = findTextPos(state.doc, 'Paragraph line 10')
    const createSpy = vi.spyOn(DecorationSet, 'create')
    const descendantsSpy = vi.spyOn(Object.getPrototypeOf(state.doc), 'descendants')
    state = applyTr(state, (tr) => tr.insertText(' edited', p10))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)
    expect(PORTAL_USAGE_CHIP_KEY.getState(state)?.anchors).toEqual([])

    // Add anchors, assign counts, then edit unrelated block + split/delete and compare against full scan.
    state = applyTr(state, (tr) =>
      tr.insertText(' ^anch1', findTextPos(state.doc, 'ordinary prose'))
    )
    state = applyTr(state, (tr) =>
      tr.insertText(' ^anch2', findTextPos(state.doc, 'Paragraph line 50 with ordinary prose'))
    )
    const counts = new Map([
      ['anch1', 2],
      ['anch2', 4]
    ])
    state = applyTr(state, (tr) => tr.setMeta(...usageCountsMeta(counts)))

    const p30 = findTextPos(state.doc, 'Paragraph line 30')
    createSpy.mockClear()
    descendantsSpy.mockClear()
    state = applyTr(state, (tr) => tr.insertText(' quick edit', p30))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    // Split a paragraph between the two anchors and verify parity.
    state = applyTr(state, (tr) => tr.split(findTextPos(state.doc, 'quick'), 2))

    const fresh = EditorState.create({
      doc: state.doc,
      plugins: [createPortalUsageChipPlugin(options)]
    })
    const freshCounted = fresh.apply(fresh.tr.setMeta(...usageCountsMeta(counts)))
    expect(PORTAL_USAGE_CHIP_KEY.getState(state)?.anchors).toEqual(
      PORTAL_USAGE_CHIP_KEY.getState(freshCounted)?.anchors
    )
    expect(serializeDecorations(PORTAL_USAGE_CHIP_KEY.getState(state)?.decorations)).toEqual(
      serializeDecorations(PORTAL_USAGE_CHIP_KEY.getState(freshCounted)?.decorations)
    )
  })
})

describe('incremental anchorVisibility plugin', () => {
  it('does 0 DecorationSet.create and 0 doc.descendants on 0-anchor typing and matches full init with anchors', () => {
    let state = createIsolatedState(manyParagraphs(120), [createAnchorVisibilityPlugin()])

    const p20 = findTextPos(state.doc, 'Paragraph line 20')
    const createSpy = vi.spyOn(DecorationSet, 'create')
    const descendantsSpy = vi.spyOn(Object.getPrototypeOf(state.doc), 'descendants')
    state = applyTr(state, (tr) => tr.insertText(' typed', p20))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    // Add an anchor, then type in an unrelated block: 0 DecorationSet.create, 0 doc.descendants.
    state = applyTr(state, (tr) =>
      tr.insertText(' ^k3x9a2', findTextPos(state.doc, 'Paragraph line 5 with ordinary prose'))
    )
    const p90 = findTextPos(state.doc, 'Paragraph line 90')
    createSpy.mockClear()
    descendantsSpy.mockClear()
    state = applyTr(state, (tr) => tr.insertText(' more', p90))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    const fresh = EditorState.create({
      doc: state.doc,
      plugins: [createAnchorVisibilityPlugin()]
    })
    expect(serializeDecorations(anchorVisibilityKey.getState(state)?.decorations)).toEqual(
      serializeDecorations(anchorVisibilityKey.getState(fresh)?.decorations)
    )
  })
})

describe('incremental footnote decorations plugin', () => {
  it('does 0 DecorationSet.create and 0 doc.descendants without footnotes, detects new syntax, and maps unrelated edits', () => {
    let state = createIsolatedState(manyParagraphs(120), [createFootnotePlugin()])

    const p10 = findTextPos(state.doc, 'Paragraph line 10')
    const createSpy = vi.spyOn(DecorationSet, 'create')
    const descendantsSpy = vi.spyOn(Object.getPrototypeOf(state.doc), 'descendants')
    state = applyTr(state, (tr) => tr.insertText(' plain', p10))
    state = applyTr(state, (tr) => tr.setSelection(TextSelection.create(state.doc, p10)))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    // Introduce footnote ref & def in a previously footnote-free document.
    state = applyTr(state, (tr) =>
      tr.insertText('[^n1]', findTextPos(state.doc, 'Paragraph line 1 with ordinary prose'))
    )
    state = applyTr(state, (tr) =>
      tr.insertText(
        '[^n1]: Footnote body',
        findTextPos(state.doc, 'Paragraph line 119', false),
        findTextPos(state.doc, 'Paragraph line 119 with ordinary prose', true)
      )
    )
    expect(FOOTNOTE_PLUGIN_KEY.getState(state)?.references).toHaveLength(1)
    expect(FOOTNOTE_PLUGIN_KEY.getState(state)?.definitionRanges).toHaveLength(1)

    // Typing in an unrelated block maps decorations without DecorationSet.create or doc.descendants.
    const p50 = findTextPos(state.doc, 'Paragraph line 50')
    createSpy.mockClear()
    descendantsSpy.mockClear()
    state = applyTr(state, (tr) => tr.insertText(' unrelated edit', p50))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    // Differential check against fresh full scan.
    const fresh = EditorState.create({
      doc: state.doc,
      selection: state.selection,
      plugins: [createFootnotePlugin()]
    })
    expect(serializeDecorations(FOOTNOTE_PLUGIN_KEY.getState(state)?.decorations)).toEqual(
      serializeDecorations(FOOTNOTE_PLUGIN_KEY.getState(fresh)?.decorations)
    )
  })

  it('absorbs an indented continuation paragraph when the separator paragraph between it and a definition is deleted', () => {
    let state = createIsolatedState(
      [
        { type: 'paragraph', content: 'Ref[^a]' },
        { type: 'paragraph', content: '[^a]: line 1' },
        { type: 'paragraph', content: 'separator' },
        { type: 'paragraph', content: '    line 2' }
      ],
      [createFootnotePlugin()]
    )

    expect(FOOTNOTE_PLUGIN_KEY.getState(state)?.definitions.get('a')?.text).toBe('line 1')

    // Delete the entire `blockContainer` holding `separator` so newBounds is empty (from === to).
    let sepFrom = -1
    let sepTo = -1
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'blockContainer' && node.textContent === 'separator') {
        sepFrom = pos
        sepTo = pos + node.nodeSize
        return false
      }
      return true
    })
    expect(sepFrom).toBeGreaterThan(-1)

    state = applyTr(state, (tr) => tr.delete(sepFrom, sepTo))

    expect(FOOTNOTE_PLUGIN_KEY.getState(state)?.definitions.get('a')?.text).toBe(
      'line 1\n    line 2'
    )

    const fresh = EditorState.create({
      doc: state.doc,
      selection: state.selection,
      plugins: [createFootnotePlugin()]
    })
    expect(serializeDecorations(FOOTNOTE_PLUGIN_KEY.getState(state)?.decorations)).toEqual(
      serializeDecorations(FOOTNOTE_PLUGIN_KEY.getState(fresh)?.decorations)
    )
  })
})

describe('incremental wikiLinkBroken and wikiLinkCard plugins', () => {
  it('maps decorations on unrelated typing and updates on local link edits and AttrSteps', () => {
    const blocks: PartialBlock[] = [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'First ', styles: {} },
          { type: 'wikiLink', props: { target: 'MissingA', alias: '' } } as never
        ]
      },
      ...manyParagraphs(100),
      {
        type: 'paragraph',
        content: [
          { type: 'wikiLink', props: { target: 'CardTarget', alias: '', size: 'medium' } } as never
        ]
      }
    ]
    let state = createIsolatedState(blocks, [
      createWikiLinkBrokenPlugin(),
      createWikiLinkCardPlugin()
    ])
    state = applyTr(state, (tr) =>
      tr.setMeta('wikiLinkBrokenSet', {
        broken: new Set(['missinga', 'missingb']),
        objects: new Map()
      })
    )

    expect(WIKI_LINK_BROKEN_PLUGIN_KEY.getState(state)?.decorations.find()).toHaveLength(1)
    expect(WIKI_LINK_CARD_PLUGIN_KEY.getState(state)?.find()).toHaveLength(2)

    // Typing in an unrelated paragraph triggers 0 DecorationSet.create and 0 doc.descendants calls.
    const p40 = findTextPos(state.doc, 'Paragraph line 40')
    const createSpy = vi.spyOn(DecorationSet, 'create')
    const descendantsSpy = vi.spyOn(Object.getPrototypeOf(state.doc), 'descendants')
    state = applyTr(state, (tr) => tr.insertText(' hello', p40))
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    // Inserting a broken wikiLink into paragraph 40 decorates it immediately.
    const wikiNode = state.schema.nodes.wikiLink.create({ target: 'MissingB', alias: '' })
    state = applyTr(state, (tr) => tr.insert(findTextPos(state.doc, 'hello'), wikiNode))
    expect(WIKI_LINK_BROKEN_PLUGIN_KEY.getState(state)?.decorations.find()).toHaveLength(2)

    // Typing text beside the sole card link removes its card decoration; deleting restores it.
    let cardLinkPos = -1
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'wikiLink' && node.attrs.target === 'CardTarget') cardLinkPos = pos
    })
    expect(cardLinkPos).toBeGreaterThan(0)
    state = applyTr(state, (tr) => tr.insertText(' extra', cardLinkPos + 1))
    expect(WIKI_LINK_CARD_PLUGIN_KEY.getState(state)?.find()).toHaveLength(0)

    state = applyTr(state, (tr) => tr.delete(cardLinkPos + 1, cardLinkPos + 7))
    const cardDecos = WIKI_LINK_CARD_PLUGIN_KEY.getState(state)?.find() ?? []
    expect(cardDecos).toHaveLength(2)
    expect(
      (cardDecos[0] as unknown as { type: { attrs: Record<string, string> } }).type.attrs[
        CARD_BLOCK_ATTRIBUTE
      ]
    ).toBe('medium')
    expect(
      (cardDecos[1] as unknown as { type: { attrs: Record<string, string> } }).type.attrs[
        SOLE_LINK_ATTRIBUTE
      ]
    ).toBe('medium')

    // Changing card size via setNodeMarkup (AttrStep) updates decoration incrementally.
    state = applyTr(state, (tr) =>
      tr.setNodeMarkup(cardLinkPos, undefined, {
        ...state.doc.nodeAt(cardLinkPos)?.attrs,
        size: 'small'
      })
    )
    const resizedDecos = WIKI_LINK_CARD_PLUGIN_KEY.getState(state)?.find() ?? []
    expect(resizedDecos).toHaveLength(2)
    expect(
      (resizedDecos[0] as unknown as { type: { attrs: Record<string, string> } }).type.attrs[
        CARD_BLOCK_ATTRIBUTE
      ]
    ).toBe('small')
    expect(
      (resizedDecos[1] as unknown as { type: { attrs: Record<string, string> } }).type.attrs[
        SOLE_LINK_ATTRIBUTE
      ]
    ).toBe('small')

    // Differential check against fresh plugin state.
    const freshBroken = EditorState.create({
      doc: state.doc,
      plugins: [createWikiLinkBrokenPlugin()]
    })
    const freshBrokenSet = freshBroken.apply(
      freshBroken.tr.setMeta('wikiLinkBrokenSet', {
        broken: new Set(['missinga', 'missingb']),
        objects: new Map()
      })
    )
    expect(serializeDecorations(WIKI_LINK_BROKEN_PLUGIN_KEY.getState(state)?.decorations)).toEqual(
      serializeDecorations(WIKI_LINK_BROKEN_PLUGIN_KEY.getState(freshBrokenSet)?.decorations)
    )
  })
})

describe('incremental bulletCollapse plugin', () => {
  it('skips DecorationSet.create and doc.descendants on single-block typing and matches full rebuild', () => {
    const blocks: PartialBlock[] = [
      { id: 'h-one', type: 'heading', props: { level: 1 }, content: 'Section One' },
      { type: 'paragraph', content: 'Body under one' },
      {
        id: 'b-parent',
        type: 'bulletListItem',
        content: 'Parent bullet',
        children: [{ type: 'bulletListItem', content: 'Nested child' }]
      },
      ...manyParagraphs(80),
      { id: 'h-two', type: 'heading', props: { level: 1 }, content: 'Section Two' },
      { type: 'paragraph', content: 'Body under two' }
    ]
    let state = createIsolatedState(blocks, [createBulletCollapsePlugin(LABELS)])

    // Collapse Section Two while keeping Section One expanded.
    state = applyTr(state, (tr) => tr.setMeta('bulletCollapseToggle', 'h-two'))
    expect(BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.collapsed.has('h-two')).toBe(true)

    const hStart = findTextPos(state.doc, 'Section One', false)
    const hEnd = findTextPos(state.doc, 'Section One', true)
    const p10 = findTextPos(state.doc, 'Paragraph line 10', true)
    const createSpy = vi.spyOn(DecorationSet, 'create')
    const descendantsSpy = vi.spyOn(Object.getPrototypeOf(state.doc), 'descendants')
    // Type at start, middle, and end of Section One heading and inside a body paragraph.
    state = applyTr(state, (tr) => tr.insertText('Prefix ', hStart))
    state = applyTr(state, (tr) => tr.insertText(' Suffix', hEnd + 'Prefix '.length))
    state = applyTr(state, (tr) =>
      tr.insertText(' edited', p10 + 'Prefix '.length + ' Suffix'.length)
    )
    expect(createSpy).toHaveBeenCalledTimes(0)
    expect(descendantsSpy).toHaveBeenCalledTimes(0)

    // Differential check: mapped decorations match a fresh full rebuild with the same collapsed set.
    const fresh = EditorState.create({
      doc: state.doc,
      plugins: [createBulletCollapsePlugin(LABELS)]
    })
    const freshCollapsed = fresh.apply(fresh.tr.setMeta('bulletCollapseToggle', 'h-two'))
    expect(serializeDecorations(BULLET_COLLAPSE_PLUGIN_KEY.getState(state)?.decorations)).toEqual(
      serializeDecorations(BULLET_COLLAPSE_PLUGIN_KEY.getState(freshCollapsed)?.decorations)
    )
  })
})
