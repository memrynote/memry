import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Requested = { payload: { requestId: string; channel: string } }

const mocks = vi.hoisted(() => ({
  useActiveTab: vi.fn(),
  extractMarkdownFromActiveEditor: vi.fn(),
  agentMcpGetRequest: vi.fn(),
  agentMcpRespond: vi.fn(),
  unlisten: vi.fn(),
  listeners: [] as { target: unknown; handler: (event: Requested) => void }[],
  thisWindow: { label: 'main' }
}))

vi.mock('@/contexts/tabs', () => ({
  useActiveTab: () => mocks.useActiveTab()
}))

vi.mock('@/components/note/content-area/hooks/use-editor-sync', () => ({
  extractMarkdownFromActiveEditor: (...args: [string?]) =>
    mocks.extractMarkdownFromActiveEditor(...args)
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => mocks.thisWindow
}))

vi.mock('../../../generated/bindings', () => ({
  commands: {
    agentMcpGetRequest: mocks.agentMcpGetRequest,
    agentMcpRespond: mocks.agentMcpRespond
  },
  events: {
    agentMcpRequestedEvent: (target: unknown) => ({
      listen: (handler: (event: Requested) => void) => {
        mocks.listeners.push({ target, handler })
        return Promise.resolve(mocks.unlisten)
      }
    })
  }
}))

import { useAgentMcpCurrentNoteResponder } from './current-note-handler'

/** Main asks this window on `channel`. */
function request(requestId: string, channel = 'agent_mcp:get_current_note'): void {
  for (const { handler } of mocks.listeners) handler({ payload: { requestId, channel } })
}

describe('useAgentMcpCurrentNoteResponder', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.length = 0
    mocks.agentMcpGetRequest.mockResolvedValue(null)
    mocks.agentMcpRespond.mockResolvedValue(null)
  })

  it('answers the request it fetched with the active note markdown snapshot', async () => {
    mocks.useActiveTab.mockReturnValue({ type: 'note', entityId: 'note-1', title: 'Today' })
    mocks.extractMarkdownFromActiveEditor.mockResolvedValue('# Today')

    renderHook(() => useAgentMcpCurrentNoteResponder())
    // Listened on this window only: main sends the request to the window it asks.
    expect(mocks.listeners.map(({ target }) => target)).toEqual([mocks.thisWindow])

    request('request-1')

    await waitFor(() =>
      expect(mocks.agentMcpRespond).toHaveBeenCalledWith('request-1', {
        id: 'note-1',
        title: 'Today',
        content_markdown: '# Today',
        tags: []
      })
    )
    expect(mocks.agentMcpGetRequest).toHaveBeenCalledWith('request-1')
    expect(mocks.extractMarkdownFromActiveEditor).toHaveBeenCalledWith('note-1')
  })

  it('answers null when the active tab is not a note', async () => {
    mocks.useActiveTab.mockReturnValue({ type: 'journal', title: 'Journal' })

    renderHook(() => useAgentMcpCurrentNoteResponder())
    request('request-2')

    await waitFor(() => expect(mocks.agentMcpRespond).toHaveBeenCalledWith('request-2', null))
    expect(mocks.extractMarkdownFromActiveEditor).not.toHaveBeenCalled()
  })

  it('answers null when the editor of the note is not mounted', async () => {
    mocks.useActiveTab.mockReturnValue({ type: 'note', entityId: 'note-1', title: 'Today' })
    mocks.extractMarkdownFromActiveEditor.mockResolvedValue(null)

    renderHook(() => useAgentMcpCurrentNoteResponder())
    request('request-3')

    await waitFor(() => expect(mocks.agentMcpRespond).toHaveBeenCalledWith('request-3', null))
  })

  it('leaves the other channels to their responders', async () => {
    mocks.useActiveTab.mockReturnValue({ type: 'note', entityId: 'note-1', title: 'Today' })

    renderHook(() => useAgentMcpCurrentNoteResponder())
    request('request-4', 'agent_mcp:insert_at_cursor')
    await Promise.resolve()

    expect(mocks.agentMcpGetRequest).not.toHaveBeenCalled()
    expect(mocks.agentMcpRespond).not.toHaveBeenCalled()
  })

  it('does not listen while AI is off, and stops listening on unmount', async () => {
    mocks.useActiveTab.mockReturnValue(undefined)

    renderHook(() => useAgentMcpCurrentNoteResponder({ enabled: false }))
    expect(mocks.listeners).toHaveLength(0)

    const { unmount } = renderHook(() => useAgentMcpCurrentNoteResponder())
    expect(mocks.listeners).toHaveLength(1)
    unmount()
    await waitFor(() => expect(mocks.unlisten).toHaveBeenCalled())
  })
})
