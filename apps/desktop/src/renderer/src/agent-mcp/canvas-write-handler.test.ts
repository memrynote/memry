import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Requested = { payload: { requestId: string; channel: string } }

const mocks = vi.hoisted(() => ({
  logError: vi.fn(),
  canvasGet: vi.fn(),
  canvasUpdate: vi.fn(),
  agentMcpGetRequest: vi.fn(),
  agentMcpRespond: vi.fn(),
  listeners: [] as ((event: Requested) => void)[]
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: mocks.logError, warn: vi.fn() })
}))

vi.mock('@/services/notes-service', () => ({
  notesService: { get: vi.fn().mockResolvedValue({ id: 'n1', content: 'hello' }) }
}))

vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({}) }))

vi.mock('../../../generated/bindings', () => ({
  commands: {
    canvasGet: mocks.canvasGet,
    canvasUpdate: mocks.canvasUpdate,
    agentMcpGetRequest: mocks.agentMcpGetRequest,
    agentMcpRespond: mocks.agentMcpRespond
  },
  events: {
    canvasUpdatedEvent: { listen: () => Promise.resolve(() => undefined) },
    agentMcpRequestedEvent: () => ({
      listen: (handler: (event: Requested) => void) => {
        mocks.listeners.push(handler)
        return Promise.resolve(() => undefined)
      }
    })
  }
}))

// The real package is a lazy chunk loaded only by CanvasEditor; the handler imports it
// dynamically. Stub it so jsdom never pulls the Excalidraw bundle.
vi.mock('@excalidraw/excalidraw', () => ({
  FONT_FAMILY: {},
  ROUNDNESS: {},
  convertToExcalidrawElements: (skeletons: { customData: unknown }[]) =>
    skeletons.map((skeleton, index) => ({
      id: `new-${index}`,
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 260,
      height: 168,
      angle: 0,
      customData: skeleton.customData
    }))
}))

import { registerLiveCanvas, unregisterLiveCanvas } from '@/pages/canvas/canvas-live-registry'
import { answerCanvasWrite, useAgentMcpCanvasWriteResponder } from './canvas-write-handler'

const cardElement = (entityId: string, id = `rect-${entityId}`) => ({
  id,
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 260,
  height: 168,
  angle: 0,
  customData: { entityType: 'note', entityId }
})

const stored = (updatedAt: number, elements: unknown[] = []) => ({
  id: 'c1',
  title: null,
  folder: null,
  icon: null,
  ownerNoteId: null,
  createdAt: 1,
  updatedAt,
  scene: JSON.stringify({ type: 'excalidraw', elements }),
  sha256: `sha-${updatedAt}`
})

const addNote = { canvasId: 'c1', op: 'add', items: [{ entityType: 'note', entityId: 'n1' }] }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listeners.length = 0
  mocks.agentMcpRespond.mockResolvedValue(null)
  unregisterLiveCanvas('c1')
})

describe('answerCanvasWrite', () => {
  it('applies to the live editor when this window has the canvas open', async () => {
    const updateScene = vi.fn()
    const flush = vi.fn(async () => {})
    registerLiveCanvas('c1', { getElements: () => [], updateScene, flush, catchUp: vi.fn() })

    const result = await answerCanvasWrite(addNote)

    expect(updateScene).toHaveBeenCalledOnce()
    expect(flush).toHaveBeenCalledOnce()
    expect(mocks.canvasUpdate).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: true, path: 'live' })
  })

  it('reaches the canvas tab after an editing board of the same canvas unmounts', async () => {
    const tab = {
      getElements: () => [],
      updateScene: vi.fn(),
      flush: vi.fn(async () => {}),
      catchUp: vi.fn(async () => {})
    }
    const board = {
      getElements: () => [],
      updateScene: vi.fn(),
      flush: vi.fn(async () => {}),
      catchUp: vi.fn(async () => {})
    }
    registerLiveCanvas('c1', tab)
    registerLiveCanvas('c1', board)
    unregisterLiveCanvas('c1', board)

    const result = await answerCanvasWrite(addNote)

    expect(tab.updateScene).toHaveBeenCalledOnce()
    expect(board.updateScene).not.toHaveBeenCalled()
    expect(mocks.canvasUpdate).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: true, path: 'live' })

    // Every mount gone: the write goes to the file.
    unregisterLiveCanvas('c1', tab)
    mocks.canvasGet.mockResolvedValue(stored(42))
    mocks.canvasUpdate.mockResolvedValue({ id: 'c1', updatedAt: 43, tooLarge: false })
    await expect(answerCanvasWrite(addNote)).resolves.toMatchObject({ path: 'headless' })
  })

  it('falls back to the headless path, guarded by the read it changed', async () => {
    mocks.canvasGet.mockResolvedValue(stored(42))
    mocks.canvasUpdate.mockResolvedValue({ id: 'c1', updatedAt: 43, tooLarge: true })

    const result = await answerCanvasWrite(addNote)

    expect(mocks.canvasGet).toHaveBeenCalledTimes(1)
    expect(mocks.canvasUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', expectedUpdatedAt: 42, expectedSha256: 'sha-42' })
    )
    expect(result).toMatchObject({
      ok: true,
      path: 'headless',
      updatedAt: 43,
      tooLarge: true,
      applied: [{ entityType: 'note', entityId: 'n1' }]
    })
  })

  it('skips an entity already on the canvas instead of duplicating it', async () => {
    const updateScene = vi.fn()
    registerLiveCanvas('c1', {
      getElements: () => [cardElement('n1')] as never,
      updateScene,
      flush: vi.fn(async () => {}),
      catchUp: vi.fn(async () => {})
    })

    const result = await answerCanvasWrite(addNote)

    expect(updateScene).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      ok: true,
      applied: [],
      skipped: [{ ref: { entityType: 'note', entityId: 'n1' }, reason: 'already-on-canvas' }]
    })
  })

  it('removes a card and reports an absent one as not on the canvas', async () => {
    const updateScene = vi.fn()
    registerLiveCanvas('c1', {
      getElements: () => [cardElement('n1'), cardElement('n2')] as never,
      updateScene,
      flush: vi.fn(async () => {}),
      catchUp: vi.fn(async () => {})
    })

    const result = await answerCanvasWrite({
      canvasId: 'c1',
      op: 'remove',
      items: [
        { entityType: 'note', entityId: 'n1' },
        { entityType: 'note', entityId: 'ghost' }
      ]
    })

    expect(updateScene.mock.calls[0][0].map((e: { id: string }) => e.id)).toEqual(['rect-n2'])
    expect(result).toMatchObject({
      ok: true,
      applied: [{ entityId: 'n1' }],
      skipped: [{ ref: { entityId: 'ghost' }, reason: 'not-on-canvas' }]
    })
  })

  it('deletes an element by an edit and reports it', async () => {
    mocks.canvasGet.mockResolvedValue(stored(5, [cardElement('n1', 'box')]))
    mocks.canvasUpdate.mockResolvedValue({ id: 'c1', updatedAt: 6, tooLarge: false })

    const result = await answerCanvasWrite({
      canvasId: 'c1',
      op: 'edit',
      edits: [{ elementId: 'box', delete: true }]
    })

    expect(result).toMatchObject({ ok: true, elements: { deletedIds: ['box'], missingIds: [] } })
  })

  it('rejects a malformed request', async () => {
    const result = await answerCanvasWrite({ canvasId: '', op: 'add', items: [] })

    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } })
  })

  it('reports a canvas that is gone as an error response', async () => {
    mocks.canvasGet.mockResolvedValue(null)

    const result = await answerCanvasWrite(addNote)

    expect(result).toMatchObject({ ok: false, error: { code: 'CANVAS_WRITE_ERROR' } })
    expect(mocks.canvasUpdate).not.toHaveBeenCalled()
  })
})

describe('useAgentMcpCanvasWriteResponder', () => {
  it('answers the fetched request on the canvas write channel only', async () => {
    mocks.agentMcpGetRequest.mockResolvedValue({ canvasId: '', op: 'add', items: [] })

    renderHook(() => useAgentMcpCanvasWriteResponder())
    for (const handler of mocks.listeners) {
      handler({ payload: { requestId: 'other', channel: 'agent_mcp:get_current_note' } })
      handler({ payload: { requestId: 'r1', channel: 'agent_mcp:canvas_write' } })
    }

    await waitFor(() =>
      expect(mocks.agentMcpRespond).toHaveBeenCalledWith('r1', {
        ok: false,
        error: { code: 'VALIDATION', message: 'Invalid canvas write request.' }
      })
    )
    expect(mocks.agentMcpGetRequest).toHaveBeenCalledExactlyOnceWith('r1')
  })
})
