import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolderTableView } from './folder-table-view'
import { GroupedTable } from './grouped-table'

const scrollToIndex = vi.hoisted(() => vi.fn())

vi.mock('@/hooks/use-property-options', () => ({
  usePropertyOptions: () => ({ options: [], categories: {}, statusOptions: [] })
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 40,
        size: 40
      })),
    getTotalSize: () => count * 40,
    measureElement: vi.fn(),
    scrollToIndex
  })
}))

const notes = [
  {
    id: 'note-1',
    title: 'Alpha',
    emoji: null,
    folder: 'Work',
    tags: [],
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-02T00:00:00.000Z',
    wordCount: 1,
    properties: { status: 'Open' }
  },
  {
    id: 'note-2',
    title: 'Beta',
    emoji: null,
    folder: 'Work',
    tags: [],
    created: '2026-01-03T00:00:00.000Z',
    modified: '2026-01-04T00:00:00.000Z',
    wordCount: 1,
    properties: { status: 'Done' }
  }
] as any[]

const columns = [{ id: 'title', displayName: 'Title', width: 220 }] as any[]

const tables = [
  {
    name: 'FolderTableView',
    grid: 'notesTable',
    renderTable: () => render(<FolderTableView notes={notes} columns={columns} />)
  },
  {
    name: 'GroupedTable',
    grid: 'groupedNotesTable',
    renderTable: () =>
      render(
        <GroupedTable
          notes={notes}
          columns={columns}
          groupBy={{ property: 'status', showSummary: false } as any}
        />
      )
  }
]

afterEach(() => {
  scrollToIndex.mockClear()
  document.documentElement.removeAttribute('data-reduce-motion')
})

describe.each(tables)('$name keyboard row navigation scroll', ({ grid, renderTable }) => {
  it('jumps instead of smooth-scrolling under the Reduce motion setting', () => {
    document.documentElement.setAttribute('data-reduce-motion', 'on')
    renderTable()

    fireEvent.keyDown(screen.getByRole('grid', { name: grid }), { key: 'ArrowDown' })

    expect(scrollToIndex).toHaveBeenCalledWith(expect.any(Number), {
      align: 'auto',
      behavior: 'auto'
    })
  })

  it('scrolls smoothly when motion is not reduced', () => {
    renderTable()

    fireEvent.keyDown(screen.getByRole('grid', { name: grid }), { key: 'ArrowDown' })

    expect(scrollToIndex).toHaveBeenCalledWith(expect.any(Number), {
      align: 'auto',
      behavior: 'smooth'
    })
  })
})
