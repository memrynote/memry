import { beforeAll, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { EditorState, Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, EditorView } from '@tiptap/pm/view'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  BLOCK_DIRECTION_PLUGIN_KEY,
  buildBlockDirectionDecorations,
  createBlockDirectionPlugin,
  firstStrongDirection
} from './block-direction-plugin'

// Same stubs as checkbox-task-conversion.test.ts: the real schema's file and
// diagram blocks touch browser APIs jsdom lacks at import time.
vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('mermaid', () => ({
  default: {
    initialize: () => undefined,
    parse: () => Promise.resolve(true),
    render: () => Promise.resolve({ svg: '<svg/>' })
  }
}))

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
})

const { editorSchema } = await import('./editor-schema')

type DirDecoration = { from: number; to: number; type: { attrs: Record<string, string> } }

/** Naive full-doc reference matching the original blockDirection implementation. */
function referenceBlockDirectionDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  const isText = (node: ProseMirrorNode): boolean =>
    node.type.spec.group === 'blockContent' && node.inlineContent && !node.type.spec.code

  doc.descendants((node, pos) => {
    if (node.type.name === 'blockContainer') {
      const first = node.firstChild
      let text: string | null = null
      if (first) {
        if (isText(first)) text = first.textContent
        else if (first.type.name === 'taskBlock' && typeof first.attrs.title === 'string') {
          text = first.attrs.title
        }
      }
      const dir = text === null ? null : firstStrongDirection(text)
      if (dir) decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir }))
    } else if (isText(node)) {
      const dir = firstStrongDirection(node.textContent)
      if (dir) decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir }))
    }
  })
  return DecorationSet.create(doc, decorations)
}

function snapshotDecorations(
  set: DecorationSet,
  start?: number,
  end?: number
): Array<{ from: number; to: number; dir: string | undefined }> {
  const decos = set.find(start, end) as unknown as DirDecoration[]
  return decos
    .map((d) => ({ from: d.from, to: d.to, dir: d.type.attrs.dir }))
    .toSorted((a, b) => a.from - b.from || a.to - b.to)
}

/** The `dir` each top-level block's container ends up with, in document order. */
function containerDirs(doc: ProseMirrorNode): Array<string | undefined> {
  const decorations = buildBlockDirectionDecorations(doc).find() as unknown as DirDecoration[]
  const dirs: Array<string | undefined> = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockContainer') return true
    dirs.push(decorations.find((d) => d.from === pos)?.type.attrs.dir)
    return false
  })
  return dirs
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function createStateWithDoc(doc: ProseMirrorNode): EditorState {
  return EditorState.create({
    doc,
    plugins: [createBlockDirectionPlugin()]
  })
}

function collectTextBlockPositions(doc: ProseMirrorNode): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = []
  doc.descendants((node, pos) => {
    if (node.type.spec.group === 'blockContent' && node.inlineContent && !node.type.spec.code) {
      ranges.push({ from: pos + 1, to: pos + node.nodeSize - 1 })
    }
  })
  return ranges
}

function simulateViewDecorationPass(doc: ProseMirrorNode, rootSet: DecorationSet): DecorationSet[] {
  const bg = doc.firstChild
  if (!bg) return []
  const bgSet = rootSet.forChild(0, bg) as DecorationSet & {
    locals?: (node: ProseMirrorNode) => Decoration[]
  }
  bgSet.locals?.(bg)
  const childSets: DecorationSet[] = []
  let offset = 0
  for (let i = 0; i < bg.childCount; i++) {
    const child = bg.child(i)
    const sub = bgSet.forChild(offset, child) as DecorationSet & {
      locals?: (node: ProseMirrorNode) => Decoration[]
    }
    sub.locals?.(child)
    childSets.push(sub)
    offset += child.nodeSize
  }
  return childSets
}

function hasEq(value: unknown): value is { eq: (other: DecorationSet) => boolean } {
  return (
    typeof value === 'object' && value !== null && 'eq' in value && typeof value.eq === 'function'
  )
}

function pluginDecorations(
  plugin: ReturnType<typeof createBlockDirectionPlugin>,
  state: EditorState
): DecorationSet {
  const result = plugin.props.decorations?.call(plugin, state)
  if (!(result instanceof DecorationSet)) {
    throw new TypeError('Expected blockDirection plugin to return a DecorationSet')
  }
  return result
}

describe('firstStrongDirection', () => {
  it('reads the first letter, skipping digits, punctuation and emoji', () => {
    expect(firstStrongDirection('مرحبا hello')).toBe('rtl')
    expect(firstStrongDirection('سلام')).toBe('rtl')
    expect(firstStrongDirection('שלום')).toBe('rtl')
    expect(firstStrongDirection('Hello مرحبا')).toBe('ltr')
    expect(firstStrongDirection('1. 🎉 مرحبا')).toBe('rtl')
    expect(firstStrongDirection('123 !?')).toBeNull()
  })
})

describe('block direction decorations', () => {
  it('gives each block the direction of its own text', () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true })
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'سلام\nHello' },
      { type: 'heading', content: 'Hello' },
      { type: 'bulletListItem', content: '123' },
      { type: 'taskBlock', props: { taskId: 't1', title: 'کار فارسی' } },
      { type: 'taskBlock', props: { taskId: 't2', title: 'English task' } },
      { type: 'codeBlock', content: '// توضیح\nconst x = 1' }
    ] as never)
    expect(containerDirs(editor._tiptapEditor.state.doc)).toEqual([
      'rtl',
      'ltr',
      undefined,
      'rtl',
      'ltr',
      undefined
    ])
  })

  it('matches a full-doc rebuild across typing, splits, merges, pastes, undo, and RTL/LTR switches', () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true })
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'Hello world' },
      { type: 'paragraph', content: 'سلام دنیا' },
      { type: 'heading', content: '123 !?' },
      {
        type: 'bulletListItem',
        content: 'مرحبا بالعالم',
        children: [
          { type: 'bulletListItem', content: 'Nested English item' },
          { type: 'bulletListItem', content: 'שלום עולם' }
        ]
      },
      { type: 'taskBlock', props: { taskId: 't1', title: 'English task' } },
      { type: 'codeBlock', content: '// سلام\nconst x = 1' },
      { type: 'paragraph', content: '1. 🎉 مرحبا hello' }
    ] as never)

    let state = createStateWithDoc(editor._tiptapEditor.state.doc)
    const rand = createMulberry32(0x10_10_4309)
    const snippets = ['A', 'z', 'س', 'م', 'ש', '123 ', ' 🎉 ', 'Hello ', 'مرحبا ', 'سلام\nHello']
    const history: EditorState[] = [state]

    const assertExactMatch = (label: string, current: EditorState) => {
      const actual = BLOCK_DIRECTION_PLUGIN_KEY.getState(current)
      expect(actual, `${label}: plugin state missing`).toBeInstanceOf(DecorationSet)
      const expected = referenceBlockDirectionDecorations(current.doc)
      expect(snapshotDecorations(actual!), label).toEqual(snapshotDecorations(expected))
    }

    assertExactMatch('initial', state)

    for (let step = 0; step < 60; step++) {
      const ranges = collectTextBlockPositions(state.doc)
      const op = step % 7

      if (op === 0 && ranges.length > 0) {
        // Insert text at start/middle/end of a random text block (including RTL/LTR flips)
        const target = ranges[Math.floor(rand() * ranges.length)]
        const snippet = snippets[Math.floor(rand() * snippets.length)]
        const pos =
          step % 3 === 0
            ? target.from
            : step % 3 === 1
              ? Math.floor((target.from + target.to) / 2)
              : target.to
        state = state.apply(state.tr.insertText(snippet, pos))
      } else if (op === 1 && ranges.length > 0) {
        // Replace entire block text (tests LTR -> neutral -> RTL -> empty transitions)
        const target = ranges[Math.floor(rand() * ranges.length)]
        const choices = ['', '12345 !?', 'שלום', 'English again', 'مرحبا hello']
        const nextText = choices[Math.floor(rand() * choices.length)]
        state = state.apply(state.tr.insertText(nextText, target.from, target.to))
      } else if (op === 2 && ranges.length > 0) {
        // Split block (Enter)
        const target = ranges[Math.floor(rand() * ranges.length)]
        const splitPos = Math.floor((target.from + target.to) / 2)
        const tr = state.tr
        try {
          tr.split(splitPos, 2)
          state = state.apply(tr)
        } catch {
          // Some nested positions only allow depth-1 split
          state = state.apply(state.tr.insertText('س', target.from))
        }
      } else if (op === 3 && ranges.length > 1) {
        // Delete across part of a block or merge adjacent text blocks (Backspace)
        const idx = Math.floor(rand() * ranges.length)
        const target = ranges[idx]
        if (target.to > target.from) {
          const cutEnd = Math.min(target.to, target.from + 3)
          state = state.apply(state.tr.delete(target.from, cutEnd))
        } else if (idx > 0) {
          const prev = ranges[idx - 1]
          state = state.apply(state.tr.delete(prev.to, target.from))
        }
      } else if (op === 4 && ranges.length > 0) {
        // Multi-block paste via replaceWith
        const target = ranges[Math.floor(rand() * ranges.length)]
        const blockContainer = state.schema.nodes.blockContainer
        const paragraph = state.schema.nodes.paragraph
        const pasted = [
          blockContainer.create(null, [paragraph.create(null, [state.schema.text('پست فارسی')])]),
          blockContainer.create(null, [paragraph.create(null, [state.schema.text('Pasted LTR')])]),
          blockContainer.create(null, [paragraph.create(null, [state.schema.text('999')])])
        ]
        const $pos = state.doc.resolve(target.from)
        let containerDepth = $pos.depth
        while (containerDepth > 0 && $pos.node(containerDepth).type.name !== 'blockContainer') {
          containerDepth--
        }
        if (containerDepth > 0) {
          const insertAt = $pos.after(containerDepth)
          state = state.apply(state.tr.insert(insertAt, pasted))
        }
      } else if (op === 5) {
        // Mutate taskBlock title attribute in place (LTR <-> RTL <-> neutral)
        let taskPos: number | null = null
        let taskNode: ProseMirrorNode | null = null
        state.doc.descendants((node, pos) => {
          if (taskPos === null && node.type.name === 'taskBlock') {
            taskPos = pos
            taskNode = node
            return false
          }
          return true
        })
        if (taskPos !== null && taskNode !== null) {
          const titles = ['کار جدید', 'Updated English task', '42 !!', 'משימה']
          const nextTitle = titles[Math.floor(rand() * titles.length)]
          state = state.apply(
            state.tr.setNodeMarkup(taskPos, undefined, {
              ...(taskNode as ProseMirrorNode).attrs,
              title: nextTitle
            })
          )
        }
      } else if (op === 6 && history.length > 1) {
        // Undo via full-doc replacement (mirrors Y.UndoManager / remote sync)
        const earlier = history[Math.max(0, history.length - 3)]
        state = state.apply(state.tr.replaceWith(0, state.doc.content.size, earlier.doc.content))
      }

      history.push(state)
      assertExactMatch(`step ${step} (op ${op})`, state)
    }

    // Verify sub-range find(start, end) matches reference DecorationSet.find(start, end)
    const finalSet = BLOCK_DIRECTION_PLUGIN_KEY.getState(state)!
    const refSet = referenceBlockDirectionDecorations(state.doc)
    const mid = Math.floor(state.doc.content.size / 2)
    expect(snapshotDecorations(finalSet, 0, mid)).toEqual(snapshotDecorations(refSet, 0, mid))
    expect(snapshotDecorations(finalSet, mid, state.doc.content.size)).toEqual(
      snapshotDecorations(refSet, mid, state.doc.content.size)
    )
  })

  it('returns the exact same DecorationSet reference on selection-only transactions (0 rebuilds)', () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true })
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'Hello world' },
      { type: 'paragraph', content: 'سلام دنیا' },
      { type: 'paragraph', content: 'Third block' }
    ] as never)

    const plugin = createBlockDirectionPlugin()
    const state0 = EditorState.create({
      doc: editor._tiptapEditor.state.doc,
      plugins: [plugin]
    })
    const decos0 = pluginDecorations(plugin, state0)
    simulateViewDecorationPass(state0.doc, decos0)

    const textContentDesc = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(state0.doc),
      'textContent'
    )!
    const textContentSpy = vi.spyOn(Object.getPrototypeOf(state0.doc), 'textContent', 'get')
    try {
      const ranges = collectTextBlockPositions(state0.doc)
      const selTr = state0.tr.setSelection(TextSelection.create(state0.doc, ranges[1].from + 1))
      const state1 = state0.apply(selTr)
      const decos1 = pluginDecorations(plugin, state1)

      expect(decos1).toBe(decos0)
      expect(textContentSpy).not.toHaveBeenCalled()
    } finally {
      textContentSpy.mockRestore()
      expect(textContentDesc).toBeDefined()
    }
  })

  it('only inspects changed blocks and reuses unchanged child DecorationSets on a 1,000-block doc', () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true })
    const blocks = Array.from({ length: 1000 }, (_, i) => ({
      type: 'paragraph' as const,
      content: i % 5 === 0 ? `سلام بلوک شماره ${i}` : `Paragraph block number ${i}`
    }))
    editor.replaceBlocks(editor.document, blocks)

    const plugin = createBlockDirectionPlugin()
    const state0 = EditorState.create({
      doc: editor._tiptapEditor.state.doc,
      plugins: [plugin]
    })
    const decos0 = pluginDecorations(plugin, state0)
    const childSetsBefore = simulateViewDecorationPass(state0.doc, decos0)
    expect(childSetsBefore).toHaveLength(1000)

    const ranges = collectTextBlockPositions(state0.doc)
    const targetBlockIndex = 500
    const targetRange = ranges[targetBlockIndex]

    const textContentSpy = vi.spyOn(Object.getPrototypeOf(state0.doc), 'textContent', 'get')
    try {
      // Flip block #500 from RTL ("سلام ...") to LTR by inserting 'X' at its start
      const state1 = state0.apply(state0.tr.insertText('X', targetRange.from))
      const decos1 = pluginDecorations(plugin, state1)
      const childSetsAfter = simulateViewDecorationPass(state1.doc, decos1)

      // Only the 1 edited block's textContent is read (never all 1,000 blocks)
      expect(textContentSpy.mock.calls.length).toBeLessThanOrEqual(2)

      // All 999 unchanged blockContainers keep their exact child DecorationSet reference
      let reusedCount = 0
      for (let i = 0; i < 1000; i++) {
        if (i !== targetBlockIndex && childSetsAfter[i] === childSetsBefore[i]) {
          reusedCount++
        }
      }
      expect(reusedCount).toBe(999)

      // Direction of block #500 flipped from 'rtl' to 'ltr'
      expect(containerDirs(state1.doc)[targetBlockIndex]).toBe('ltr')

      // Enter split on block #500 also stays O(changed blocks)
      textContentSpy.mockClear()
      const state2 = state1.apply(state1.tr.split(targetRange.from + 3, 2))
      const decos2 = pluginDecorations(plugin, state2)
      simulateViewDecorationPass(state2.doc, decos2)
      expect(textContentSpy.mock.calls.length).toBeLessThanOrEqual(4)
    } finally {
      textContentSpy.mockRestore()
    }
  })

  it('maintains eq symmetry against DecorationSet.empty and stock DecorationSets', () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true })
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'سلام دنیا' },
      { type: 'paragraph', content: 'Hello world' }
    ])
    const doc = editor._tiptapEditor.state.doc
    const dirSet = buildBlockDirectionDecorations(doc)
    const stockSet = referenceBlockDirectionDecorations(doc)

    expect(hasEq(DecorationSet.empty)).toBe(true)
    expect(hasEq(dirSet)).toBe(true)
    expect(hasEq(stockSet)).toBe(true)
    if (!hasEq(DecorationSet.empty) || !hasEq(dirSet) || !hasEq(stockSet)) return

    expect(dirSet.eq(dirSet)).toBe(true)
    expect(DecorationSet.empty.eq(dirSet)).toBe(false)
    expect(dirSet.eq(DecorationSet.empty)).toBe(false)
    expect(stockSet.eq(dirSet)).toBe(false)
    expect(dirSet.eq(stockSet)).toBe(false)
  })

  it('updates DOM dir attributes across RTL/LTR/neutral edits and strips them when unregistered', () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema, _headless: true })
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'سلام دنیا' },
      { type: 'paragraph', content: 'Hello world' }
    ])

    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const extraPlugin = new Plugin({
      props: {
        decorations: (state) => {
          const ranges = collectTextBlockPositions(state.doc)
          const target = ranges[1]
          return target && target.to > target.from
            ? DecorationSet.create(state.doc, [
                Decoration.inline(target.from, target.from + 1, { class: 'test-co-deco' })
              ])
            : DecorationSet.empty
        }
      }
    })
    const view = new EditorView(mount, {
      state: EditorState.create({
        doc: editor._tiptapEditor.state.doc,
        plugins: [createBlockDirectionPlugin(), extraPlugin]
      })
    })

    const domBlockDirs = (): Array<string | null> =>
      Array.from(mount.querySelectorAll('.bn-block-outer')).map((el) => el.getAttribute('dir'))

    try {
      expect(domBlockDirs()).toEqual(['rtl', 'ltr'])

      // Flip block 0 from RTL -> LTR -> neutral -> RTL
      const range0 = collectTextBlockPositions(view.state.doc)[0]
      view.dispatch(view.state.tr.insertText('English ', range0.from))
      expect(domBlockDirs()).toEqual(['ltr', 'ltr'])

      const range0After = collectTextBlockPositions(view.state.doc)[0]
      view.dispatch(view.state.tr.insertText('123 !?', range0After.from, range0After.to))
      expect(domBlockDirs()).toEqual([null, 'ltr'])

      const range0Neutral = collectTextBlockPositions(view.state.doc)[0]
      view.dispatch(view.state.tr.insertText('مرحبا ', range0Neutral.from))
      expect(domBlockDirs()).toEqual(['rtl', 'ltr'])

      // Unregistering the plugin transitions viewDecorations to DecorationSet.empty;
      // ProseMirror must detect the change and strip every `dir` attribute from the DOM.
      view.updateState(view.state.reconfigure({ plugins: [] }))
      expect(mount.querySelectorAll('[dir]')).toHaveLength(0)
    } finally {
      view.destroy()
      mount.remove()
    }
  })
})
