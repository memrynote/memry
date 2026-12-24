import { afterEach, expect, it, vi } from 'vitest'
import { ProsemirrorBinding, redo, undo, yUndoPluginKey } from 'y-prosemirror'
import { mountTestEditor, para, unmountTestEditors } from './portal/portal-test-editor'
import { registerNotePlugins } from './register-note-plugins'

vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({ domain: '', title: '', favicon: '' })
}))

afterEach(() => {
  vi.restoreAllMocks()
  unmountTestEditors()
})

it('rebinds a populated note once per setup and cleanup without losing content or undo', () => {
  const { editor, view } = mountTestEditor([
    { type: 'heading', content: 'Field notes' },
    para('First entry')
  ])
  const original = view.state.doc
  const existing = view.state.plugins
  const bind = vi.spyOn(ProsemirrorBinding.prototype, 'initView')
  const cleanup = registerNotePlugins(editor)
  expect.soft(bind).toHaveBeenCalledTimes(1)
  expect(view.dom.querySelector('h1')?.textContent).toBe('Field notes')
  expect(view.state.doc.eq(original)).toBe(true)
  expect(view.state.plugins).toHaveLength(existing.length + 4)

  const history = yUndoPluginKey.getState(view.state)
  if (!history) throw new Error('Missing collaborative undo state')
  history.undoManager.stopCapturing()
  editor.updateBlock(editor.document[1], { content: 'Second entry' })
  expect(undo(view.state)).toBe(true)
  expect(view.state.doc.eq(original)).toBe(true)
  expect(redo(view.state)).toBe(true)
  expect(view.state.doc.textContent).toContain('Second entry')

  bind.mockClear()
  cleanup?.()
  expect.soft(bind).toHaveBeenCalledTimes(1)
  expect(view.state.plugins).toEqual(existing)
  expect(undo(view.state)).toBe(true)
  expect(view.state.doc.eq(original)).toBe(true)
  editor.updateBlock(editor.document[1], { content: 'Third entry' })
  expect(undo(view.state)).toBe(true)
  expect(view.state.doc.eq(original)).toBe(true)
})
