import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  useCreateBlockNote: vi.fn(),
  taskPrefetchProvider: vi.fn(),
  embeddedNoteEditor: vi.fn(),
  shouldThrowOnActivate: false
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

vi.mock('@blocknote/react', () => ({
  useCreateBlockNote: (...args: unknown[]) => {
    mocks.useCreateBlockNote(...args)
    throw new Error('Idle rich canvas card must not mount useCreateBlockNote')
  }
}))

vi.mock('@/components/note/content-area/task-block/task-prefetch-context', () => ({
  TaskPrefetchProvider: ({ children }: { children: React.ReactNode }) => {
    mocks.taskPrefetchProvider()
    return children
  }
}))

vi.mock('./embedded-note-editor', () => ({
  EmbeddedNoteEditor: ({ noteId }: { noteId: string }) => {
    mocks.embeddedNoteEditor(noteId)
    if (mocks.shouldThrowOnActivate) {
      throw new Error('chunk load failed')
    }
    return <div data-testid="live-blocknote-editor">{noteId}</div>
  }
}))

import { CanvasCardBody } from './canvas-card-body'
import type { CanvasCardRef } from './canvas-cards'
import type { CanvasEntityState } from './use-canvas-entities'

const cardRef: CanvasCardRef = {
  elementId: 'card-1',
  entityType: 'note',
  entityId: 'note-1',
  x: 0,
  y: 0,
  width: 260,
  height: 168,
  angle: 0
}

const noteState: CanvasEntityState = {
  status: 'ready',
  kind: 'note',
  title: 'Architecture Notes',
  emoji: null,
  body: '## Overview\n\n- [ ] Ship preview {task:t1}\n\nKeep **bold** text.'
}

describe('Canvas note card idle vs active mount', () => {
  it('mounts static preview while idle and mounts EmbeddedNoteEditor only when activated', async () => {
    const { container, rerender } = render(
      <CanvasCardBody cardRef={cardRef} state={noteState} interactive={false} />
    )

    expect(mocks.useCreateBlockNote).not.toHaveBeenCalled()
    expect(mocks.taskPrefetchProvider).not.toHaveBeenCalled()
    expect(mocks.embeddedNoteEditor).not.toHaveBeenCalled()
    expect(container.querySelector('[data-canvas-note-preview]')).not.toBeNull()
    expect(container.querySelector('h2')).toHaveTextContent('Overview')
    expect(container.querySelector('strong')).toHaveTextContent('bold')
    expect(screen.queryByTestId('live-blocknote-editor')).not.toBeInTheDocument()

    // Activation swaps to the live interactive editor for this card.
    rerender(<CanvasCardBody cardRef={cardRef} state={noteState} interactive />)

    expect(await screen.findByTestId('live-blocknote-editor')).toHaveTextContent('note-1')
    expect(mocks.embeddedNoteEditor).toHaveBeenCalledWith('note-1')
    expect(container.querySelector('[data-canvas-note-preview]')).toBeNull()
  })

  it('falls back to static preview when EmbeddedNoteEditor throws on activation', async () => {
    mocks.shouldThrowOnActivate = true
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { container } = render(
        <CanvasCardBody cardRef={cardRef} state={noteState} interactive />
      )
      expect(await screen.findByText('Overview')).toBeInTheDocument()
      expect(container.querySelector('[data-canvas-note-preview]')).not.toBeNull()
    } finally {
      mocks.shouldThrowOnActivate = false
      errorSpy.mockRestore()
    }
  })
})
