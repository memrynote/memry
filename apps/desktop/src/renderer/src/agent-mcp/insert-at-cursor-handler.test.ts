import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Requested = { payload: { requestId: string; channel: string } }

const mocks = vi.hoisted(() => ({
  insertInlineContentInActiveEditor: vi.fn(),
  agentMcpGetRequest: vi.fn(),
  agentMcpRespond: vi.fn(),
  listeners: [] as ((event: Requested) => void)[]
}))

vi.mock('@/components/note/content-area/hooks/use-editor-sync', () => ({
  insertInlineContentInActiveEditor: (noteId: string, content: unknown[]) =>
    mocks.insertInlineContentInActiveEditor(noteId, content)
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({}) }))

vi.mock('../../../generated/bindings', () => ({
  commands: {
    agentMcpGetRequest: mocks.agentMcpGetRequest,
    agentMcpRespond: mocks.agentMcpRespond
  },
  events: {
    agentMcpRequestedEvent: () => ({
      listen: (handler: (event: Requested) => void) => {
        mocks.listeners.push(handler)
        return Promise.resolve(() => undefined)
      }
    })
  }
}))

import { applyInsertAtCursor, useAgentMcpInsertAtCursorResponder } from './insert-at-cursor-handler'

function request(requestId: string): void {
  for (const handler of mocks.listeners) {
    handler({ payload: { requestId, channel: 'agent_mcp:insert_at_cursor' } })
  }
}

describe('applyInsertAtCursor', () => {
  it('hands text and a wiki-link to the open note editor and confirms', () => {
    const inserted: { noteId: string; content: unknown[] }[] = []

    const response = applyInsertAtCursor(
      {
        noteId: 'note-1',
        items: [
          { type: 'text', text: 'See ' },
          { type: 'wikilink', title: 'Plan' }
        ]
      },
      (noteId, content) => {
        inserted.push({ noteId, content })
        return true
      }
    )

    expect(response).toEqual({ ok: true })
    expect(inserted).toHaveLength(1)
    expect(inserted[0].noteId).toBe('note-1')
    expect(inserted[0].content[0]).toBe('See ')
    expect(inserted[0].content[1]).toMatchObject({
      type: 'wikiLink',
      props: { target: 'Plan' }
    })
  })

  it('reports not-open when no editor holds the note', () => {
    const response = applyInsertAtCursor(
      { noteId: 'note-1', items: [{ type: 'text', text: 'x' }] },
      () => false
    )

    expect(response).toEqual({ ok: false, reason: 'not-open' })
  })
})

describe('useAgentMcpInsertAtCursorResponder', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.length = 0
    mocks.agentMcpRespond.mockResolvedValue(null)
  })

  it('inserts the fetched request at the cursor and answers ok', async () => {
    mocks.agentMcpGetRequest.mockResolvedValue({
      noteId: 'note-1',
      items: [{ type: 'text', text: 'hello' }]
    })
    mocks.insertInlineContentInActiveEditor.mockReturnValue(true)

    renderHook(() => useAgentMcpInsertAtCursorResponder())
    request('request-1')

    await waitFor(() =>
      expect(mocks.agentMcpRespond).toHaveBeenCalledWith('request-1', { ok: true })
    )
    expect(mocks.agentMcpGetRequest).toHaveBeenCalledWith('request-1')
    expect(mocks.insertInlineContentInActiveEditor).toHaveBeenCalledWith('note-1', ['hello'])
  })

  it('answers not-open for a request it cannot read, and inserts nothing', async () => {
    // A request that is gone or meant for another window fetches as null.
    mocks.agentMcpGetRequest.mockResolvedValue(null)

    renderHook(() => useAgentMcpInsertAtCursorResponder())
    request('request-2')

    await waitFor(() =>
      expect(mocks.agentMcpRespond).toHaveBeenCalledWith('request-2', {
        ok: false,
        reason: 'not-open'
      })
    )
    expect(mocks.insertInlineContentInActiveEditor).not.toHaveBeenCalled()
  })
})
