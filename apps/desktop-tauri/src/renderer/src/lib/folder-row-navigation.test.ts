import type { NoteWithProperties } from '@memry/contracts/folder-view-api'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { sidebarItemForRow } from './folder-row-navigation'

function row(overrides: Partial<NoteWithProperties> = {}): NoteWithProperties {
  return {
    id: 'row-1',
    path: 'notes/projects/plan.md',
    title: 'Plan',
    emoji: '📝',
    folder: '/',
    tags: ['work'],
    created: '2024-01-01T00:00:00.000Z',
    modified: '2024-01-02T00:00:00.000Z',
    wordCount: 10,
    properties: {},
    ...overrides
  }
}

describe('sidebarItemForRow', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens a task row on the Tasks page with the task open and no project', () => {
    const item = sidebarItemForRow(row({ id: 'task-7', kind: 'task', folder: 'Work' }))

    expect(item).toEqual({
      type: 'tasks',
      title: 'Tasks',
      icon: 'CheckSquare',
      path: '/tasks',
      viewState: { openTaskId: 'task-7', activeInternalTab: 'all', activeTab: 'all' }
    })
    expect(item.viewState).not.toHaveProperty('selectedProjectId')
  })

  it('opens an inbox row on the Inbox page focused on the item', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    expect(sidebarItemForRow(row({ id: 'inbox-3', kind: 'inbox' }))).toEqual({
      type: 'inbox',
      title: 'Inbox',
      icon: 'Inbox',
      path: '/inbox',
      viewState: { focusInboxItemId: 'inbox-3', focusedAt: 1_700_000_000_000 }
    })
  })

  it('gives two consecutive opens of the same inbox row distinct focus tokens', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const first = sidebarItemForRow(row({ id: 'inbox-3', kind: 'inbox' }))
    vi.advanceTimersByTime(1)
    const second = sidebarItemForRow(row({ id: 'inbox-3', kind: 'inbox' }))

    expect(first.viewState?.focusInboxItemId).toBe('inbox-3')
    expect(second.viewState?.focusInboxItemId).toBe('inbox-3')
    expect(second.viewState?.focusedAt).not.toBe(first.viewState?.focusedAt)
  })

  it('opens a note row as a note tab', () => {
    expect(sidebarItemForRow(row({ kind: 'note' }))).toEqual({
      type: 'note',
      path: 'notes/projects/plan.md',
      entityId: 'row-1',
      title: 'Plan',
      emoji: '📝'
    })
  })

  it('opens a row with no kind as a note tab', () => {
    expect(sidebarItemForRow(row({ emoji: null }))).toEqual({
      type: 'note',
      path: 'notes/projects/plan.md',
      entityId: 'row-1',
      title: 'Plan',
      emoji: null
    })
  })
})
