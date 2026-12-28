import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD, FolderSelector } from './folder-selector'
import type { Folder } from '@/types'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key.split('.').at(-1) ?? key
  })
}))

const folder = (id: string, path: string): Folder => ({
  id,
  name: path.split('/').pop() ?? path,
  path
})

const makeFolders = (count: number, prefix = 'Area'): Folder[] =>
  Array.from({ length: count }, (_, idx) => {
    const padded = String(idx).padStart(3, '0')
    return folder(`folder-${padded}`, `${prefix}/Folder ${padded}`)
  })

describe('FolderSelector', () => {
  it('selects suggested/recent/all folders and creates folders from search', () => {
    const onSelect = vi.fn()
    const folders = [folder('root', 'Notes'), folder('work', 'Work/Plans'), folder('life', 'Life')]

    render(
      <FolderSelector
        folders={folders}
        suggestedFolders={[
          {
            ...folder('suggested', 'Suggested/Launch'),
            aiConfidence: 0.87,
            aiReason: 'Similar launch notes'
          }
        ]}
        recentFolders={[folder('recent', 'Recent/Inbox')]}
        selectedFolder={folder('selected', 'Selected/Current')}
        onSelect={onSelect}
      />
    )

    expect(screen.getByText('Selected/Current')).toBeInTheDocument()
    expect(screen.getByText('87%')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Suggested/Launch'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'suggested' }))

    fireEvent.keyDown(screen.getByText('Recent/Inbox'), { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'recent' }))

    fireEvent.click(screen.getByRole('button', { name: /allFolders/ }))
    expect(screen.queryByTestId('folder-selector-virtual')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByText('Work/Plans'), { key: ' ' })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'work' }))

    fireEvent.change(screen.getByRole('textbox', { name: 'searchFolders2' }), {
      target: { value: 'Life' }
    })
    expect(screen.getAllByText('Life').length).toBeGreaterThanOrEqual(2)

    fireEvent.change(screen.getByRole('textbox', { name: 'searchFolders2' }), {
      target: { value: 'New/Folder' }
    })
    fireEvent.click(screen.getByText('New/Folder'))
    expect(onSelect).toHaveBeenCalledWith({
      id: 'New/Folder',
      name: 'Folder',
      path: 'New/Folder'
    })

    fireEvent.change(screen.getByRole('textbox', { name: 'searchFolders2' }), {
      target: { value: 'Keyboard/Folder' }
    })
    fireEvent.keyDown(screen.getByText('Keyboard/Folder'), { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith({
      id: 'Keyboard/Folder',
      name: 'Folder',
      path: 'Keyboard/Folder'
    })
  })

  it('renders empty sections and supports a selected search-created folder', () => {
    const onSelect = vi.fn()
    render(
      <FolderSelector
        folders={[]}
        suggestedFolders={[]}
        recentFolders={[]}
        selectedFolder={folder('Custom', 'Custom')}
        onSelect={onSelect}
      />
    )

    fireEvent.change(screen.getByRole('textbox', { name: 'searchFolders2' }), {
      target: { value: 'Custom' }
    })
    expect(screen.getAllByText('Custom').length).toBeGreaterThanOrEqual(2)
  })

  it('keeps rendering non-virtualized at or below the threshold', () => {
    const folders = makeFolders(FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD)
    render(
      <FolderSelector
        folders={folders}
        suggestedFolders={[]}
        recentFolders={[]}
        selectedFolder={null}
        onSelect={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /allFolders/ }))
    expect(screen.queryByTestId('folder-selector-virtual')).not.toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD)
  })

  it('virtualizes All Folders and search results above threshold, pins selected row, and supports keyboard nav', () => {
    const onSelect = vi.fn()
    const folders = makeFolders(200)
    const offscreenSelected = folders[150]

    const { container } = render(
      <FolderSelector
        folders={folders}
        suggestedFolders={[]}
        recentFolders={[]}
        selectedFolder={offscreenSelected}
        onSelect={onSelect}
      />
    )

    // Expand All Folders: DOM is capped well below 200, and off-screen selected item stays pinned.
    fireEvent.click(screen.getByRole('button', { name: /allFolders/ }))
    expect(screen.getByTestId('folder-selector-virtual')).toBeInTheDocument()
    const allOptions = screen.getAllByRole('option')
    expect(allOptions.length).toBeLessThan(40)
    const pinnedSelected = container.querySelector(`[data-folder-key="${offscreenSelected.id}"]`)
    expect(pinnedSelected).toHaveAttribute('aria-selected', 'true')

    // Arrow/End/Home navigation in All Folders focuses and selects off-screen items.
    const firstOption = container.querySelector<HTMLElement>('[data-folder-key="folder-000"]')
    expect(firstOption).not.toBeNull()
    firstOption!.focus()

    fireEvent.keyDown(firstOption!, { key: 'End' })
    const lastOption = container.querySelector<HTMLElement>('[data-folder-key="folder-199"]')
    expect(lastOption).not.toBeNull()
    expect(document.activeElement).toBe(lastOption)

    fireEvent.keyDown(lastOption!, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'folder-199' }))

    fireEvent.keyDown(lastOption!, { key: 'Home' })
    expect(document.activeElement).toBe(
      container.querySelector<HTMLElement>('[data-folder-key="folder-000"]')
    )

    // Searching across > 40 matches virtualizes search results, resets scrollTop, and keeps Create option reachable.
    const scrollEl = container.querySelector<HTMLElement>('.overflow-y-auto')
    expect(scrollEl).not.toBeNull()
    scrollEl!.scrollTop = 180

    const searchInput = screen.getByRole('textbox', { name: 'searchFolders2' })
    fireEvent.change(searchInput, { target: { value: 'Area' } })
    expect(scrollEl!.scrollTop).toBe(0)
    expect(screen.getByTestId('folder-selector-virtual')).toBeInTheDocument()
    const searchOptions = screen.getAllByRole('option')
    expect(searchOptions.length).toBeLessThan(45)

    // End in search mode focuses the "Create new folder" footer option; pressing End again stays on the footer.
    const firstSearchOption = container.querySelector<HTMLElement>('[data-folder-key="folder-000"]')
    expect(firstSearchOption).not.toBeNull()
    firstSearchOption!.focus()
    fireEvent.keyDown(firstSearchOption!, { key: 'End' })
    const footerOption = document.activeElement
    expect(footerOption?.textContent).toContain('Area')
    expect(footerOption?.hasAttribute('data-folder-key')).toBe(false)

    fireEvent.keyDown(footerOption!, { key: 'End' })
    expect(document.activeElement).toBe(footerOption)

    fireEvent.keyDown(footerOption!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(
      container.querySelector<HTMLElement>('[data-folder-key="folder-199"]')
    )

    // Narrowing below threshold exits virtual mode cleanly.
    fireEvent.change(searchInput, { target: { value: 'Folder 042' } })
    expect(screen.queryByTestId('folder-selector-virtual')).not.toBeInTheDocument()
    expect(screen.getByText('Area/Folder 042')).toBeInTheDocument()
  })

  it('does not steal focus on folders refresh and respects scrollMargin on Home navigation', () => {
    const folders = makeFolders(120)
    const suggested = [folder('sug-1', 'Suggested/Alpha')]
    const recent = [folder('rec-1', 'Recent/Beta')]

    const { container, rerender } = render(
      <FolderSelector
        folders={folders}
        suggestedFolders={suggested}
        recentFolders={recent}
        selectedFolder={null}
        onSelect={vi.fn()}
      />
    )

    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 280, configurable: true })
    const scrollToSpy = vi.fn()
    scroller.scrollTo = scrollToSpy
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 380,
      left: 0,
      right: 320,
      width: 320,
      height: 280,
      x: 0,
      y: 100,
      toJSON: () => ({})
    })

    fireEvent.click(screen.getByRole('button', { name: /allFolders/ }))
    const virtualContainer = screen.getByTestId('folder-selector-virtual')
    vi.spyOn(virtualContainer, 'getBoundingClientRect').mockReturnValue({
      top: 240,
      bottom: 520,
      left: 0,
      right: 320,
      width: 320,
      height: 280,
      x: 0,
      y: 240,
      toJSON: () => ({})
    })

    // Trigger scrollMargin measurement (140px offset below scroller top).
    rerender(
      <FolderSelector
        folders={[...folders, folder('folder-120', 'Area/Folder 120')]}
        suggestedFolders={suggested}
        recentFolders={recent}
        selectedFolder={null}
        onSelect={vi.fn()}
      />
    )

    const firstOption = container.querySelector<HTMLElement>('[data-folder-key="folder-000"]')!
    firstOption.focus()
    fireEvent.keyDown(firstOption, { key: 'End' })
    const lastOption = container.querySelector<HTMLElement>('[data-folder-key="folder-120"]')!
    expect(document.activeElement).toBe(lastOption)

    // Pressing Home scrolls to scrollMargin (140), not 0.
    scrollToSpy.mockClear()
    fireEvent.keyDown(lastOption, { key: 'Home' })
    expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 140 }))

    // Moving focus to the search input and refreshing folders must not steal focus back.
    const searchInput = screen.getByRole('textbox', { name: 'searchFolders2' })
    searchInput.focus()
    expect(document.activeElement).toBe(searchInput)

    rerender(
      <FolderSelector
        folders={[...folders]}
        suggestedFolders={suggested}
        recentFolders={recent}
        selectedFolder={null}
        onSelect={vi.fn()}
      />
    )
    expect(document.activeElement).toBe(searchInput)
  })
})
