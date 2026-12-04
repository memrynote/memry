import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  homePagesService,
  onHomePageCreated,
  onHomePageDeleted,
  onHomePageUpdated
} from './home-pages-service'

const commands = vi.hoisted(() => ({
  homePagesUpdate: vi.fn(),
  homePagesDelete: vi.fn(),
  homePagesSetCover: vi.fn(),
  homePagesSetCoverFraming: vi.fn()
}))
const invokeBinary = vi.hoisted(() => vi.fn())
const events = vi.hoisted(() => ({
  homePageCreatedEvent: { listen: vi.fn() },
  homePageUpdatedEvent: { listen: vi.fn() },
  homePageDeletedEvent: { listen: vi.fn() },
  syncItemSyncedEvent: {
    listen: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
      pulled.add(handler)
      return () => pulled.delete(handler)
    })
  }
}))
// Every live listener of pulled pages.
const pulled = vi.hoisted(() => new Set<(event: { payload: unknown }) => void>())

vi.mock('../../../generated/bindings', () => ({ commands, events }))
vi.mock('../lib/ipc-binary', () => ({ invokeBinary }))

const page = { id: 'b1', name: 'Work', position: 0, widgets: [] }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('homePagesService', () => {
  it('answers a saved cover as Electron did', async () => {
    commands.homePagesSetCover.mockResolvedValue({ status: 'saved', page })

    const result = await homePagesService.setCover('b1', { kind: 'wash', id: 'sky' })

    expect(commands.homePagesSetCover).toHaveBeenCalledWith('b1', { kind: 'wash', id: 'sky' })
    expect(result).toEqual({ ok: true, page })
  })

  it('answers a refused cover with its reason', async () => {
    commands.homePagesSetCover.mockResolvedValue({ status: 'failed', reason: 'not-an-image' })

    const result = await homePagesService.setCover('b1', {
      kind: 'url',
      url: 'https://example.com/a.txt'
    })

    expect(result).toEqual({ ok: false, reason: 'not-an-image' })
  })

  it('sends an upload as raw bytes with the board id and file name', async () => {
    invokeBinary.mockResolvedValue({ status: 'saved', page })
    const data = new Uint8Array([1, 2, 3]).buffer

    const result = await homePagesService.setCover('b1', {
      kind: 'upload',
      filename: 'cover.png',
      data
    })

    expect(invokeBinary).toHaveBeenCalledWith(
      'home_pages_set_cover_upload',
      new Uint8Array([1, 2, 3]),
      { id: 'b1', filename: 'cover.png' }
    )
    expect(commands.homePagesSetCover).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: true, page })
  })

  it('reports whether a delete found the board', async () => {
    commands.homePagesDelete.mockResolvedValue(false)

    await expect(homePagesService.delete('gone')).resolves.toEqual({ success: false })
  })

  it('tells each board listener about the pulled boards of its operation', async () => {
    for (const event of [
      events.homePageCreatedEvent,
      events.homePageUpdatedEvent,
      events.homePageDeletedEvent
    ]) {
      event.listen.mockResolvedValue(() => undefined)
    }
    vi.useFakeTimers()
    try {
      const created = vi.fn()
      const updated = vi.fn()
      const deleted = vi.fn()
      const stops = [
        onHomePageCreated(created),
        onHomePageUpdated(updated),
        onHomePageDeleted(deleted)
      ]
      await vi.advanceTimersByTimeAsync(0)
      const items = [
        { itemId: 'b1', type: 'home_page', itemOperation: 'create' },
        { itemId: 'b2', type: 'home_page', itemOperation: 'update' },
        { itemId: 'b3', type: 'home_page', itemOperation: 'delete' },
        { itemId: 'tpl-1', type: 'template', itemOperation: 'update' }
      ]
      for (const handler of pulled) handler({ payload: { operation: 'pull', items } })
      await vi.advanceTimersByTimeAsync(150)

      expect(created.mock.calls).toEqual([[{ id: 'b1' }]])
      expect(updated.mock.calls).toEqual([[{ id: 'b2' }]])
      expect(deleted.mock.calls).toEqual([[{ id: 'b3' }]])
      for (const stop of stops) stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
