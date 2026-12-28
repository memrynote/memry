import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

import { LOCATION_PANEL_VIRTUALIZE_THRESHOLD, LocationPanel } from './location-panel'
import type { Task } from '@/data/task-model'
import type { TaskNoteIndex } from '@/lib/task-note-index'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteFoldersQuery: () => ({
    folders: [{ path: 'Work', icon: null, iconColor: null }]
  })
}))

function buildDataset(count: number): { tasks: Task[]; noteIndex: TaskNoteIndex } {
  const noteIndex: TaskNoteIndex = new Map()
  const tasks: Task[] = []
  for (let i = 0; i < count; i++) {
    const folderPath = `Area-${String(Math.floor(i / 5)).padStart(3, '0')}`
    const noteId = `note-${String(i).padStart(3, '0')}`
    noteIndex.set(noteId, {
      id: noteId,
      title: `Note ${String(i).padStart(3, '0')}`,
      folderPath,
      icon: null,
      iconColor: null,
      taskIds: [`task-${i}`]
    })
    tasks.push({
      id: `task-${i}`,
      parentId: null,
      sourceNoteId: noteId,
      linkedNoteIds: []
    } as unknown as Task)
  }
  return { tasks, noteIndex }
}

describe('LocationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders folders and notes inline below threshold with selection checkmarks and RTL padding', () => {
    const { tasks, noteIndex } = buildDataset(3)
    const onToggleFolder = vi.fn()
    const onToggleNote = vi.fn()

    render(
      <LocationPanel
        searchQuery=""
        onSearchChange={vi.fn()}
        selectedFolderPaths={['Area-000']}
        selectedNoteIds={['note-001']}
        onToggleFolder={onToggleFolder}
        onToggleNote={onToggleNote}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    expect(screen.queryByTestId('location-panel-virtual')).not.toBeInTheDocument()

    const folderBtn = screen.getByText('Area-000').closest('button')!
    expect(folderBtn).toHaveAttribute('aria-pressed', 'true')
    expect(folderBtn.style.paddingInlineStart).toBe('8px')
    fireEvent.click(folderBtn)
    expect(onToggleFolder).toHaveBeenCalledWith('Area-000')

    const noteBtn = screen.getByText('Note 001').closest('button')!
    expect(noteBtn).toHaveAttribute('aria-pressed', 'true')
    expect(noteBtn.style.paddingInlineStart).toBe('20px')
    fireEvent.click(noteBtn)
    expect(onToggleNote).toHaveBeenCalledWith('note-001')
  })

  it('shows empty state when noteIndex is loaded and no rows match', () => {
    const { tasks, noteIndex } = buildDataset(2)
    render(
      <LocationPanel
        searchQuery="no-match"
        onSearchChange={vi.fn()}
        selectedFolderPaths={[]}
        selectedNoteIds={[]}
        onToggleFolder={vi.fn()}
        onToggleNote={vi.fn()}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    expect(
      screen.getByText('phaseF.componentsTasksFiltersFilterPanelsLocationPanel.empty')
    ).toBeInTheDocument()
  })

  it('virtualizes at and above threshold, supports keyboard navigation, and resets scroll on search', async () => {
    const { tasks, noteIndex } = buildDataset(100) // 20 folders + 100 notes = 120 rows
    const onToggleNote = vi.fn()

    const { rerender } = render(
      <LocationPanel
        searchQuery=""
        onSearchChange={vi.fn()}
        selectedFolderPaths={['Area-000']}
        selectedNoteIds={['note-000']}
        onToggleFolder={vi.fn()}
        onToggleNote={onToggleNote}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    const virtualEl = screen.getByTestId('location-panel-virtual')
    expect(virtualEl).toBeInTheDocument()

    const rowButtons = virtualEl.querySelectorAll('button[data-location-key]')
    expect(rowButtons.length).toBeGreaterThan(0)
    expect(rowButtons.length).toBeLessThan(LOCATION_PANEL_VIRTUALIZE_THRESHOLD + 20)

    // Logical RTL positioning classes on virtual row wrapper
    const firstWrapper = virtualEl.firstElementChild as HTMLElement
    expect(firstWrapper.className).toContain('start-0')
    expect(firstWrapper.className).toContain('end-0')

    const firstBtn = rowButtons[0] as HTMLButtonElement
    expect(firstBtn).toHaveAttribute('data-location-key', 'folder:Area-000')

    // ArrowUp wraps to the final row (note-099 in Area-019)
    const scrollContainer = virtualEl.parentElement!
    firstBtn.focus()
    fireEvent.keyDown(scrollContainer, { key: 'ArrowUp' })
    await waitFor(() => {
      const focused = document.activeElement as HTMLElement
      expect(focused).toHaveAttribute('data-location-key', 'note:note-099')
    })

    // Narrow search query resets scrollTop, flattens depth to 0, and shows context subtitle
    scrollContainer.scrollTop = 480
    rerender(
      <LocationPanel
        searchQuery="Note 000"
        onSearchChange={vi.fn()}
        selectedFolderPaths={['Area-000']}
        selectedNoteIds={['note-000']}
        onToggleFolder={vi.fn()}
        onToggleNote={onToggleNote}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    expect(screen.queryByTestId('location-panel-virtual')).not.toBeInTheDocument()
    expect(scrollContainer.scrollTop).toBe(0)
    const matchedNoteBtn = screen.getByText('Note 000').closest('button')!
    expect(matchedNoteBtn.style.paddingInlineStart).toBe('8px')
    expect(screen.getByText('Area-000')).toBeInTheDocument()
  })

  it('remeasures virtualized row heights when isSearching flips ("" -> "Note" -> "") and unpins stale focused rows', async () => {
    const { tasks, noteIndex } = buildDataset(100) // 20 folders + 100 notes = 120 rows

    const { rerender } = render(
      <LocationPanel
        searchQuery=""
        onSearchChange={vi.fn()}
        selectedFolderPaths={[]}
        selectedNoteIds={[]}
        onToggleFolder={vi.fn()}
        onToggleNote={vi.fn()}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    const virtualEl = screen.getByTestId('location-panel-virtual')
    const scrollContainer = virtualEl.parentElement!
    // Unfiltered: 120 single-line rows (28px each) -> 3360px total
    expect(virtualEl.style.height).toBe('3360px')

    // Pin the final row via End before changing searchQuery while staying virtualized
    const firstBtn = virtualEl.querySelector<HTMLButtonElement>('button[data-location-key]')!
    firstBtn.focus()
    fireEvent.keyDown(scrollContainer, { key: 'End' })
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute('data-location-key', 'note:note-099')
    )

    // Flip isSearching false -> true while remaining virtualized (100 2-line rows, 42px each -> 4200px)
    rerender(
      <LocationPanel
        searchQuery="Note"
        onSearchChange={vi.fn()}
        selectedFolderPaths={[]}
        selectedNoteIds={[]}
        onToggleFolder={vi.fn()}
        onToggleNote={vi.fn()}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    expect(virtualEl.style.height).toBe('4200px')
    const secondSearchWrapper = virtualEl.querySelector<HTMLElement>('[data-index="1"]')!
    expect(secondSearchWrapper.style.transform).toBe('translateY(42px)')
    // Stale pinned row note:note-099 must be unpinned immediately on search change
    expect(virtualEl.querySelector('[data-location-key="note:note-099"]')).toBeNull()

    // Flip isSearching true -> false back to 120 single-line rows (28px each -> 3360px)
    rerender(
      <LocationPanel
        searchQuery=""
        onSearchChange={vi.fn()}
        selectedFolderPaths={[]}
        selectedNoteIds={[]}
        onToggleFolder={vi.fn()}
        onToggleNote={vi.fn()}
        onGoBack={vi.fn()}
        tasks={tasks}
        noteIndex={noteIndex}
      />
    )

    expect(virtualEl.style.height).toBe('3360px')
    const secondResetWrapper = virtualEl.querySelector<HTMLElement>('[data-index="1"]')!
    expect(secondResetWrapper.style.transform).toBe('translateY(28px)')
  })
})
