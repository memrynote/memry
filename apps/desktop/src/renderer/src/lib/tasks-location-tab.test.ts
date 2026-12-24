import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  SHOW_TASKS_LOCATION_KEY,
  parseShowTasksLocation,
  tasksTabForLocation
} from './tasks-location-tab'

describe('parseShowTasksLocation', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'Projects/Work'],
    ['a number', 42],
    [
      'folderPaths with a non-string member',
      { folderPaths: ['a', 1], noteIds: [], requestedAt: 1 }
    ],
    ['noteIds with a non-string member', { folderPaths: [], noteIds: [null], requestedAt: 1 }],
    ['folderPaths not an array', { folderPaths: 'a', noteIds: [], requestedAt: 1 }],
    ['missing noteIds', { folderPaths: ['a'], requestedAt: 1 }],
    ['missing requestedAt', { folderPaths: ['a'], noteIds: [] }],
    ['non-number requestedAt', { folderPaths: ['a'], noteIds: [], requestedAt: '1' }],
    ['both lists empty', { folderPaths: [], noteIds: [], requestedAt: 1 }]
  ])('rejects %s', (_label, raw) => {
    expect(parseShowTasksLocation(raw)).toBeNull()
  })

  it('accepts a folder-only request', () => {
    expect(parseShowTasksLocation({ folderPaths: ['Work'], noteIds: [], requestedAt: 7 })).toEqual({
      folderPaths: ['Work'],
      noteIds: [],
      requestedAt: 7
    })
  })

  it('accepts a note-only request', () => {
    expect(parseShowTasksLocation({ folderPaths: [], noteIds: ['n1'], requestedAt: 7 })).toEqual({
      folderPaths: [],
      noteIds: ['n1'],
      requestedAt: 7
    })
  })
})

describe('tasksTabForLocation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // The tab's viewState is persisted as JSON and read back by the Tasks page.
  const readBack = (viewState: Record<string, unknown> | undefined) =>
    JSON.parse(JSON.stringify(viewState)) as Record<string, unknown>

  it('opens an unscoped Tasks view with a fresh folder request that survives persistence', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const tab = tasksTabForLocation({ folderPath: 'Projects/Work' }, 'Tasks')
    const viewState = readBack(tab.viewState)

    expect(tab).toMatchObject({ type: 'tasks', path: '/tasks', title: 'Tasks' })
    expect(viewState).toMatchObject({
      selectedProjectId: null,
      activeInternalTab: 'all',
      activeTab: 'all'
    })
    expect(parseShowTasksLocation(viewState[SHOW_TASKS_LOCATION_KEY])).toEqual({
      folderPaths: ['Projects/Work'],
      noteIds: [],
      requestedAt: 1_700_000_000_000
    })
  })

  it('carries a note request through persistence with a new nonce per call', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const first = tasksTabForLocation({ noteId: 'note-1' }, 'Tasks')
    vi.setSystemTime(2_000)
    const second = tasksTabForLocation({ noteId: 'note-1' }, 'Tasks')

    expect(parseShowTasksLocation(readBack(first.viewState)[SHOW_TASKS_LOCATION_KEY])).toEqual({
      folderPaths: [],
      noteIds: ['note-1'],
      requestedAt: 1_000
    })
    expect(
      parseShowTasksLocation(readBack(second.viewState)[SHOW_TASKS_LOCATION_KEY])?.requestedAt
    ).toBe(2_000)
  })
})
