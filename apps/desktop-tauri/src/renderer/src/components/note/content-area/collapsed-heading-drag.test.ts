import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, type ComputeDropPositionContext } from '@blocknote/core'
import { SideMenuExtension } from '@blocknote/core/extensions'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import {
  BULLET_COLLAPSE_PLUGIN_KEY,
  createBulletCollapsePlugin,
  findCollapsedHeadingSection,
  toggleBulletCollapse
} from './bullet-collapse-plugin'
import {
  createCollapsedHeadingShiftPlugin,
  restoreCollapsedHeadingSelectionAfterCancel,
  selectCollapsedHeadingSectionForDrag,
  withCollapsedSectionDropCursor
} from './collapsed-heading-drag'
import { getLiveProseMirrorView } from './live-prosemirror-view'
import { registerEditorPlugin } from './register-editor-plugin'

const LABELS = {
  expand: 'Expand nested items',
  collapse: 'Collapse nested items',
  expandSection: 'Expand section',
  collapseSection: 'Collapse section'
}

type Content = NonNullable<Parameters<typeof BlockNoteEditor.create>[0]>['initialContent']

interface MountedEditor {
  editor: BlockNoteEditor
  view: EditorView
  el: HTMLElement
}

const mounted: MountedEditor[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const { editor, el } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
  }
  document.querySelectorAll('.prosemirror-dropcursor-block').forEach((node) => node.remove())
})

function mountEditor(initialContent: Content): MountedEditor {
  const editor = BlockNoteEditor.create({ initialContent })
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  registerEditorPlugin(editor, createCollapsedHeadingShiftPlugin(), (plugin, plugins) => [
    plugin,
    ...plugins
  ])
  registerEditorPlugin(editor, createBulletCollapsePlugin(LABELS))
  const view = getLiveProseMirrorView(editor)
  if (!view) throw new Error('Expected live ProseMirror view after mount')
  const entry = { editor, view, el }
  mounted.push(entry)
  return entry
}

function collapsedIds(view: EditorView): string[] {
  return [...(BULLET_COLLAPSE_PLUGIN_KEY.getState(view.state)?.collapsed ?? [])]
}

function blockIds(editor: BlockNoteEditor): string[] {
  return editor.document.map((block) => block.id)
}

function blockRange(view: EditorView, blockId: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null
  view.state.doc.descendants((node, pos) => {
    if (found) return false
    if (node.type.name === 'blockContainer' && node.attrs.id === blockId) {
      found = { from: pos, to: pos + node.nodeSize }
      return false
    }
    return true
  })
  if (!found) throw new Error(`Block ${blockId} not found`)
  return found
}

function createFakeDataTransfer(): DataTransfer {
  const data = new Map<string, string>()
  const dt = {
    types: [] as string[],
    setData: (type: string, value: string) => {
      data.set(type, value)
      dt.types = [...data.keys()]
    },
    getData: (type: string) => data.get(type) ?? '',
    clearData: () => {
      data.clear()
      dt.types = []
    },
    setDragImage: () => undefined,
    effectAllowed: 'move' as DataTransfer['effectAllowed'],
    dropEffect: 'move' as DataTransfer['dropEffect']
  }
  return dt as unknown as DataTransfer
}

function dragBlockToPos(
  ctx: MountedEditor,
  blockId: string,
  dropPos: number | null,
  options?: { cancel?: boolean }
): void {
  const { editor, view } = ctx
  const block = editor.getBlock(blockId)
  if (!block) throw new Error(`Block ${blockId} not found`)

  const handle = document.createElement('div')
  document.body.appendChild(handle)

  const dataTransfer = createFakeDataTransfer()

  selectCollapsedHeadingSectionForDrag(view, blockId)

  const sideMenu = editor.getExtension(SideMenuExtension)
  if (!sideMenu) throw new Error('SideMenuExtension not installed')
  sideMenu.blockDragStart({ dataTransfer, clientY: 20 }, block)

  // Bubble dragstart so BlockNote's SideMenuView populates `view.dragging`.
  const dragStartEvent = Object.assign(
    new Event('dragstart', { bubbles: true, cancelable: true }),
    {
      dataTransfer,
      clientX: 10,
      clientY: 20
    }
  )
  handle.dispatchEvent(dragStartEvent)

  if (!options?.cancel && dropPos !== null) {
    const prevPosAtCoords = view.posAtCoords
    view.posAtCoords = () => ({ pos: dropPos, inside: -1 })
    try {
      const dropEvent = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
        dataTransfer,
        clientX: 100,
        clientY: 200
      })
      view.dom.dispatchEvent(dropEvent)
    } finally {
      view.posAtCoords = prevPosAtCoords
    }
  }

  restoreCollapsedHeadingSelectionAfterCancel(view, blockId)
  sideMenu.blockDragEnd()
  const dragEndEvent = Object.assign(new Event('dragend', { bubbles: true, cancelable: true }), {
    dataTransfer
  })
  handle.dispatchEvent(dragEndEvent)
  handle.remove()
}

function pressShiftModArrow(view: EditorView, direction: 'up' | 'down'): void {
  const isMac = /Mac|iP(hone|[oa]d)/.test(navigator.platform)
  const event = new KeyboardEvent('keydown', {
    key: direction === 'up' ? 'ArrowUp' : 'ArrowDown',
    shiftKey: true,
    metaKey: isMac,
    ctrlKey: !isMac,
    bubbles: true,
    cancelable: true
  })
  view.dom.dispatchEvent(event)
}

function mockElementRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number }
): void {
  el.getBoundingClientRect = () => ({
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect
  })
}

describe('collapsed heading section drag-and-drop', () => {
  it('moves a collapsed heading and all hidden blocks (including table + paragraphs) together while preserving collapsed state and IDs', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Report' },
      {
        id: 'tbl',
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [{ cells: ['Metric', 'Value'] }, { cells: ['MRR', '100'] }]
        }
      },
      { id: 'p1', type: 'paragraph', content: 'Summary text' },
      { id: 'p2', type: 'paragraph', content: 'Another paragraph' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Next Section' },
      { id: 'p3', type: 'paragraph', content: 'Footer' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    expect(collapsedIds(ctx.view)).toEqual(['h1'])

    const afterFooter = blockRange(ctx.view, 'p3').to
    dragBlockToPos(ctx, 'h1', afterFooter)

    expect(blockIds(ctx.editor)).toEqual(['h2', 'p3', 'h1', 'tbl', 'p1', 'p2'])
    expect(collapsedIds(ctx.view)).toEqual(['h1'])
    expect(findCollapsedHeadingSection(ctx.view.state, 'h1')).not.toBeNull()
  })

  it('places a collapsed heading dropped right below another collapsed heading after the target section', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Section A' },
      { id: 'a1', type: 'paragraph', content: 'A body' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Section B' },
      { id: 'b1', type: 'paragraph', content: 'B body 1' },
      { id: 'b2', type: 'paragraph', content: 'B body 2' },
      { id: 'h3', type: 'heading', props: { level: 1 }, content: 'Section C' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    toggleBulletCollapse(ctx.view, 'h2')

    const rightBelowH2 = blockRange(ctx.view, 'h2').to
    dragBlockToPos(ctx, 'h1', rightBelowH2)

    expect(blockIds(ctx.editor)).toEqual(['h2', 'b1', 'b2', 'h1', 'a1', 'h3'])
    expect(collapsedIds(ctx.view).toSorted()).toEqual(['h1', 'h2'])
  })

  it('places a collapsed heading cleanly at the very end of the document below a trailing collapsed heading', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'First' },
      { id: 'p1', type: 'paragraph', content: 'First body' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Trailing' },
      { id: 'p2', type: 'paragraph', content: 'Trailing body' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    toggleBulletCollapse(ctx.view, 'h2')

    const rightBelowH2 = blockRange(ctx.view, 'h2').to
    dragBlockToPos(ctx, 'h1', rightBelowH2)

    expect(blockIds(ctx.editor)).toEqual(['h2', 'p2', 'h1', 'p1'])
    expect(collapsedIds(ctx.view).toSorted()).toEqual(['h1', 'h2'])
  })

  it('places a regular paragraph dropped right below a collapsed heading after the collapsed section instead of swallowing it', () => {
    const ctx = mountEditor([
      { id: 'pTop', type: 'paragraph', content: 'Loose note' },
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Collapsed' },
      { id: 'h1p1', type: 'paragraph', content: 'Hidden 1' },
      { id: 'h1p2', type: 'paragraph', content: 'Hidden 2' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Next' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')

    const rightBelowH1 = blockRange(ctx.view, 'h1').to
    dragBlockToPos(ctx, 'pTop', rightBelowH1)

    expect(blockIds(ctx.editor)).toEqual(['h1', 'h1p1', 'h1p2', 'pTop', 'h2'])
    expect(collapsedIds(ctx.view)).toEqual(['h1'])
  })

  it('moves nested collapsed headings (collapsed H1 containing collapsed H2) together and preserves both collapsed states', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Outer H1' },
      { id: 'p1', type: 'paragraph', content: 'Intro' },
      { id: 'h2', type: 'heading', props: { level: 2 }, content: 'Inner H2' },
      { id: 'p2', type: 'paragraph', content: 'Detail' },
      { id: 'h3', type: 'heading', props: { level: 1 }, content: 'Sibling H1' },
      { id: 'p3', type: 'paragraph', content: 'Sibling body' }
    ])

    toggleBulletCollapse(ctx.view, 'h2')
    toggleBulletCollapse(ctx.view, 'h1')
    expect(collapsedIds(ctx.view).toSorted()).toEqual(['h1', 'h2'])

    const afterSibling = blockRange(ctx.view, 'p3').to
    dragBlockToPos(ctx, 'h1', afterSibling)

    expect(blockIds(ctx.editor)).toEqual(['h3', 'p3', 'h1', 'p1', 'h2', 'p2'])
    expect(collapsedIds(ctx.view).toSorted()).toEqual(['h1', 'h2'])
  })

  it('treats dropping a collapsed heading onto itself or its own hidden section as a no-op with no document change', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Self' },
      { id: 'p1', type: 'paragraph', content: 'Hidden 1' },
      { id: 'p2', type: 'paragraph', content: 'Hidden 2' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Other' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    const docBefore = ctx.view.state.doc

    dragBlockToPos(ctx, 'h1', blockRange(ctx.view, 'h1').from)
    expect(ctx.view.state.doc.eq(docBefore)).toBe(true)

    dragBlockToPos(ctx, 'h1', blockRange(ctx.view, 'p1').from)
    expect(ctx.view.state.doc.eq(docBefore)).toBe(true)

    const h1Range = blockRange(ctx.view, 'h1')
    expect(ctx.view.state.selection.from).toBeGreaterThanOrEqual(h1Range.from)
    expect(ctx.view.state.selection.to).toBeLessThanOrEqual(h1Range.to)
  })

  it('collapses the multi-block selection back into the heading when a drag is cancelled', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Cancelled' },
      { id: 'p1', type: 'paragraph', content: 'Hidden 1' },
      { id: 'p2', type: 'paragraph', content: 'Hidden 2' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Other' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')

    const dataTransfer = createFakeDataTransfer()
    selectCollapsedHeadingSectionForDrag(ctx.view, 'h1')
    ctx.editor
      .getExtension(SideMenuExtension)!
      .blockDragStart({ dataTransfer, clientY: 20 }, ctx.editor.getBlock('h1')!)

    expect(ctx.view.state.selection.toJSON().type).toBe('multiple-node')
    expect(ctx.view.state.selection.to).toBe(blockRange(ctx.view, 'p2').to)

    restoreCollapsedHeadingSelectionAfterCancel(ctx.view)

    const h1Range = blockRange(ctx.view, 'h1')
    expect(ctx.view.state.selection.empty).toBe(true)
    expect(ctx.view.state.selection.from).toBeGreaterThanOrEqual(h1Range.from)
    expect(ctx.view.state.selection.to).toBeLessThanOrEqual(h1Range.to)
  })

  it('keeps post-drop selection inside the moved heading so typing or deleting does not destroy hidden siblings', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Moved' },
      { id: 'p1', type: 'paragraph', content: 'Secret 1' },
      { id: 'p2', type: 'paragraph', content: 'Secret 2' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Target' },
      { id: 'p3', type: 'paragraph', content: 'After target' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    dragBlockToPos(ctx, 'h1', blockRange(ctx.view, 'p3').to)

    const h1Range = blockRange(ctx.view, 'h1')
    expect(ctx.view.state.selection.empty).toBe(true)
    expect(ctx.view.state.selection.from).toBeGreaterThanOrEqual(h1Range.from)
    expect(ctx.view.state.selection.to).toBeLessThanOrEqual(h1Range.to)

    ctx.view.dispatch(ctx.view.state.tr.insertText('X'))
    expect(blockIds(ctx.editor)).toEqual(['h2', 'p3', 'h1', 'p1', 'p2'])
    expect(ctx.editor.getBlock('p1')?.content).toEqual([
      { type: 'text', text: 'Secret 1', styles: {} }
    ])
    expect(ctx.editor.getBlock('p2')?.content).toEqual([
      { type: 'text', text: 'Secret 2', styles: {} }
    ])
  })

  it('reverts an entire collapsed-section move in one atomic undo step', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'One' },
      { id: 'p1', type: 'paragraph', content: 'Body 1' },
      { id: 'p2', type: 'paragraph', content: 'Body 2' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Two' },
      { id: 'p3', type: 'paragraph', content: 'Body 3' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    dragBlockToPos(ctx, 'h1', blockRange(ctx.view, 'p3').to)
    expect(blockIds(ctx.editor)).toEqual(['h2', 'p3', 'h1', 'p1', 'p2'])

    ctx.editor.undo()
    expect(blockIds(ctx.editor)).toEqual(['h1', 'p1', 'p2', 'h2', 'p3'])
    expect(collapsedIds(ctx.view)).toEqual(['h1'])
  })

  it('preserves normal BlockNote single-block drag for an expanded heading', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Expanded' },
      { id: 'p1', type: 'paragraph', content: 'Stays behind' },
      { id: 'p2', type: 'paragraph', content: 'Bottom' }
    ])

    expect(collapsedIds(ctx.view)).toEqual([])
    expect(selectCollapsedHeadingSectionForDrag(ctx.view, 'h1')).toBe(false)

    dragBlockToPos(ctx, 'h1', blockRange(ctx.view, 'p2').to)

    expect(blockIds(ctx.editor)).toEqual(['p1', 'p2', 'h1'])
  })

  it('preserves an outer multi-block selection union when dragging a collapsed heading inside it', () => {
    const ctx = mountEditor([
      { id: 'p0', type: 'paragraph', content: 'Lead' },
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Collapsed' },
      { id: 'p1', type: 'paragraph', content: 'Hidden' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Tail' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    const p0Range = blockRange(ctx.view, 'p0')
    const h1Range = blockRange(ctx.view, 'h1')
    const p1Range = blockRange(ctx.view, 'p1')
    ctx.view.dispatch(
      ctx.view.state.tr.setSelection(
        TextSelection.create(ctx.view.state.doc, p0Range.from + 2, h1Range.from + 3)
      )
    )

    expect(selectCollapsedHeadingSectionForDrag(ctx.view, 'h1')).toBe(true)
    expect(ctx.view.state.selection.from).toBe(p0Range.from)
    expect(ctx.view.state.selection.to).toBe(p1Range.to)
  })
})

describe('collapsed heading Shift+Mod+ArrowUp/ArrowDown shifting', () => {
  it('moves a collapsed heading section atomically up and down, jumping adjacent collapsed headings and holding at boundaries', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Alpha' },
      { id: 'a1', type: 'paragraph', content: 'Alpha body' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Beta' },
      { id: 'b1', type: 'paragraph', content: 'Beta body 1' },
      { id: 'b2', type: 'paragraph', content: 'Beta body 2' },
      { id: 'h3', type: 'heading', props: { level: 1 }, content: 'Gamma' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')
    toggleBulletCollapse(ctx.view, 'h2')

    const h1Start = blockRange(ctx.view, 'h1').from
    const caretOffsetInH1 = 4
    ctx.view.dispatch(
      ctx.view.state.tr.setSelection(
        TextSelection.create(ctx.view.state.doc, h1Start + caretOffsetInH1)
      )
    )

    pressShiftModArrow(ctx.view, 'up')
    expect(blockIds(ctx.editor)).toEqual(['h1', 'a1', 'h2', 'b1', 'b2', 'h3'])

    pressShiftModArrow(ctx.view, 'down')
    expect(blockIds(ctx.editor)).toEqual(['h2', 'b1', 'b2', 'h1', 'a1', 'h3'])
    expect(collapsedIds(ctx.view).toSorted()).toEqual(['h1', 'h2'])
    expect(ctx.view.state.selection.from - blockRange(ctx.view, 'h1').from).toBe(caretOffsetInH1)

    pressShiftModArrow(ctx.view, 'down')
    expect(blockIds(ctx.editor)).toEqual(['h2', 'b1', 'b2', 'h3', 'h1', 'a1'])
    expect(ctx.view.state.selection.from - blockRange(ctx.view, 'h1').from).toBe(caretOffsetInH1)

    pressShiftModArrow(ctx.view, 'down')
    expect(blockIds(ctx.editor)).toEqual(['h2', 'b1', 'b2', 'h3', 'h1', 'a1'])

    pressShiftModArrow(ctx.view, 'up')
    expect(blockIds(ctx.editor)).toEqual(['h2', 'b1', 'b2', 'h1', 'a1', 'h3'])
    pressShiftModArrow(ctx.view, 'up')
    expect(blockIds(ctx.editor)).toEqual(['h1', 'a1', 'h2', 'b1', 'b2', 'h3'])
    expect(ctx.view.state.selection.from - blockRange(ctx.view, 'h1').from).toBe(caretOffsetInH1)
  })

  it('jumps a regular block over an adjacent collapsed heading without splitting its hidden siblings', () => {
    const ctx = mountEditor([
      { id: 'pAbove', type: 'paragraph', content: 'Above' },
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Collapsed' },
      { id: 's1', type: 'paragraph', content: 'Hidden 1' },
      { id: 's2', type: 'paragraph', content: 'Hidden 2' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Below' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')

    const h2From = blockRange(ctx.view, 'h2').from
    const h2Offset = 4
    ctx.view.dispatch(
      ctx.view.state.tr.setSelection(TextSelection.create(ctx.view.state.doc, h2From + h2Offset))
    )
    pressShiftModArrow(ctx.view, 'up')
    expect(blockIds(ctx.editor)).toEqual(['pAbove', 'h2', 'h1', 's1', 's2'])
    expect(ctx.view.state.selection.from - blockRange(ctx.view, 'h2').from).toBe(h2Offset)

    pressShiftModArrow(ctx.view, 'down')
    expect(blockIds(ctx.editor)).toEqual(['pAbove', 'h1', 's1', 's2', 'h2'])
    expect(ctx.view.state.selection.from - blockRange(ctx.view, 'h2').from).toBe(h2Offset)

    const pAboveFrom = blockRange(ctx.view, 'pAbove').from
    const pOffset = 5
    ctx.view.dispatch(
      ctx.view.state.tr.setSelection(TextSelection.create(ctx.view.state.doc, pAboveFrom + pOffset))
    )
    pressShiftModArrow(ctx.view, 'down')
    expect(blockIds(ctx.editor)).toEqual(['h1', 's1', 's2', 'pAbove', 'h2'])
    expect(ctx.view.state.selection.from - blockRange(ctx.view, 'pAbove').from).toBe(pOffset)
  })
})

describe('withCollapsedSectionDropCursor', () => {
  it('returns null and renders indicator at visible collapsed heading boundary, and delegates regular/vertical drops through', () => {
    const ctx = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Collapsed' },
      { id: 'p1', type: 'paragraph', content: 'Hidden 1' },
      { id: 'h2', type: 'heading', props: { level: 1 }, content: 'Visible after' },
      { id: 'p3', type: 'paragraph', content: 'Normal' }
    ])

    toggleBulletCollapse(ctx.view, 'h1')

    const h1Pos = blockRange(ctx.view, 'h1').from
    const h2Pos = blockRange(ctx.view, 'h2').from
    const h1Dom = ctx.view.nodeDOM(h1Pos)
    const h2Dom = ctx.view.nodeDOM(h2Pos)
    if (!(h1Dom instanceof HTMLElement) || !(h2Dom instanceof HTMLElement)) {
      throw new Error('Expected HTMLElement DOM nodes for h1 and h2')
    }
    mockElementRect(h1Dom, { left: 40, top: 100, width: 400, height: 30 })
    mockElementRect(h2Dom, { left: 40, top: 140, width: 400, height: 24 })

    const baseCompute = vi.fn((context: ComputeDropPositionContext) => context.defaultPosition)
    const wrapped = withCollapsedSectionDropCursor({ hooks: { computeDropPosition: baseCompute } })
    const fakeEvent = new Event('dragover') as DragEvent

    const hiddenBoundaryPos = blockRange(ctx.view, 'h1').to
    const collapsedResult = wrapped.hooks.computeDropPosition?.({
      editor: ctx.editor,
      event: fakeEvent,
      view: ctx.view,
      defaultPosition: { pos: hiddenBoundaryPos, orientation: 'block-horizontal' }
    })
    expect(collapsedResult).toBeNull()

    const bar = document.querySelector<HTMLElement>(
      '.prosemirror-dropcursor-block.prosemirror-dropcursor-block-horizontal'
    )
    expect(bar).not.toBeNull()
    expect(bar?.style.left).toBe('40px')
    expect(bar?.style.width).toBe('400px')
    expect(bar?.style.top).toBe('132.5px')
    expect(bar?.style.height).toBe('5px')

    const verticalPos = { pos: h1Pos, orientation: 'block-vertical-left' as const }
    baseCompute.mockReturnValueOnce(verticalPos)
    const verticalResult = wrapped.hooks.computeDropPosition?.({
      editor: ctx.editor,
      event: fakeEvent,
      view: ctx.view,
      defaultPosition: { pos: hiddenBoundaryPos, orientation: 'block-horizontal' }
    })
    expect(verticalResult).toEqual(verticalPos)
    expect(document.querySelector('.prosemirror-dropcursor-block')).toBeNull()

    const regularPos = {
      pos: blockRange(ctx.view, 'p3').to,
      orientation: 'block-horizontal' as const
    }
    const regularResult = wrapped.hooks.computeDropPosition?.({
      editor: ctx.editor,
      event: fakeEvent,
      view: ctx.view,
      defaultPosition: regularPos
    })
    expect(regularResult).toEqual(regularPos)
    expect(document.querySelector('.prosemirror-dropcursor-block')).toBeNull()

    const sectionEndPos = blockRange(ctx.view, 'h2').from
    expect(
      wrapped.hooks.computeDropPosition?.({
        editor: ctx.editor,
        event: fakeEvent,
        view: ctx.view,
        defaultPosition: { pos: sectionEndPos, orientation: 'block-horizontal' }
      })
    ).toBeNull()
    expect(document.querySelector('.prosemirror-dropcursor-block')).not.toBeNull()

    ctx.view.dom.dispatchEvent(
      Object.assign(new Event('drop', { bubbles: true }), {
        dataTransfer: createFakeDataTransfer()
      })
    )
    expect(document.querySelector('.prosemirror-dropcursor-block')).toBeNull()
  })
})
