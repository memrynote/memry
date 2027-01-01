import { StrictMode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook } from '@testing-library/react'
import { BlockNoteEditor } from '@blocknote/core'
import * as Y from 'yjs'
import { expect, it, vi } from 'vitest'
import { ContentArea } from './ContentArea'
import { aiSuggestionMarksExtension } from './ai-suggestion-marks'
import { withCollaborationIfLive } from './collaboration-options'
import { useBlockNoteSetup } from './hooks/use-block-note-setup'

vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: () => ({ enabled: true })
}))
vi.mock('@/contexts/ai-inline-context', () => ({ useAIInlineContext: () => ({ ready: true }) }))
vi.mock('@/hooks/use-sidebar-navigation', () => ({ useSidebarNavigation: () => ({}) }))

it('opens an empty journal editor when inline AI is already ready', () => {
  const { container } = render(
    <StrictMode>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}
      >
        <ContentArea />
      </QueryClientProvider>
    </StrictMode>
  )
  expect(container.querySelector('.bn-editor')).toBeInTheDocument()
})

function mountNote(doc: Y.Doc) {
  const editor = BlockNoteEditor.create(
    withCollaborationIfLive(doc.getXmlFragment('body'), {
      extensions: [aiSuggestionMarksExtension]
    })
  )
  const editorContainerRef = { current: document.createElement('div') }
  editor.mount(editorContainerRef.current)
  return { editor, editorContainerRef }
}

it('preserves note undo and redo across inline AI toggles', ({ onTestFinished }) => {
  const doc = new Y.Doc()
  const { editor, editorContainerRef } = mountNote(doc)
  const { rerender, unmount } = renderHook(
    (aiEnabled) => useBlockNoteSetup({ editor, editorContainerRef, aiEnabled }),
    { initialProps: true }
  )
  onTestFinished(() => {
    editor.unmount()
    unmount()
    doc.destroy()
  })

  expect(editor.getExtension('ai')).toBeDefined()
  editor.insertInlineContent('first')
  expect(editor.prosemirrorState.doc.textContent).toBe('first')
  editor.undo()
  expect(editor.prosemirrorState.doc.textContent).toBe('')
  rerender(false)
  expect(editor.getExtension('ai')).toBeUndefined()
  editor.redo()
  expect(editor.prosemirrorState.doc.textContent).toBe('first')
  editor.insertInlineContent(' second')
  expect(editor.prosemirrorState.doc.textContent).toContain('second')
  editor.undo()
  expect(editor.prosemirrorState.doc.textContent).toBe('first')

  rerender(true)
  expect(editor.getExtension('ai')).toBeDefined()
  editor.insertInlineContent(' third')
  expect(editor.prosemirrorState.doc.textContent).toContain('third')
  editor.undo()
  expect(editor.prosemirrorState.doc.textContent).toBe('first')
})

it('does not undo edits made in another pane while the editor was unmounted', ({
  onTestFinished
}) => {
  const doc = new Y.Doc()
  const { editor, editorContainerRef } = mountNote(doc)
  const { unmount } = renderHook(() =>
    useBlockNoteSetup({ editor, editorContainerRef, aiEnabled: true })
  )
  editor.unmount()
  unmount()

  const other = mountNote(doc)
  onTestFinished(() => {
    editor.unmount()
    other.editor.unmount()
    doc.destroy()
  })
  other.editor.insertInlineContent('other pane')
  editor.mount(editorContainerRef.current)
  editor.undo()
  expect(other.editor.prosemirrorState.doc.textContent).toBe('other pane')
})
