import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, type PartialBlock } from '@blocknote/core'
import * as Y from 'yjs'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'

const mocks = vi.hoisted(() => ({
  resolveTitles: vi.fn<(titles: string[]) => Promise<Record<string, unknown>>>(),
  listCanvases: vi.fn<() => Promise<{ canvases: Array<{ id: string; title: string | null }> }>>()
}))

vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({
    domain: 'example.com',
    title: 'Example',
    favicon: 'https://example.com/favicon.ico',
    siteName: 'Example'
  })
}))
vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: vi.fn() })
}))
vi.mock('@/services/notes-service', () => ({
  notesService: { resolveTitles: mocks.resolveTitles },
  onNoteCreated: () => () => {},
  onNoteRenamed: () => () => {},
  onNoteDeleted: () => () => {},
  onNoteLinksChanged: () => () => {}
}))
vi.mock('@/services/journal-service', () => ({
  onJournalEntryCreated: () => () => {},
  onJournalEntryDeleted: () => () => {},
  onJournalExternalChange: () => () => {}
}))
vi.mock('@/services/canvas-service', () => ({
  canvasService: { list: () => mocks.listCanvases() },
  onCanvasCreated: () => () => {},
  onCanvasUpdated: () => () => {},
  onCanvasDeleted: () => () => {}
}))
vi.mock('@/services/tauri-event', () => ({
  subscribeToEvents: () => () => {}
}))

import { withCollaborationIfLive } from '../collaboration-options'
import { editorSchema } from '../editor-schema'
import { WIKI_LINK_BROKEN_PLUGIN_KEY, createWikiLinkBrokenPlugin } from '../wiki-link-broken-plugin'
import { useEditorSync } from './use-editor-sync'
import { useTagSuggestions } from './use-tag-suggestions'
import { useWikiLinkBroken } from './use-wiki-link-broken'

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLElement; doc: Y.Doc }> = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  mocks.resolveTitles.mockReset()
  mocks.listCanvases.mockReset()
  for (const { editor, el, doc } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
    doc.destroy()
  }
})

function createCollabEditor(initialContent: PartialBlock[]) {
  const doc = new Y.Doc()
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(fragment, { schema: editorSchema })
  ) as unknown as BlockNoteEditor
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  editor.replaceBlocks(editor.document, initialContent)
  mounted.push({ editor, el, doc })
  return { editor, el, doc, fragment }
}

function spyOnEditorDocumentGetter(): ReturnType<typeof vi.fn> {
  const descriptor = Object.getOwnPropertyDescriptor(BlockNoteEditor.prototype, 'document')
  if (!descriptor?.get) throw new Error('Expected BlockNoteEditor.prototype.document getter')
  const spy = vi.fn()
  const originalGet = descriptor.get
  vi.spyOn(BlockNoteEditor.prototype, 'document', 'get').mockImplementation(function (
    this: unknown
  ) {
    spy()
    return originalGet.call(this)
  })
  return spy
}

function findTextPos(editor: BlockNoteEditor, needle: string, atEnd = true): number {
  let found = -1
  editor._tiptapEditor.state.doc.descendants((node, pos) => {
    if (found !== -1) return false
    if (node.isText && node.text?.includes(needle)) {
      found = pos + node.text.indexOf(needle) + (atEnd ? needle.length : 0)
      return false
    }
    return true
  })
  if (found === -1) throw new Error(`Text not found: ${needle}`)
  return found
}

describe('useEditorSync incremental change and zero-stall debounces', () => {
  it('performs 0 editor.document conversions on plain typing and skips heading/tag/live-markdown debounces', () => {
    vi.useFakeTimers()
    const blocks: PartialBlock[] = [
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Intro' },
      ...Array.from({ length: 60 }, (_, i) => ({
        type: 'paragraph' as const,
        content: `Plain paragraph ${i}`
      }))
    ]
    const { editor, fragment } = createCollabEditor(blocks)
    const onHeadingsChange = vi.fn()
    const onInlineTagsChange = vi.fn()
    const onLiveMarkdownChange = vi.fn()

    const { result } = renderHook(() =>
      useEditorSync({
        editor,
        noteId: 'n1',
        yjsFragment: fragment,
        onHeadingsChange,
        onInlineTagsChange,
        onLiveMarkdownChange,
        shouldFollowLiveMarkdown: () => false
      })
    )
    editor.onChange(() => result.current.handleChange())
    onHeadingsChange.mockClear()
    onInlineTagsChange.mockClear()

    const docGetterSpy = spyOnEditorDocumentGetter()
    const view = editor._tiptapEditor.view

    act(() => {
      const pos = findTextPos(editor, 'Plain paragraph 10')
      view.dispatch(view.state.tr.insertText(' hello world', pos))
      vi.advanceTimersByTime(500)
    })

    expect(docGetterSpy).toHaveBeenCalledTimes(0)
    expect(onHeadingsChange).not.toHaveBeenCalled()
    expect(onInlineTagsChange).not.toHaveBeenCalled()
    expect(onLiveMarkdownChange).not.toHaveBeenCalled()
  })

  it('extracts headings and inline tags directly from ProseMirror with 0 editor.document reads when triggered', () => {
    vi.useFakeTimers()
    const { editor, fragment } = createCollabEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Intro' },
      { id: 'p1', type: 'paragraph', content: 'Body text' }
    ])
    const onHeadingsChange = vi.fn()
    const onInlineTagsChange = vi.fn()

    const { result } = renderHook(() =>
      useEditorSync({
        editor,
        noteId: 'n2',
        yjsFragment: fragment,
        onHeadingsChange,
        onInlineTagsChange
      })
    )
    editor.onChange(() => result.current.handleChange())
    onHeadingsChange.mockClear()
    onInlineTagsChange.mockClear()

    const docGetterSpy = spyOnEditorDocumentGetter()
    const view = editor._tiptapEditor.view

    // Edit the heading -> headings debounce fires using direct PM scan (0 editor.document).
    act(() => {
      view.dispatch(view.state.tr.insertText(' Updated', findTextPos(editor, 'Intro')))
      vi.advanceTimersByTime(250)
    })
    expect(docGetterSpy).toHaveBeenCalledTimes(0)
    expect(onHeadingsChange).toHaveBeenCalledWith([
      { id: 'h1', text: 'Intro Updated', level: 1, position: 0 }
    ])
    expect(onInlineTagsChange).not.toHaveBeenCalled()

    // Type an inline tag -> inline tags debounce fires using direct PM scan (0 editor.document).
    act(() => {
      view.dispatch(view.state.tr.insertText(' #alpha', findTextPos(editor, 'Body text')))
      vi.advanceTimersByTime(350)
    })
    expect(docGetterSpy).toHaveBeenCalledTimes(0)
    expect(onInlineTagsChange).toHaveBeenCalledWith(['alpha'], 'edit')

    // Delete the inline tag -> inline tags debounce fires and reports [].
    act(() => {
      const start = findTextPos(editor, ' #alpha', false)
      view.dispatch(view.state.tr.delete(start, start + ' #alpha'.length))
      vi.advanceTimersByTime(350)
    })
    expect(docGetterSpy).toHaveBeenCalledTimes(0)
    expect(onInlineTagsChange).toHaveBeenLastCalledWith([], 'edit')
  })

  it('promotes raw [[WikiTarget]] when typed in a paragraph', () => {
    const { editor, fragment } = createCollabEditor([
      { id: 'p1', type: 'paragraph', content: 'See ' }
    ])
    const { result } = renderHook(() =>
      useEditorSync({
        editor,
        noteId: 'n3',
        yjsFragment: fragment
      })
    )
    editor.onChange(() => result.current.handleChange())

    const view = editor._tiptapEditor.view
    act(() => {
      view.dispatch(view.state.tr.insertText('[[Target Note]]', findTextPos(editor, 'See ')))
    })

    let foundTarget = ''
    editor._tiptapEditor.state.doc.descendants((node) => {
      if (node.type.name === 'wikiLink') foundTarget = String(node.attrs.target)
    })
    expect(foundTarget).toBe('Target Note')
  })
})

describe('incremental useWikiLinkBroken and useTagSuggestions', () => {
  it('skips broken-link re-scan on plain typing and resolves when a wikiLink is inserted', async () => {
    vi.useFakeTimers()
    mocks.resolveTitles.mockResolvedValue({ Existing: { id: 'nte_1', path: 'Existing.md' } })
    mocks.listCanvases.mockResolvedValue({ canvases: [] })

    const { editor } = createCollabEditor([
      {
        type: 'paragraph',
        content: [{ type: 'wikiLink', props: { target: 'Existing', alias: '' } } as never]
      },
      { type: 'paragraph', content: 'Plain line' }
    ])
    editor._tiptapEditor.registerPlugin(createWikiLinkBrokenPlugin())

    renderHook(() => useWikiLinkBroken(editor))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(mocks.resolveTitles).toHaveBeenCalledTimes(1)

    // Plain typing in a non-wikiLink paragraph does NOT trigger a refresh pass.
    mocks.resolveTitles.mockClear()
    const view = editor._tiptapEditor.view
    await act(async () => {
      view.dispatch(view.state.tr.insertText(' more text', findTextPos(editor, 'Plain line')))
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(mocks.resolveTitles).toHaveBeenCalledTimes(0)

    // Inserting a broken wikiLink DOES trigger resolution and marks it broken.
    mocks.resolveTitles.mockResolvedValue({ BrandNewMissing: null })
    await act(async () => {
      const linkNode = view.state.schema.nodes.wikiLink.create({
        target: 'BrandNewMissing',
        alias: ''
      })
      view.dispatch(view.state.tr.insert(findTextPos(editor, 'more text'), linkNode))
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(mocks.resolveTitles).toHaveBeenCalledWith(['BrandNewMissing'])
    expect(WIKI_LINK_BROKEN_PLUGIN_KEY.getState(view.state)?.decorations.find()).toHaveLength(1)
  })

  it('scopes useTagSuggestions reconcile to the changed textblock on typing', () => {
    const { editor, el } = createCollabEditor([
      { type: 'paragraph', content: 'First line' },
      ...Array.from({ length: 40 }, (_, i) => ({
        type: 'paragraph' as const,
        content: `Line ${i}`
      }))
    ])
    const containerRef = { current: el }
    renderHook(() =>
      useTagSuggestions({
        editor,
        editorContainerRef: containerRef,
        tagColorMap: new Map([['focus', 'blue']]),
        tagIconMap: new Map([['focus', 'star']])
      })
    )

    const view = editor._tiptapEditor.view
    const nodesBetweenSpy = vi.spyOn(Object.getPrototypeOf(view.state.doc), 'nodesBetween')
    act(() => {
      view.dispatch(view.state.tr.insertText(' updated', findTextPos(editor, 'First line')))
    })
    // Reconcile calls `nodesBetween` bounded strictly to the edited textblock (<< full doc size).
    const docSize = view.state.doc.content.size
    const boundedCall = nodesBetweenSpy.mock.calls.find(
      ([from, to]) => typeof from === 'number' && typeof to === 'number' && to - from < docSize / 4
    )
    expect(boundedCall).toBeDefined()

    // Inserting a hashTag node with stale color still reconciles its color + icon.
    act(() => {
      const chip = view.state.schema.nodes.hashTag.create({
        tag: 'focus',
        color: 'red',
        icon: ''
      })
      view.dispatch(view.state.tr.insert(findTextPos(editor, 'updated'), chip))
    })
    let reconciledAttrs: Record<string, unknown> | null = null
    view.state.doc.descendants((node) => {
      if (node.type.name === 'hashTag') reconciledAttrs = node.attrs
    })
    expect(reconciledAttrs).toMatchObject({ tag: 'focus', color: 'blue', icon: 'star' })
  })
})
