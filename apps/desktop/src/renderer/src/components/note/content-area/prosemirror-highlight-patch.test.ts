import { describe, expect, it, vi } from 'vitest'
import { Schema, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { history, redo, undo } from '@tiptap/pm/history'
import { createHighlightPlugin, withLineNumbers } from 'prosemirror-highlight'
import type { Parser } from 'prosemirror-highlight'

/**
 * Tests the pnpm patch on `prosemirror-highlight@0.15.3` that replaces full-doc
 * `DecorationSet.create` rebuilds on every transaction with incremental
 * `DecorationSet.map` + dirty-range re-highlighting.
 */

const schema = new Schema({
  nodes: {
    doc: { content: 'blockGroup' },
    blockGroup: { content: 'blockContainer+' },
    blockContainer: {
      attrs: { id: { default: '' } },
      content: 'blockContent'
    },
    paragraph: {
      group: 'blockContent',
      content: 'text*',
      toDOM: () => ['p', 0]
    },
    codeBlock: {
      group: 'blockContent',
      content: 'text*',
      code: true,
      attrs: { language: { default: 'typescript' } },
      toDOM: () => ['pre', ['code', 0]]
    },
    divider: {
      group: 'blockContent',
      atom: true,
      toDOM: () => ['hr']
    },
    text: { group: 'inline' }
  }
})

interface NormalizedDeco {
  from: number
  to: number
  kind: 'node' | 'inline' | 'widget'
  attrs: Record<string, unknown> | null
}

/** Deterministic token parser mirroring Shiki's node + inline decoration output. */
function makeTokenParser(): Parser {
  return ({ content, language, pos, size }) => {
    if (!language || language === 'text') return []
    const decos: Decoration[] = [
      Decoration.node(pos, pos + size, {
        style: `--lang:${language}`
      })
    ]
    const regex = /[A-Za-z_]\w*|\d+|[^\sA-Za-z0-9_]+/g
    let match: RegExpExecArray | null
    while ((match = regex.exec(content)) !== null) {
      const from = pos + 1 + match.index
      const to = from + match[0].length
      decos.push(
        Decoration.inline(from, to, {
          class: 'shiki',
          'data-tok': `${language}:${match[0].length}`
        })
      )
    }
    return decos
  }
}

/** Full-doc reference oracle: rebuilds every code block from scratch. */
function oracleDecorations(doc: ProseMirrorNode, parser: Parser): NormalizedDeco[] {
  const all: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') {
      const res = parser({
        content: node.textContent,
        language: (node.attrs.language as string) || undefined,
        pos,
        size: node.nodeSize
      })
      if (Array.isArray(res)) all.push(...res)
      return false
    }
    return true
  })
  const set = all.length > 0 ? DecorationSet.create(doc, all) : DecorationSet.empty
  return normalizeDecorations(set)
}

function normalizeDecorations(set: DecorationSet | undefined): NormalizedDeco[] {
  if (!set) return []
  return set
    .find()
    .map((d) => {
      const type = (d as unknown as { type: { attrs?: Record<string, unknown>; toDOM?: unknown } })
        .type
      const isWidget = typeof type.toDOM === 'function'
      const kind: NormalizedDeco['kind'] = isWidget
        ? 'widget'
        : type.attrs && 'style' in type.attrs && Object.keys(type.attrs).length === 1
          ? 'node'
          : 'inline'
      return {
        from: d.from,
        to: d.to,
        kind,
        attrs: isWidget ? null : (type.attrs ?? null)
      }
    })
    .toSorted((a, b) => a.from - b.from || a.to - b.to || a.kind.localeCompare(b.kind))
}

function makeContainer(id: string, child: ProseMirrorNode): ProseMirrorNode {
  return schema.nodes.blockContainer.create({ id }, child)
}

function makePara(id: string, text: string): ProseMirrorNode {
  return makeContainer(id, schema.nodes.paragraph.create(null, text ? schema.text(text) : null))
}

function makeCode(id: string, code: string, language = 'typescript'): ProseMirrorNode {
  return makeContainer(
    id,
    schema.nodes.codeBlock.create({ language }, code ? schema.text(code) : null)
  )
}

function makeDoc(blocks: ProseMirrorNode[]): ProseMirrorNode {
  return schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))
}

function findBlockPos(doc: ProseMirrorNode, typeName: string, index: number): number {
  let seen = 0
  let found = -1
  doc.descendants((node, pos) => {
    if (found >= 0) return false
    if (node.type.name === typeName) {
      if (seen === index) {
        found = pos
        return false
      }
      seen++
    }
    return true
  })
  return found
}

function getDecos(
  state: EditorState,
  plugin: ReturnType<typeof createHighlightPlugin>
): DecorationSet | undefined {
  return plugin.getState(state)?.decorations
}

describe('prosemirror-highlight incremental patch', () => {
  it('rebuilds zero code blocks and skips DecorationSet.create when typing in a paragraph alongside 200 code blocks', () => {
    const blocks: ProseMirrorNode[] = [makePara('p0', 'Typing starts here')]
    for (let i = 0; i < 200; i++) {
      blocks.push(
        makeCode(
          `c${i}`,
          `export function f${i}(a: number): number {\n  return a + ${i}\n}`,
          'typescript'
        )
      )
    }

    const baseParser = makeTokenParser()
    const parserSpy = vi.fn(baseParser)
    const plugin = createHighlightPlugin({ parser: parserSpy })
    let state = EditorState.create({ doc: makeDoc(blocks), plugins: [plugin] })

    expect(parserSpy).toHaveBeenCalledTimes(200)
    expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
      oracleDecorations(state.doc, baseParser)
    )

    parserSpy.mockClear()
    const createSpy = vi.spyOn(DecorationSet, 'create')
    try {
      const p0 = findBlockPos(state.doc, 'paragraph', 0)
      for (let k = 0; k < 10; k++) {
        state = state.apply(state.tr.insertText('x', p0 + 1 + k))
      }

      expect(parserSpy).toHaveBeenCalledTimes(0)
      expect(createSpy).toHaveBeenCalledTimes(0)
      expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
        oracleDecorations(state.doc, baseParser)
      )
    } finally {
      createSpy.mockRestore()
    }
  })

  it('re-parses only the edited code block and skips DecorationSet.create when typing inside 1 of 200 code blocks', () => {
    const blocks: ProseMirrorNode[] = [makePara('p0', 'Intro paragraph')]
    for (let i = 0; i < 200; i++) {
      blocks.push(makeCode(`c${i}`, `const v${i} = ${i} * 2`, 'typescript'))
    }

    const baseParser = makeTokenParser()
    const parserSpy = vi.fn(baseParser)
    const plugin = createHighlightPlugin({ parser: parserSpy })
    let state = EditorState.create({ doc: makeDoc(blocks), plugins: [plugin] })

    parserSpy.mockClear()
    const createSpy = vi.spyOn(DecorationSet, 'create')
    try {
      const c50 = findBlockPos(state.doc, 'codeBlock', 50)
      state = state.apply(state.tr.insertText(' + 1', c50 + 1 + 'const v50 = 50 * 2'.length))

      expect(parserSpy).toHaveBeenCalledTimes(1)
      expect(createSpy).toHaveBeenCalledTimes(0)
      expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
        oracleDecorations(state.doc, baseParser)
      )
    } finally {
      createSpy.mockRestore()
    }
  })

  it('keeps the exact same state and DecorationSet on selection-only transactions and on docs with 0 code blocks', () => {
    const blocks: ProseMirrorNode[] = Array.from({ length: 500 }, (_, i) =>
      makePara(`p${i}`, `Paragraph ${i} with ordinary text`)
    )
    const baseParser = makeTokenParser()
    const parserSpy = vi.fn(baseParser)
    const plugin = createHighlightPlugin({ parser: parserSpy })
    let state = EditorState.create({ doc: makeDoc(blocks), plugins: [plugin] })
    const initialPluginState = plugin.getState(state)

    const createSpy = vi.spyOn(DecorationSet, 'create')
    try {
      const p0 = findBlockPos(state.doc, 'paragraph', 0)
      state = state.apply(state.tr.insertText('a', p0 + 1))
      expect(plugin.getState(state)).toBe(initialPluginState)
      expect(parserSpy).toHaveBeenCalledTimes(0)
      expect(createSpy).toHaveBeenCalledTimes(0)

      // Selection-only transaction on a doc WITH code blocks keeps exact DecorationSet reference
      const codeDoc = makeDoc([makePara('p0', 'hello'), makeCode('c0', 'const x = 1')])
      let codeState = EditorState.create({ doc: codeDoc, plugins: [plugin] })
      const decosBefore = getDecos(codeState, plugin)
      const selTr = codeState.tr.setSelection(TextSelection.create(codeState.doc, 4))
      codeState = codeState.apply(selTr)
      expect(getDecos(codeState, plugin)).toBe(decosBefore)
    } finally {
      createSpy.mockRestore()
    }
  })

  it('handles language AttrStep changes, codeBlock<->paragraph conversions, splits, joins, deletions, and undo/redo', () => {
    const baseParser = makeTokenParser()
    const parserSpy = vi.fn(baseParser)
    const plugin = createHighlightPlugin({ parser: parserSpy })
    let state = EditorState.create({
      doc: makeDoc([
        makePara('p0', 'before'),
        makeCode('c0', 'const a = 1\nconst b = 2', 'typescript'),
        makeCode('c1', 'let y = 9', 'typescript'),
        makePara('p1', 'after')
      ]),
      plugins: [history(), plugin]
    })

    const assertOracle = () => {
      expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
        oracleDecorations(state.doc, baseParser)
      )
    }
    assertOracle()

    // 1. Language AttrStep via tr.setNodeAttribute (emits real AttrStep with empty StepMap)
    parserSpy.mockClear()
    const c0Pos = findBlockPos(state.doc, 'codeBlock', 0)
    const attrTr = state.tr.setNodeAttribute(c0Pos, 'language', 'python')
    const mapRanges: number[] = []
    attrTr.mapping.maps[0].forEach((oldStart) => mapRanges.push(oldStart))
    expect(mapRanges).toEqual([])
    state = state.apply(attrTr)
    expect(parserSpy).toHaveBeenCalledTimes(1)
    assertOracle()

    // 2. Language AttrStep: python -> text (clears decorations for c0, keeps c1)
    parserSpy.mockClear()
    state = state.apply(state.tr.setNodeAttribute(c0Pos, 'language', 'text'))
    expect(parserSpy).toHaveBeenCalledTimes(1)
    assertOracle()

    // 3. Language AttrStep: text -> rust (restores decorations for c0)
    state = state.apply(state.tr.setNodeAttribute(c0Pos, 'language', 'rust'))
    assertOracle()

    // 4. Convert codeBlock c0 -> paragraph (ReplaceAroundStep / setBlockType): must strip all leaked tokens
    state = state.apply(state.tr.setBlockType(c0Pos + 1, c0Pos + 1, schema.nodes.paragraph))
    assertOracle()

    // 5. Convert paragraph back to codeBlock
    const p1Pos = findBlockPos(state.doc, 'paragraph', 1)
    state = state.apply(
      state.tr.setBlockType(p1Pos + 1, p1Pos + 1, schema.nodes.codeBlock, {
        language: 'typescript'
      })
    )
    assertOracle()

    // 6. Clear all text inside c0 (empty code block)
    const c0Again = findBlockPos(state.doc, 'codeBlock', 0)
    const c0Node = state.doc.nodeAt(c0Again)!
    state = state.apply(state.tr.delete(c0Again + 1, c0Again + c0Node.nodeSize - 1))
    assertOracle()

    // 7. Replace codeBlock c1 with leaf divider node
    const c1Pos = findBlockPos(state.doc, 'codeBlock', 1)
    const c1Node = state.doc.nodeAt(c1Pos)!
    state = state.apply(
      state.tr.replaceWith(c1Pos, c1Pos + c1Node.nodeSize, schema.nodes.divider.create())
    )
    assertOracle()

    // 8. Undo every single step back to the beginning, then Redo all the way forward
    const dispatch = (tr: typeof state.tr) => {
      state = state.apply(tr)
      assertOracle()
    }
    while (undo(state, dispatch)) {
      // verified on every step
    }
    while (redo(state, dispatch)) {
      // verified on every step
    }
  })

  it('tracks async parser promises across concurrent edits and resolves pending blocks on refresh', () => {
    const loaded = new Set<string>()
    const baseParser = makeTokenParser()
    const pendingPromises = new Map<string, Promise<void>>()
    let resolveTs!: () => void

    const asyncParser: Parser = (opts) => {
      if (opts.language && !loaded.has(opts.language)) {
        let p = pendingPromises.get(opts.language)
        if (!p) {
          p = new Promise<void>((res) => {
            resolveTs = () => {
              loaded.add(opts.language!)
              res()
            }
          })
          pendingPromises.set(opts.language, p)
        }
        return p
      }
      return baseParser(opts)
    }

    const plugin = createHighlightPlugin({ parser: asyncParser })
    let state = EditorState.create({
      doc: makeDoc([makePara('p0', 'Hello'), makeCode('c0', 'const x = 42', 'typescript')]),
      plugins: [plugin]
    })

    // Initially pending, no decorations yet
    expect(getDecos(state, plugin)).toBeUndefined()
    expect(plugin.getState(state)?.promises.length).toBe(1)

    // Edit the paragraph BEFORE the language grammar resolves — shifts c0's position!
    const p0 = findBlockPos(state.doc, 'paragraph', 0)
    state = state.apply(state.tr.insertText(' world', p0 + 1 + 'Hello'.length))
    expect(getDecos(state, plugin)).toBeUndefined()

    // Resolve grammar and dispatch internal pending refresh
    resolveTs()
    state = state.apply(state.tr.setMeta('prosemirror-highlight-refresh', 'pending'))
    expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
      oracleDecorations(state.doc, baseParser)
    )

    // External full refresh (boolean true) still rebuilds cleanly
    const externalSpy = vi.fn(baseParser)
    const plugin2 = createHighlightPlugin({ parser: externalSpy })
    let state2 = EditorState.create({
      doc: makeDoc([makeCode('c0', 'const a = 1', 'typescript')]),
      plugins: [plugin2]
    })
    externalSpy.mockClear()
    state2 = state2.apply(state2.tr.setMeta('prosemirror-highlight-refresh', true))
    expect(externalSpy).toHaveBeenCalledTimes(1)
    expect(normalizeDecorations(getDecos(state2, plugin2))).toEqual(
      oracleDecorations(state2.doc, baseParser)
    )
  })

  it('deduplicates shared async parser promises in plugin view so refresh dispatches once', async () => {
    let loaded = false
    let resolveShared!: () => void
    const sharedPromise = new Promise<void>((res) => {
      resolveShared = () => {
        loaded = true
        res()
      }
    })
    const baseParser = makeTokenParser()
    const parser: Parser = (opts) => (loaded ? baseParser(opts) : sharedPromise)
    const plugin = createHighlightPlugin({ parser })

    const blocks = Array.from({ length: 50 }, (_, i) =>
      makeCode(`c${i}`, `const n${i} = ${i}`, 'typescript')
    )
    let state = EditorState.create({ doc: makeDoc(blocks), plugins: [plugin] })
    const dispatches: unknown[] = []
    const fakeView = {
      get state() {
        return state
      },
      isDestroyed: false,
      dispatch(tr: typeof state.tr) {
        dispatches.push(tr.getMeta('prosemirror-highlight-refresh'))
        state = state.apply(tr)
      }
    }
    const pluginView = plugin.spec.view!(fakeView as never)
    resolveShared()
    await Promise.resolve()
    await Promise.resolve()
    pluginView.update?.(fakeView as never, state)

    expect(dispatches).toEqual(['pending'])
    expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
      oracleDecorations(state.doc, baseParser)
    )
  })

  it.each(['selection-only', 'doc-editing'] as const)(
    'retains async parser promises across %s appendTransaction before view.update runs',
    async (appendKind) => {
      const loaded = new Set<string>(['typescript'])
      let resolveRust!: () => void
      const rustPromise = new Promise<void>((res) => {
        resolveRust = () => {
          loaded.add('rust')
          res()
        }
      })
      const baseParser = makeTokenParser()
      const parser: Parser = (opts) => {
        if (opts.language && !loaded.has(opts.language)) return rustPromise
        return baseParser(opts)
      }

      const triggerAppend = new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((t) => t.getMeta('trigger-append'))) return null
          if (appendKind === 'selection-only') {
            return newState.tr.setSelection(TextSelection.create(newState.doc, 3))
          }
          const p0 = findBlockPos(newState.doc, 'paragraph', 0)
          return newState.tr.insertText('!', p0 + 1)
        }
      })

      const plugin = createHighlightPlugin({ parser })
      let state = EditorState.create({
        doc: makeDoc([makePara('p0', 'intro'), makeCode('c0', 'const x = 1', 'typescript')]),
        plugins: [plugin, triggerAppend]
      })

      const dispatches: unknown[] = []
      const fakeView = {
        get state() {
          return state
        },
        isDestroyed: false,
        dispatch(tr: typeof state.tr) {
          dispatches.push(tr.getMeta('prosemirror-highlight-refresh'))
          state = state.apply(tr)
          pluginView.update?.(fakeView as never, state)
        }
      }
      const pluginView = plugin.spec.view!(fakeView as never)

      // Insert a rust code block in a tx followed immediately by appendTransaction
      const insertPos = state.doc.content.size - 1
      const tr = state.tr
        .insert(insertPos, makeCode('c1', 'fn main() {}', 'rust'))
        .setMeta('trigger-append', true)
      state = state.apply(tr)
      pluginView.update?.(fakeView as never, state)

      expect(plugin.getState(state)?.promises).toContain(rustPromise)

      // An unrelated edit while the promise is still in flight must not attach a second .then()
      const p0 = findBlockPos(state.doc, 'paragraph', 0)
      state = state.apply(state.tr.insertText('?', p0 + 1))
      pluginView.update?.(fakeView as never, state)

      resolveRust()
      await Promise.resolve()
      await Promise.resolve()

      expect(dispatches).toEqual(['pending'])
      expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
        oracleDecorations(state.doc, baseParser)
      )
    }
  )

  it('does not leak cross-block inline tokens when splitting a codeBlock mid-token', () => {
    const baseParser = makeTokenParser()
    const plugin = createHighlightPlugin({ parser: baseParser })

    // 1. Split mid-token into two codeBlocks
    let state = EditorState.create({
      doc: makeDoc([makeCode('c0', 'const alphaBeta = 1', 'typescript')]),
      plugins: [plugin]
    })
    const c0Pos = findBlockPos(state.doc, 'codeBlock', 0)
    const splitPos = c0Pos + 1 + 'const alpha'.length
    state = state.apply(state.tr.split(splitPos, 2))
    expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
      oracleDecorations(state.doc, baseParser)
    )

    // 2. Split mid-token into codeBlock + plain paragraph
    let state2 = EditorState.create({
      doc: makeDoc([makeCode('c0', 'const alphaBeta = 1', 'typescript')]),
      plugins: [plugin]
    })
    const c0Pos2 = findBlockPos(state2.doc, 'codeBlock', 0)
    const splitPos2 = c0Pos2 + 1 + 'const alpha'.length
    state2 = state2.apply(
      state2.tr.split(splitPos2, 2, [
        { type: schema.nodes.blockContainer },
        { type: schema.nodes.paragraph }
      ])
    )
    expect(normalizeDecorations(getDecos(state2, plugin))).toEqual(
      oracleDecorations(state2.doc, baseParser)
    )
  })

  it('preserves codeBlock Decoration.node across tr.wrap and tr.lift ReplaceAroundSteps', () => {
    const wrapSchema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        blockquote: { group: 'block', content: 'block+', toDOM: () => ['blockquote', 0] },
        paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
        codeBlock: {
          group: 'block',
          content: 'text*',
          code: true,
          attrs: { language: { default: 'typescript' } },
          toDOM: () => ['pre', ['code', 0]]
        },
        text: { group: 'inline' }
      }
    })

    const baseParser = makeTokenParser()
    const plugin = createHighlightPlugin({ parser: baseParser })
    let state = EditorState.create({
      doc: wrapSchema.nodes.doc.create(null, [
        wrapSchema.nodes.paragraph.create(null, wrapSchema.text('lead')),
        wrapSchema.nodes.codeBlock.create(
          { language: 'typescript' },
          wrapSchema.text('const x = 1')
        ),
        wrapSchema.nodes.paragraph.create(null, wrapSchema.text('tail'))
      ]),
      plugins: [plugin]
    })

    const assertOracle = () => {
      expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
        oracleDecorations(state.doc, baseParser)
      )
    }
    assertOracle()

    // 1. Wrap codeBlock directly in blockquote (ReplaceAroundStep)
    const cbPos = findBlockPos(state.doc, 'codeBlock', 0)
    const cbNode = state.doc.nodeAt(cbPos)!
    const wrapRange = state.doc
      .resolve(cbPos + 1)
      .blockRange(state.doc.resolve(cbPos + cbNode.nodeSize - 1))!
    state = state.apply(state.tr.wrap(wrapRange, [{ type: wrapSchema.nodes.blockquote }]))
    assertOracle()

    // 2. Lift codeBlock back out of blockquote (ReplaceAroundStep)
    const wrappedCbPos = findBlockPos(state.doc, 'codeBlock', 0)
    const wrappedCbNode = state.doc.nodeAt(wrappedCbPos)!
    const liftRange = state.doc
      .resolve(wrappedCbPos + 1)
      .blockRange(state.doc.resolve(wrappedCbPos + wrappedCbNode.nodeSize - 1))!
    state = state.apply(state.tr.lift(liftRange, 0))
    assertOracle()

    // 3. Wrap [paragraph, codeBlock] together so codeBlock is the 2nd wrapped child
    const p0Pos = findBlockPos(state.doc, 'paragraph', 0)
    const cbPos2 = findBlockPos(state.doc, 'codeBlock', 0)
    const cbNode2 = state.doc.nodeAt(cbPos2)!
    const multiRange = state.doc
      .resolve(p0Pos + 1)
      .blockRange(state.doc.resolve(cbPos2 + cbNode2.nodeSize - 1))!
    state = state.apply(state.tr.wrap(multiRange, [{ type: wrapSchema.nodes.blockquote }]))
    assertOracle()
  })

  it('strips line-number widget decorations when a codeBlock is converted or deleted', () => {
    const parser = withLineNumbers(makeTokenParser())
    const plugin = createHighlightPlugin({ parser })
    let state = EditorState.create({
      doc: makeDoc([
        makePara('p0', 'top'),
        makeCode('c0', 'const a = 1\nconst b = 2', 'typescript'),
        makePara('p1', 'bottom')
      ]),
      plugins: [plugin]
    })
    expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
      oracleDecorations(state.doc, parser)
    )

    const c0Pos = findBlockPos(state.doc, 'codeBlock', 0)
    state = state.apply(state.tr.setBlockType(c0Pos + 1, c0Pos + 1, schema.nodes.paragraph))
    expect(normalizeDecorations(getDecos(state, plugin))).toEqual([])
  })

  it('matches the full-doc oracle across 150 randomized mixed edits', () => {
    let seed = 0x5eed1001
    const nextInt = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % max
    }

    const baseParser = makeTokenParser()
    const plugin = createHighlightPlugin({ parser: baseParser })
    const langs = ['typescript', 'python', 'rust', 'text']
    let nextId = 100

    let state = EditorState.create({
      doc: makeDoc([
        makePara('p0', 'alpha beta gamma'),
        makeCode('c0', 'const x = 1\nlet y = 2', 'typescript'),
        makePara('p1', 'middle line'),
        makeCode('c1', 'def f(n): return n + 1', 'python'),
        makeCode('c2', 'plain text block', 'text'),
        makePara('p2', 'tail line')
      ]),
      plugins: [plugin]
    })

    for (let step = 0; step < 150; step++) {
      const blocks: Array<{ pos: number; node: ProseMirrorNode }> = []
      state.doc.descendants((node, pos) => {
        if (node.type.name === 'paragraph' || node.type.name === 'codeBlock') {
          blocks.push({ pos, node })
          return false
        }
        return true
      })
      if (blocks.length === 0) break

      const pick = blocks[nextInt(blocks.length)]
      const op = nextInt(7)
      let tr = state.tr

      if (op === 0) {
        // Insert text inside chosen block
        const offset = nextInt(pick.node.textContent.length + 1)
        const snippet = ['foo ', 'bar', '\nlet z = 3', ' 42', '()'][nextInt(5)]
        tr = tr.insertText(snippet, pick.pos + 1 + offset)
      } else if (op === 1 && pick.node.textContent.length > 0) {
        // Delete a slice inside chosen block
        const len = pick.node.textContent.length
        const a = nextInt(len)
        const b = Math.min(len, a + 1 + nextInt(Math.max(1, len - a)))
        tr = tr.delete(pick.pos + 1 + a, pick.pos + 1 + b)
      } else if (op === 2 && pick.node.type.name === 'codeBlock') {
        // Change language attr via AttrStep
        const lang = langs[nextInt(langs.length)]
        tr = tr.setNodeMarkup(pick.pos, undefined, { language: lang })
      } else if (op === 3) {
        // Toggle codeBlock <-> paragraph
        if (pick.node.type.name === 'codeBlock') {
          tr = tr.setBlockType(pick.pos + 1, pick.pos + 1, schema.nodes.paragraph)
        } else {
          tr = tr.setBlockType(pick.pos + 1, pick.pos + 1, schema.nodes.codeBlock, {
            language: langs[nextInt(langs.length)]
          })
        }
      } else if (op === 4 && blocks.length < 18) {
        // Insert a new blockContainer after the picked block's container
        const containerPos = pick.pos - 1
        const containerNode = state.doc.nodeAt(containerPos)
        if (containerNode?.type.name === 'blockContainer') {
          const insertPos = containerPos + containerNode.nodeSize
          const newBlock =
            nextInt(2) === 0
              ? makeCode(`c${nextId++}`, `const k = ${step}`, langs[nextInt(langs.length)])
              : makePara(`p${nextId++}`, `para ${step}`)
          tr = tr.insert(insertPos, newBlock)
        }
      } else if (op === 5 && blocks.length > 2) {
        // Delete the picked blockContainer
        const containerPos = pick.pos - 1
        const containerNode = state.doc.nodeAt(containerPos)
        if (containerNode?.type.name === 'blockContainer') {
          tr = tr.delete(containerPos, containerPos + containerNode.nodeSize)
        }
      } else {
        // Multi-step transaction: edit two blocks at once
        const second = blocks[nextInt(blocks.length)]
        const firstPos = pick.pos + 1
        tr = tr.insertText('a', firstPos)
        const mappedSecond = tr.mapping.map(second.pos + 1)
        tr = tr.insertText('b', mappedSecond)
      }

      state = state.apply(tr)
      expect(normalizeDecorations(getDecos(state, plugin))).toEqual(
        oracleDecorations(state.doc, baseParser)
      )
    }
  })
})
