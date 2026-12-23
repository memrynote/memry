import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { DndContext } from '@dnd-kit/core'
import { SortableContext } from '@dnd-kit/sortable'
import { SortableProjectItem } from './sortable-project-item'
import { MEMRY_NOTE_DRAG_MIME } from '@/lib/drag-mime'
import { SidebarProvider } from '@/components/ui/sidebar'
import type { Project } from '@/data/tasks-data'

const mocks = vi.hoisted(() => ({
  getFile: vi.fn(),
  linkProjectItem: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

// The row-level middle-click / preference hooks reach useTabActions, which
// these renders have no TabProvider for — stub the whole open-target module.
vi.mock('@/hooks/use-open-target', () => ({
  useOpenTarget: () => ({ openInNewTab: vi.fn(), openToTheSide: vi.fn() }),
  useOpenPage: () => ({ openPage: vi.fn(), reuseActiveTab: false })
}))

vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }))
vi.mock('@/services/notes-service', () => ({ notesService: { getFile: mocks.getFile } }))
vi.mock('@/services/tasks-service', () => ({
  tasksService: { linkProjectItem: mocks.linkProjectItem }
}))

const project = { id: 'p1', name: 'Launch', color: '#f00', taskCount: 0 } as unknown as Project

const renderItem = (overrides: Partial<React.ComponentProps<typeof SortableProjectItem>> = {}) =>
  render(
    <SidebarProvider>
      <DndContext>
        <SortableContext items={['p1']}>
          <ul>
            <SortableProjectItem
              project={project}
              isActive={false}
              onClick={vi.fn()}
              onEdit={vi.fn()}
              onArchive={vi.fn()}
              onDelete={vi.fn()}
              {...overrides}
            />
          </ul>
        </SortableContext>
      </DndContext>
    </SidebarProvider>
  )

const noteDataTransfer = (id: string) => ({
  types: [MEMRY_NOTE_DRAG_MIME],
  getData: (type: string) => (type === MEMRY_NOTE_DRAG_MIME ? id : ''),
  dropEffect: 'none'
})

describe('SortableProjectItem label', () => {
  it('#then stretches the faded label so short names are not masked', () => {
    renderItem()

    const label = screen.getByText('Launch')
    expect(label.className).toContain('sidebar-label-fade')
    // Without flex-1 the span shrink-wraps the text and the fade mask lands on
    // the last characters of every name, however short.
    expect(label.className).toContain('flex-1')
  })

  it('#then uses the notes tree typography', () => {
    renderItem()

    const label = screen.getByText('Launch')
    expect(label.className).toContain('text-[13px]')
    expect(label.className).toContain('font-medium')
  })
})

describe('SortableProjectItem drop-to-link', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.linkProjectItem.mockResolvedValue({ success: true })
  })

  it('#then links a dropped markdown note as a note', async () => {
    mocks.getFile.mockResolvedValue(null)
    renderItem()

    fireEvent.drop(screen.getByText('Launch').closest('li')!, {
      dataTransfer: noteDataTransfer('n1')
    })

    await waitFor(() =>
      expect(mocks.linkProjectItem).toHaveBeenCalledWith({
        projectId: 'p1',
        itemType: 'note',
        itemId: 'n1'
      })
    )
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('#then links a dropped file as a file', async () => {
    mocks.getFile.mockResolvedValue({ id: 'f1' })
    renderItem()

    fireEvent.drop(screen.getByText('Launch').closest('li')!, {
      dataTransfer: noteDataTransfer('f1')
    })

    await waitFor(() =>
      expect(mocks.linkProjectItem).toHaveBeenCalledWith({
        projectId: 'p1',
        itemType: 'file',
        itemId: 'f1'
      })
    )
  })
})

describe('SortableProjectItem inline rename', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('starts inline rename on F2 and commits trimmed name on Enter', async () => {
    const onRename = vi.fn()
    renderItem({ onRename })

    const button = screen.getByRole('button', { name: 'Launch' })
    button.focus()
    fireEvent.keyDown(button, { key: 'F2' })

    const input = screen.getByRole('textbox', { name: 'Rename' })
    expect(input).toHaveValue('Launch')

    fireEvent.change(input, { target: { value: '  Roadmap  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(onRename).toHaveBeenCalledWith('p1', 'Roadmap'))
    expect(onRename).toHaveBeenCalledTimes(1)
  })

  it('cancels on Escape without calling onRename and restores focus to the button', async () => {
    const onRename = vi.fn()
    renderItem({ onRename })

    const button = screen.getByRole('button', { name: 'Launch' })
    button.focus()
    fireEvent.keyDown(button, { key: 'F2' })

    const input = screen.getByRole('textbox', { name: 'Rename' })
    fireEvent.change(input, { target: { value: 'Changed' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Rename' })).not.toBeInTheDocument()
    )
    expect(onRename).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Launch' })).toHaveFocus())
  })

  it('commits on blur when changed', async () => {
    const onRename = vi.fn()
    renderItem({ onRename })

    fireEvent.keyDown(screen.getByRole('button', { name: 'Launch' }), { key: 'F2' })
    const input = screen.getByRole('textbox', { name: 'Rename' })
    fireEvent.change(input, { target: { value: 'Q3 Plan' } })
    fireEvent.blur(input)

    await waitFor(() => expect(onRename).toHaveBeenCalledWith('p1', 'Q3 Plan'))
  })

  it('ignores modified F2 and F2 while context menu is open', async () => {
    const onRename = vi.fn()
    renderItem({ onRename })

    const button = screen.getByRole('button', { name: 'Launch' })
    fireEvent.keyDown(button, { key: 'F2', metaKey: true })
    fireEvent.keyDown(button, { key: 'F2', ctrlKey: true })
    fireEvent.keyDown(button, { key: 'F2', shiftKey: true })
    fireEvent.keyDown(button, { key: 'F2', altKey: true })
    expect(screen.queryByRole('textbox', { name: 'Rename' })).not.toBeInTheDocument()

    fireEvent.contextMenu(button)
    await screen.findByRole('menuitem', { name: 'Rename' })

    fireEvent.keyDown(button, { key: 'F2' })
    expect(screen.queryByRole('textbox', { name: 'Rename' })).not.toBeInTheDocument()
  })

  it('starts inline rename from context menu and disables drag + hides row chrome while renaming', async () => {
    const onRename = vi.fn()
    renderItem({
      project: { ...project, taskCount: 5 },
      onRename
    })

    const item = screen.getByText('Launch').closest('li')!
    expect(item).toHaveAttribute('aria-disabled', 'false')
    expect(screen.getByText('5')).toBeInTheDocument()

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Launch' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))

    expect(screen.getByRole('textbox', { name: 'Rename' })).toHaveValue('Launch')
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByText('5')).not.toBeInTheDocument()
  })
})
