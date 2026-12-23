import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { events, type NoteUpdatedEvent } from '../../../generated/bindings'
import { useProperties } from './use-properties'

const service = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  merge: vi.fn(),
  rename: vi.fn()
}))

vi.mock('@/services/properties-service', () => ({ propertiesService: service }))

describe('useProperties', () => {
  const initialProperties = [
    { name: 'status', value: 'draft', type: 'text' },
    { name: 'priority', value: 2, type: 'number' }
  ]

  beforeEach(() => {
    service.get.mockResolvedValue(initialProperties)
    service.set.mockResolvedValue({ success: true })
    service.rename.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('loads properties and exposes a record', async () => {
    const { result } = renderHook(() => useProperties('note-1'))

    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(service.get).toHaveBeenCalledWith('note-1')
    expect(result.current.propertiesRecord).toEqual({ status: 'draft', priority: 2 })
  })

  it('refetches when another surface writes properties this hook does not hold', async () => {
    const update = (event: Omit<NoteUpdatedEvent, 'source'>) => {
      const [notify] = vi.mocked(events.noteUpdatedEvent.listen).mock.calls[0]
      notify({ event: 'note-updated-event', id: 1, payload: { ...event, source: 'internal' } })
    }

    const { result } = renderHook(() => useProperties('note-1'))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(service.get).toHaveBeenCalledTimes(1)

    // Echo of the hook's own state, another note, and a content-only update: no refetch.
    await act(async () => {
      update({
        id: 'note-1',
        changes: { properties: { status: 'draft', priority: 2 } }
      })
      update({ id: 'note-2', changes: { properties: { other: true } } })
      update({ id: 'note-1', changes: {} })
    })
    expect(service.get).toHaveBeenCalledTimes(1)

    const related = ['memry://note/note-b']
    service.get.mockResolvedValue([
      ...initialProperties,
      { name: 'related', value: related, type: 'relation' }
    ])
    await act(async () => {
      update({
        id: 'note-1',
        changes: { properties: { status: 'draft', priority: 2, related } }
      })
    })

    await waitFor(() => {
      expect(result.current.propertiesRecord).toEqual({ status: 'draft', priority: 2, related })
    })
  })

  it('updates, adds, removes, renames, reorders, and skips no-op paths', async () => {
    const { result } = renderHook(() => useProperties('note-1'))

    await waitFor(() => expect(result.current.isLoading).toBe(false))

    await act(async () => {
      await result.current.updateProperty('status', 'review')
    })
    // Each write carries the record it was made from.
    expect(service.set).toHaveBeenLastCalledWith(
      'note-1',
      { status: 'review', priority: 2 },
      { status: 'draft', priority: 2 }
    )

    await act(async () => {
      await result.current.addProperty('status', true)
    })
    expect(service.set).toHaveBeenLastCalledWith(
      'note-1',
      { status: 'review', priority: 2, 'status 2': true },
      { status: 'review', priority: 2 }
    )

    await act(async () => {
      await result.current.removeProperty('priority')
    })
    expect(service.set).toHaveBeenLastCalledWith(
      'note-1',
      { status: 'review', 'status 2': true },
      { status: 'review', priority: 2, 'status 2': true }
    )

    await act(async () => {
      await result.current.renameProperty('status 2', 'done')
    })
    expect(service.rename).toHaveBeenCalledWith('note-1', 'status 2', 'done')

    await act(async () => {
      await result.current.renameProperty('done', 'done')
      await result.current.reorderProperties(['done', 'status'])
    })
    expect(service.set).toHaveBeenLastCalledWith(
      'note-1',
      { done: true, status: 'review' },
      { status: 'review', done: true }
    )
    expect(service.rename).toHaveBeenCalledTimes(1)
  })

  it('rolls back from persistence errors', async () => {
    service.set.mockResolvedValueOnce({ success: false, error: 'write failed' })
    const { result } = renderHook(() => useProperties('note-1'))

    await waitFor(() => expect(result.current.isLoading).toBe(false))

    await expect(
      act(async () => {
        await result.current.updateProperty('status', 'broken')
      })
    ).rejects.toThrow('write failed')

    expect(service.get).toHaveBeenCalledTimes(2)
  })
})
