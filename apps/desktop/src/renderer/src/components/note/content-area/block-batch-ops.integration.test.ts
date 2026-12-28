import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BlockNoteEditor,
  BlockNoteSchema,
  defaultBlockSpecs,
  getNodeById,
  type PartialBlock
} from '@blocknote/core'
import { createColumnBlockSpec, createColumnListBlockSpec } from '@memry/editor-schema/blocks'
import { collectBlockNodesById, updateBlocksBatch } from './block-batch-ops'
import { buildBlockClipboard } from './block-clipboard'
import { getMarqueeSelectedBlocks, registerBlockSelection } from './marquee-block-registry'

/* oxlint-disable typescript/no-explicit-any */

const schemaWithColumns = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    column: createColumnBlockSpec(),
    columnList: createColumnListBlockSpec()
  }
})

const mounted: Array<{ editor: BlockNoteEditor<any, any, any>; el: HTMLElement }> = []
const unregisters: Array<() => void> = []

afterEach(() => {
  for (const unregister of unregisters.splice(0)) unregister()
  for (const { editor, el } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
  }
})

function mountEditor(initialContent: any[]): BlockNoteEditor<any, any, any> {
  const editor = BlockNoteEditor.create({
    schema: schemaWithColumns,
    initialContent
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  mounted.push({ editor, el })
  return editor
}

describe('collectBlockNodesById & getMarqueeSelectedBlocks', () => {
  it('resolves flat, deeply nested, table, codeBlock, and columnList/column blocks identically to getNodeById and getBlock', () => {
    const editor = mountEditor([
      { id: 'p1', type: 'paragraph', content: 'Top paragraph' },
      { id: 'h1', type: 'heading', props: { level: 2 }, content: 'Heading' },
      {
        id: 'list-parent',
        type: 'bulletListItem',
        content: 'Parent item',
        children: [
          {
            id: 'list-child',
            type: 'bulletListItem',
            content: 'Child item',
            children: [{ id: 'list-grandchild', type: 'paragraph', content: 'Grandchild' }]
          }
        ]
      },
      {
        id: 'tbl',
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [{ cells: ['A', 'B'] }, { cells: ['C', 'D'] }]
        }
      },
      { id: 'code', type: 'codeBlock', props: { language: 'ts' }, content: 'const n = 1' },
      {
        id: 'cols',
        type: 'columnList',
        children: [
          {
            id: 'col-left',
            type: 'column',
            children: [{ id: 'col-left-p', type: 'paragraph', content: 'Left col' }]
          },
          {
            id: 'col-right',
            type: 'column',
            children: [{ id: 'col-right-p', type: 'paragraph', content: 'Right col' }]
          }
        ]
      }
    ])

    const requested = [
      'col-right-p',
      'missing-id',
      'list-grandchild',
      'p1',
      'tbl',
      'list-parent',
      'code',
      'cols',
      'col-left',
      'col-left-p',
      'h1',
      'list-child',
      'p1'
    ]
    const doc = editor.prosemirrorView.state.doc
    const matches = collectBlockNodesById(doc, requested)

    for (const id of requested) {
      const expected = getNodeById(id, doc)
      const actual = matches.get(id)
      expect(actual?.posBeforeNode).toBe(expected?.posBeforeNode)
      expect(actual?.node).toBe(expected?.node)
    }

    unregisters.push(registerBlockSelection(editor, { getIds: () => requested, clear: vi.fn() }))
    const selected = getMarqueeSelectedBlocks(editor)
    const expectedBlocks = requested
      .map((id) => editor.getBlock(id))
      .filter((b): b is NonNullable<typeof b> => b !== undefined)
    expect(selected).toEqual(expectedBlocks)
  })

  it('returns null for empty or all-missing marquee selections', () => {
    const editor = mountEditor([{ id: 'only', type: 'paragraph', content: 'Only' }])

    expect(getMarqueeSelectedBlocks(editor)).toBeNull()

    unregisters.push(registerBlockSelection(editor, { getIds: () => [], clear: vi.fn() }))
    expect(getMarqueeSelectedBlocks(editor)).toBeNull()

    unregisters.push(
      registerBlockSelection(editor, { getIds: () => ['deleted-1', 'deleted-2'], clear: vi.fn() })
    )
    expect(getMarqueeSelectedBlocks(editor)).toBeNull()
  })

  it('resolves large marquee clipboard and selection lookups in one root.descendants pass', async () => {
    const count = 400
    const initial: PartialBlock[] = Array.from({ length: count }, (_, i) => ({
      id: `b-${i}`,
      type: 'paragraph',
      content: `Line ${i}`
    }))
    const editor = mountEditor(initial)
    const ids = Array.from({ length: 200 }, (_, i) => `b-${i * 2}`)
    const root = editor.prosemirrorView.state.doc.firstChild!
    const descendantsSpy = vi.spyOn(root, 'descendants')

    try {
      unregisters.push(registerBlockSelection(editor, { getIds: () => ids, clear: vi.fn() }))
      const selected = getMarqueeSelectedBlocks(editor)
      expect(selected).toHaveLength(200)
      expect(descendantsSpy).toHaveBeenCalledTimes(1)

      descendantsSpy.mockClear()
      const clipboard = await buildBlockClipboard(editor, ids)
      expect(clipboard).not.toBeNull()
      expect(descendantsSpy).toHaveBeenCalledTimes(1)
    } finally {
      descendantsSpy.mockRestore()
    }
  })
})

describe('updateBlocksBatch', () => {
  it('applies colors across flat and nested parent+child blocks in one atomic undo/redo step', () => {
    const editor = mountEditor([
      { id: 'p1', type: 'paragraph', content: 'First' },
      {
        id: 'parent',
        type: 'bulletListItem',
        content: 'Parent',
        children: [
          {
            id: 'child',
            type: 'bulletListItem',
            content: 'Child',
            children: [{ id: 'grandchild', type: 'paragraph', content: 'Grandchild' }]
          }
        ]
      },
      { id: 'p2', type: 'paragraph', content: 'Last' }
    ])

    const ids = ['p1', 'parent', 'child', 'grandchild', 'missing', 'parent', 'p2']
    updateBlocksBatch(editor, ids, { props: { textColor: 'red', backgroundColor: 'yellow' } })

    for (const id of ['p1', 'parent', 'child', 'grandchild', 'p2']) {
      const block = editor.getBlock(id) as any
      expect(block?.props?.textColor).toBe('red')
      expect(block?.props?.backgroundColor).toBe('yellow')
    }
    expect((editor.getBlock('parent') as any)?.children.map((c: any) => c.id)).toEqual(['child'])
    expect((editor.getBlock('child') as any)?.children.map((c: any) => c.id)).toEqual([
      'grandchild'
    ])

    // One undo reverts every block in the batch.
    editor.undo()
    for (const id of ['p1', 'parent', 'child', 'grandchild', 'p2']) {
      const block = editor.getBlock(id) as any
      expect(block?.props?.textColor).toBe('default')
      expect(block?.props?.backgroundColor).toBe('default')
    }

    // One redo restores every block in the batch.
    editor.redo()
    for (const id of ['p1', 'parent', 'child', 'grandchild', 'p2']) {
      const block = editor.getBlock(id) as any
      expect(block?.props?.textColor).toBe('red')
      expect(block?.props?.backgroundColor).toBe('yellow')
    }
  })

  it('turns flat and nested blocks into headings and codeBlocks (nodeSize change) without corrupting positions or children', () => {
    const editor = mountEditor([
      {
        id: 'parent',
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Bold ', styles: { bold: true } },
          { type: 'text', text: 'parent', styles: { italic: true } }
        ],
        children: [
          {
            id: 'child',
            type: 'paragraph',
            content: [{ type: 'text', text: 'Styled child', styles: { bold: true } }]
          }
        ]
      },
      { id: 'sibling', type: 'paragraph', content: 'Sibling' }
    ])

    // Turn into heading level 2: preserves children and inline text.
    updateBlocksBatch(editor, ['parent', 'child', 'sibling'], {
      type: 'heading',
      props: { level: 2 }
    })
    expect((editor.getBlock('parent') as any)?.type).toBe('heading')
    expect((editor.getBlock('parent') as any)?.props?.level).toBe(2)
    expect((editor.getBlock('child') as any)?.type).toBe('heading')
    expect((editor.getBlock('sibling') as any)?.type).toBe('heading')
    expect((editor.getBlock('parent') as any)?.children.map((c: any) => c.id)).toEqual(['child'])

    // Turn into codeBlock (plain content strips marks and changes nodeSize):
    // descending pos order must keep every position valid and preserve hierarchy.
    updateBlocksBatch(editor, ['parent', 'child', 'sibling'], { type: 'codeBlock', props: {} })
    expect((editor.getBlock('parent') as any)?.type).toBe('codeBlock')
    expect((editor.getBlock('child') as any)?.type).toBe('codeBlock')
    expect((editor.getBlock('sibling') as any)?.type).toBe('codeBlock')
    expect((editor.getBlock('parent') as any)?.children.map((c: any) => c.id)).toEqual(['child'])

    // Single undo returns all three blocks to heading level 2.
    editor.undo()
    expect((editor.getBlock('parent') as any)?.type).toBe('heading')
    expect((editor.getBlock('child') as any)?.type).toBe('heading')
    expect((editor.getBlock('sibling') as any)?.type).toBe('heading')
  })

  it('handles empty and single-block updates cleanly', () => {
    const editor = mountEditor([{ id: 'a', type: 'paragraph', content: 'Alpha' }])
    const beforeDoc = editor.prosemirrorView.state.doc

    updateBlocksBatch(editor, [], { props: { textColor: 'blue' } })
    expect(editor.prosemirrorView.state.doc).toBe(beforeDoc)

    updateBlocksBatch(editor, ['a'], { props: { textColor: 'blue' } })
    expect((editor.getBlock('a') as any)?.props?.textColor).toBe('blue')
  })
})
