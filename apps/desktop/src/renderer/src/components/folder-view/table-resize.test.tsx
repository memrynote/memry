import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import type { ColumnConfig, NoteWithProperties } from '@memry/contracts/folder-view-api'
import { FolderTableView } from './folder-table-view'

vi.mock('@/hooks/use-container-width', () => ({ useContainerWidth: () => [796, null] }))
vi.mock('@/hooks/use-tab-scroll-restore', () => ({ useTabScrollRestore: () => undefined }))

function Table() {
  const [columns, setColumns] = useState<ColumnConfig[]>([
    { id: 'title' },
    { id: 'folder' },
    { id: 'tags' },
    { id: 'modified' }
  ])
  const notes: NoteWithProperties[] = [
    {
      id: 'a',
      title: 'Note',
      folder: 'Work',
      path: 'Work/Note.md',
      emoji: null,
      tags: [],
      created: '2026-01-01',
      modified: '2026-01-01',
      wordCount: 0,
      properties: {}
    }
  ]
  return <FolderTableView notes={notes} columns={columns} onColumnsChange={setColumns} />
}

it('keeps an explicit folder width even when it matches the original default', () => {
  render(<Table />)
  const header = screen.getByRole('columnheader', { name: /folder/i })
  expect(header).toHaveStyle({ width: '130px' })
  fireEvent.keyDown(within(header).getByRole('separator'), { key: 'ArrowLeft' })
  expect(header).toHaveStyle({ width: '120px' })
})
