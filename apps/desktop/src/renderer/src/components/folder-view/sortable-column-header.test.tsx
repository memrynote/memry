import { DndContext, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates
} from '@dnd-kit/sortable'
import type { NoteWithProperties } from '@memry/contracts/folder-view-api'
import { getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { SortableColumnHeader } from './sortable-column-header'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string, values?: { name?: string }) => `${key}:${values?.name ?? ''}` })
}))

const COLUMNS = [
  { id: 'title', displayName: 'Title' },
  { id: 'tags', displayName: 'Tags' }
]

function HeaderRow({
  onDragStart,
  onDragEnd
}: {
  onDragStart: (event: DragStartEvent) => void
  onDragEnd: (event: DragEndEvent) => void
}): React.JSX.Element {
  // oxlint-disable-next-line react/incompatible-library -- a real TanStack table builds the Header objects the component reads
  const table = useReactTable<NoteWithProperties>({
    data: [],
    columns: COLUMNS.map((column) => ({ id: column.id, header: column.displayName })),
    getCoreRowModel: getCoreRowModel()
  })
  const sensors = useSensors(
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <table>
        <thead>
          <tr>
            <SortableContext
              items={COLUMNS.map((column) => column.id)}
              strategy={horizontalListSortingStrategy}
            >
              {table.getHeaderGroups()[0].headers.map((header, i) => (
                <SortableColumnHeader key={header.id} header={header} columnConfig={COLUMNS[i]} />
              ))}
            </SortableContext>
          </tr>
        </thead>
      </table>
    </DndContext>
  )
}

describe('SortableColumnHeader', () => {
  it('picks a column up and drops it from the keyboard', async () => {
    const onDragStart = vi.fn()
    const onDragEnd = vi.fn()
    render(<HeaderRow onDragStart={onDragStart} onDragEnd={onDragEnd} />)
    const handle = screen.getByRole('button', {
      name: 'folderView.columnHeader.dragToReorder:Tags'
    })

    fireEvent.keyDown(handle, { key: ' ', code: 'Space' })
    expect(onDragStart).toHaveBeenCalledWith(
      expect.objectContaining({ active: expect.objectContaining({ id: 'tags' }) })
    )

    // The keyboard sensor listens for the drop key on the document once the drag has started.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' })
    expect(onDragEnd).toHaveBeenCalledWith(
      expect.objectContaining({ active: expect.objectContaining({ id: 'tags' }) })
    )
  })
})
