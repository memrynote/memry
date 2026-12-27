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
vi.mock('@/services/pdf-highlights-service', () => ({
  pdfHighlightsService: {
    resolveReference: vi.fn().mockResolvedValue({ status: 'not_found' })
  },
  onPdfHighlightChanged: () => () => {}
}))
vi.mock('@/services/tauri-event', () => ({
  subscribeToEvent: () => () => {},
  subscribeToEvents: () => () => {}
}))

import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { serializeCriticMarkup } from '@memry/shared'
import { withCollaborationIfLive } from '../collaboration-options'
import { editorSchema } from '../editor-schema'
import { WIKI_LINK_BROKEN_PLUGIN_KEY, createWikiLinkBrokenPlugin } from '../wiki-link-broken-plugin'
import { useCriticMarkupReview } from '../../review/use-critic-markup-review'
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

  it('invalidates review undo stack on local typing after deleting the last mark so Cmd+Z does not resurrect it', () => {
    vi.useFakeTimers()
    const onMarkdownChange = vi.fn()
    const { editor, fragment } = createCollabEditor([
      { id: 'p1', type: 'paragraph', content: 'Hello' }
    ])
    const initialWithComment = serializeCriticMarkup('Hello', [
      {
        id: 'c1',
        kind: 'comment',
        visibleText: 'Hello',
        body: 'Note',
        start: 0,
        end: 5
      }
    ])

    const { result } = renderHook(() => {
      const review = useCriticMarkupReview({
        markdown: initialWithComment,
        onMarkdownChange
      })
      const sync = useEditorSync({
        editor,
        noteId: 'review-undo-note',
        yjsFragment: fragment,
        onLiveMarkdownChange: review.followLivePlainMarkdown,
        shouldFollowLiveMarkdown: () => review.marks.length > 0,
        onSkippedLiveMarkdownChange: review.invalidateReviewUndo
      })
      return { review, sync }
    })
    editor.onChange(() => result.current.sync.handleChange())

    expect(result.current.review.marks).toHaveLength(1)

    // Delete the only review mark: undo stack now holds this deletion.
    act(() => {
      result.current.review.deleteMark('c1')
    })
    expect(result.current.review.marks).toHaveLength(0)

    // User types " world" while live markdown tracking is paused (0 marks).
    const docGetterSpy = spyOnEditorDocumentGetter()
    const view = editor._tiptapEditor.view
    act(() => {
      view.dispatch(view.state.tr.insertText(' world', findTextPos(editor, 'Hello')))
      vi.advanceTimersByTime(300)
    })
    expect(docGetterSpy).toHaveBeenCalledTimes(0)

    // Pressing Cmd+Z must NOT be hijacked by review undo to resurrect the deleted comment.
    let hijacked = false
    act(() => {
      hijacked = result.current.review.undoLastReviewAction()
    })
    expect(hijacked).toBe(false)
    expect(result.current.review.marks).toHaveLength(0)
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

  it('refreshes broken wiki links when a wikiLink is created inside an appendTransaction', async () => {
    vi.useFakeTimers()
    mocks.resolveTitles.mockResolvedValue({})
    mocks.listCanvases.mockResolvedValue({ canvases: [] })

    const { editor } = createCollabEditor([
      { type: 'paragraph', content: 'First line' },
      { type: 'paragraph', content: 'Second line' }
    ])
    editor._tiptapEditor.registerPlugin(createWikiLinkBrokenPlugin())

    // Simulate a plugin (like wiki-link-edit-plugin) whose appendTransaction inserts a wikiLink
    // in paragraph 2 when a meta-tagged edit lands in paragraph 1.
    const appendLinkMeta = new PluginKey<boolean>('testAppendWikiLink')
    editor._tiptapEditor.registerPlugin(
      new Plugin({
        key: appendLinkMeta,
        appendTransaction(trs, _oldState, newState) {
          if (!trs.some((tr) => tr.getMeta(appendLinkMeta))) return null
          const pos = findTextPos(editor, 'Second line')
          return newState.tr.insert(
            pos,
            newState.schema.nodes.wikiLink.create({ target: 'AppendedMissing', alias: '' })
          )
        }
      })
    )

    renderHook(() => useWikiLinkBroken(editor))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    mocks.resolveTitles.mockClear()
    mocks.resolveTitles.mockResolvedValue({ AppendedMissing: null })

    const view = editor._tiptapEditor.view
    await act(async () => {
      view.dispatch(
        view.state.tr
          .insertText(' edit', findTextPos(editor, 'First line'))
          .setMeta(appendLinkMeta, true)
      )
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(mocks.resolveTitles).toHaveBeenCalledWith(['AppendedMissing'])
    expect(WIKI_LINK_BROKEN_PLUGIN_KEY.getState(view.state)?.decorations.find()).toHaveLength(1)
  })

  it('scopes useTagSuggestions reconcile to the changed textblock on typing and handles appendTransaction tag creation', () => {
    const { editor, el } = createCollabEditor([
      { type: 'paragraph', content: 'First line' },
      ...Array.from({ length: 40 }, (_, i) => ({
        type: 'paragraph' as const,
        content: `Line ${i}`
      }))
    ])

    // Simulate IME RECHECK: a docChanged=false root tx whose appendTransaction creates a hashTag
    // without an icon attribute.
    const imeRecheckMeta = new PluginKey<boolean>('testImeRecheck')
    editor._tiptapEditor.registerPlugin(
      new Plugin({
        key: imeRecheckMeta,
        appendTransaction(trs, _oldState, newState) {
          if (!trs.some((tr) => tr.getMeta(imeRecheckMeta))) return null
          const pos = findTextPos(editor, 'Line 5')
          return newState.tr.insert(
            pos,
            newState.schema.nodes.hashTag.create({ tag: 'imeTag', color: 'blue', icon: '' })
          )
        }
      })
    )

    const containerRef = { current: el }
    renderHook(() =>
      useTagSuggestions({
        editor,
        editorContainerRef: containerRef,
        tagColorMap: new Map([
          ['focus', 'blue'],
          ['프로젝트', 'green'],
          ['imetag', 'purple']
        ]),
        tagIconMap: new Map([
          ['focus', 'star'],
          ['프로젝트', 'rocket'],
          ['imetag', 'sparkles']
        ])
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

    // Case A (IME commit): root tx has docChanged=false, appendTransaction creates hashTag.
    act(() => {
      view.dispatch(view.state.tr.setMeta(imeRecheckMeta, true))
    })
    let imeAttrs: Record<string, unknown> | null = null
    view.state.doc.descendants((node) => {
      if (node.type.name === 'hashTag' && node.attrs.tag === 'imeTag') imeAttrs = node.attrs
    })
    expect(imeAttrs).toMatchObject({ tag: 'imeTag', color: 'purple', icon: 'sparkles' })

    // Case B (Space after Hangul tag): root tx inserts ' ' at caret, hashTagInlinePlugin
    // appendTransaction shrinks the paragraph by replacing `#프로젝트` with a 1-char hashTag node.
    act(() => {
      const insertAt = findTextPos(editor, 'updated')
      const tr1 = view.state.tr.insertText(' #프로젝트', insertAt)
      tr1.setSelection(TextSelection.create(tr1.doc, insertAt + ' #프로젝트'.length))
      view.dispatch(tr1)
      const spaceAt = findTextPos(editor, '#프로젝트')
      const tr2 = view.state.tr.insertText(' ', spaceAt)
      tr2.setSelection(TextSelection.create(tr2.doc, spaceAt + 1))
      view.dispatch(tr2)
    })
    let hangulAttrs: Record<string, unknown> | null = null
    view.state.doc.descendants((node) => {
      if (node.type.name === 'hashTag' && node.attrs.tag === '프로젝트') hangulAttrs = node.attrs
    })
    expect(hangulAttrs).toMatchObject({ tag: '프로젝트', color: 'green', icon: 'rocket' })
  })
})
