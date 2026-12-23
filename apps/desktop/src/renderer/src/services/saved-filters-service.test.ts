import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  savedFiltersService,
  onSavedFilterCreated,
  onSavedFilterUpdated,
  onSavedFilterDeleted
} from './saved-filters-service'

const commands = vi.hoisted(() => ({
  savedFiltersList: vi.fn(),
  savedFiltersCreate: vi.fn(),
  savedFiltersUpdate: vi.fn(),
  savedFiltersDelete: vi.fn(),
  savedFiltersReorder: vi.fn()
}))
type Listener = (event: { payload: unknown }) => void
const listeners = vi.hoisted(() => new Map<string, Listener>())
const events = vi.hoisted(() => {
  const event = (name: string) => ({
    listen: vi.fn((handler: Listener) => {
      listeners.set(name, handler)
      return Promise.resolve(() => listeners.delete(name))
    })
  })
  return {
    savedFilterCreatedEvent: event('created'),
    savedFilterUpdatedEvent: event('updated'),
    savedFilterDeletedEvent: event('deleted')
  }
})

vi.mock('../../../generated/bindings', () => ({ commands, events }))

const config = {
  filters: {
    search: '',
    projectIds: [],
    priorities: [],
    tags: ['x'],
    dueDate: { type: 'any' as const },
    statusIds: [],
    completion: 'active' as const,
    repeatType: 'all' as const,
    hasTime: 'all' as const
  },
  starred: true
}
const view = {
  id: 'f1',
  name: 'Mine',
  config,
  expression: { match: 'all', rules: [] },
  position: 0,
  createdAt: '2026-01-01T00:00:00.000Z'
}
const filter = {
  id: 'f1',
  name: 'Mine',
  config,
  expression: { match: 'all', rules: [] },
  position: 0,
  createdAt: '2026-01-01T00:00:00.000Z'
}

beforeEach(() => {
  for (const command of Object.values(commands)) command.mockReset()
  listeners.clear()
})

describe('saved-filters-service', () => {
  it('answers list, create and update in the saved-filters channel shapes', async () => {
    commands.savedFiltersList.mockResolvedValue({ savedFilters: [view] })
    commands.savedFiltersCreate.mockResolvedValue({ success: true, savedFilter: view })
    commands.savedFiltersUpdate.mockResolvedValue({ success: true, savedFilter: view })

    expect(await savedFiltersService.list()).toEqual({ savedFilters: [filter] })
    expect(await savedFiltersService.create({ name: 'Mine', config })).toEqual({
      success: true,
      savedFilter: filter
    })
    expect(commands.savedFiltersCreate).toHaveBeenCalledWith({ name: 'Mine', config })
    expect(await savedFiltersService.update({ id: 'f1', name: 'Mine' })).toEqual({
      success: true,
      savedFilter: filter
    })
    expect(commands.savedFiltersUpdate).toHaveBeenCalledWith({ id: 'f1', name: 'Mine' })
  })

  it('keeps advanced rules on read, create and update, and a filter without rules reads null', async () => {
    const expression = {
      match: 'any' as const,
      rules: [{ field: 'priority' as const, op: 'any' as const, values: ['high' as const] }]
    }
    commands.savedFiltersList.mockResolvedValue({
      savedFilters: [
        { ...view, expression },
        { ...view, id: 'f2', expression: null }
      ]
    })
    commands.savedFiltersCreate.mockResolvedValue({
      success: true,
      savedFilter: { ...view, expression }
    })
    commands.savedFiltersUpdate.mockResolvedValue({ success: true, savedFilter: view })

    const { savedFilters } = await savedFiltersService.list()
    expect(savedFilters.map((f) => f.expression)).toEqual([expression, null])
    expect(
      (await savedFiltersService.create({ name: 'Mine', config, expression })).savedFilter
    ).toEqual({ ...filter, expression })
    expect(commands.savedFiltersCreate).toHaveBeenCalledWith({ name: 'Mine', config, expression })
    await savedFiltersService.update({ id: 'f1', expression: null, starred: false })
    expect(commands.savedFiltersUpdate).toHaveBeenCalledWith({
      id: 'f1',
      expression: null,
      starred: false
    })
  })

  it('keeps the not-found envelope and lets a rejection reject', async () => {
    const notFound = 'errors:savedFilter.notFound'
    commands.savedFiltersUpdate.mockResolvedValue({
      success: false,
      savedFilter: null,
      error: notFound
    })
    commands.savedFiltersDelete.mockResolvedValue({ success: false, error: notFound })
    commands.savedFiltersReorder.mockRejectedValue({ kind: 'invalid', code: 'invalid_input' })

    expect(await savedFiltersService.update({ id: 'gone', config })).toEqual({
      success: false,
      savedFilter: null,
      error: notFound
    })
    expect(commands.savedFiltersUpdate).toHaveBeenCalledWith({ id: 'gone', config })
    expect(await savedFiltersService.delete('gone')).toEqual({ success: false, error: notFound })
    expect(commands.savedFiltersDelete).toHaveBeenCalledWith('gone')
    await expect(savedFiltersService.reorder(['f1'], [])).rejects.toMatchObject({
      kind: 'invalid'
    })
    expect(commands.savedFiltersReorder).toHaveBeenCalledWith({ ids: ['f1'], positions: [] })
  })

  it('delivers the saved filter events with the filter until unsubscribed', async () => {
    const created = vi.fn()
    const updated = vi.fn()
    const deleted = vi.fn()
    const offCreated = onSavedFilterCreated(created)
    onSavedFilterUpdated(updated)
    onSavedFilterDeleted(deleted)

    listeners.get('created')?.({ payload: { savedFilter: view } })
    listeners.get('updated')?.({ payload: { id: 'f1', savedFilter: view } })
    listeners.get('deleted')?.({ payload: { id: 'f1' } })
    offCreated()
    listeners.get('created')?.({ payload: { savedFilter: view } })

    expect(created.mock.calls).toEqual([[{ savedFilter: filter }]])
    expect(updated).toHaveBeenCalledWith({ id: 'f1', savedFilter: filter })
    expect(deleted).toHaveBeenCalledWith({ id: 'f1' })
  })

  it('reports each saved filter subscription once its listener is live', async () => {
    const live = vi.fn()
    onSavedFilterCreated(vi.fn(), () => live('created'))
    onSavedFilterUpdated(vi.fn(), () => live('updated'))
    onSavedFilterDeleted(vi.fn(), () => live('deleted'))

    await vi.waitFor(() => expect(live).toHaveBeenCalledTimes(3))
    for (const name of ['created', 'updated', 'deleted']) expect(live).toHaveBeenCalledWith(name)
  })
})
