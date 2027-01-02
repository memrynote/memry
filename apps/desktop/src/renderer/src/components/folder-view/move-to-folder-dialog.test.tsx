import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@tests/utils/render'
import { commands } from '../../../../generated/bindings'

import { AISettingsProvider } from '@/contexts/ai-settings-context'
import { MoveToFolderDialog, MOVE_TO_FOLDER_VIRTUALIZE_THRESHOLD } from './move-to-folder-dialog'
import { notesService } from '@/services/notes-service'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const leaf = key.split('.').at(-1) || key
      const interpolated = Object.values(values ?? {})
      return interpolated.length > 0 ? `${leaf}:${interpolated.join(',')}` : leaf
    }
  })
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({
    children,
    onKeyDown
  }: {
    children: React.ReactNode
    onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>
  }) => (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-interactions -- test double mirrors the real widget ARIA role; test double for a dialog; key handler forwards the test hook
    <div role="dialog" onKeyDown={onKeyDown}>
      {children}
    </div>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/ui/scroll-area', () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getFolders: vi.fn(),
    createFolder: vi.fn()
  }
}))

describe('MoveToFolderDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(notesService.getFolders).mockResolvedValue([
      { path: 'Archive', icon: null },
      { path: 'Projects/memrynote', icon: null },
      { path: 'Writing', icon: null }
    ])
    vi.mocked(notesService.createFolder).mockResolvedValue({ success: true })
    vi.mocked(commands.folderViewGetFolderSuggestions).mockResolvedValue({
      suggestions: [
        { path: 'Projects/memrynote', confidence: 0.92, reason: 'similar note' },
        { path: 'Archive', confidence: 0.75, reason: 'current folder skipped' }
      ]
    })
  })

  it('renders suggestions and moves to a selected suggested folder', async () => {
    const user = userEvent.setup()
    const onMove = vi.fn()
    const onOpenChange = vi.fn()

    renderWithProviders(
      <MoveToFolderDialog
        open
        onOpenChange={onOpenChange}
        noteIds={['note-1']}
        currentFolder="Writing"
        noteTitle="Launch plan"
        onMove={onMove}
      />
    )

    expect(screen.getByRole('heading', { name: 'Move "Launch plan"' })).toBeInTheDocument()
    expect(await screen.findByText('Projects/memrynote')).toBeInTheDocument()
    expect(screen.getAllByText('bestMatch')).not.toHaveLength(0)
    expect(screen.getByRole('button', { name: /Writing/ })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /Projects\/memrynote/ }))

    expect(onMove).toHaveBeenCalledWith('Projects/memrynote')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows the folders folder_view_get_folder_suggestions ranks', async () => {
    const suggest = vi.mocked(commands.folderViewGetFolderSuggestions).mockResolvedValue({
      suggestions: [{ path: 'Archive', confidence: 0.92, reason: 'Similar to "Plan" in Archive' }]
    })

    renderWithProviders(
      <MoveToFolderDialog
        open
        onOpenChange={vi.fn()}
        noteIds={['note-1']}
        currentFolder="Writing"
        noteTitle="Launch plan"
        onMove={vi.fn()}
      />
    )

    expect(await screen.findByText('bestMatch')).toBeInTheDocument()
    expect(suggest).toHaveBeenCalledWith('note-1')
  })

  it.each([
    ['ARCHIVE', 'Archive', 'Archive'],
    ['Area/Sub', 'createFolderNamed:Area/Sub', 'Area/Sub']
  ])('moves to %s while folder suggestions are pending', async (query, button, destination) => {
    const user = userEvent.setup()
    const onMove = vi.fn()
    vi.mocked(commands.folderViewGetFolderSuggestions).mockReturnValue(
      Promise.withResolvers<never>().promise
    )

    renderWithProviders(
      <MoveToFolderDialog
        open
        onOpenChange={vi.fn()}
        noteIds={['note-1']}
        currentFolder="Writing"
        onMove={onMove}
      />
    )

    await user.type(screen.getByPlaceholderText('searchFolders'), query)
    await user.click(await screen.findByRole('button', { name: button }))
    expect(onMove).toHaveBeenCalledWith(destination)
  })

  it('does not request or render AI folder suggestions when AI is disabled', async () => {
    vi.mocked(commands.settingsGetAi).mockResolvedValue({
      enabled: false,
      imageEmbeddings: false,
      summarizeLongNotes: false,
      summarizeAgent: 'auto'
    })
    const onMove = vi.fn()

    renderWithProviders(
      <AISettingsProvider>
        <MoveToFolderDialog
          open
          onOpenChange={vi.fn()}
          noteIds={['note-1']}
          currentFolder="Writing"
          noteTitle="Launch plan"
          onMove={onMove}
        />
      </AISettingsProvider>
    )

    expect(await screen.findByText('Archive')).toBeInTheDocument()
    expect(commands.folderViewGetFolderSuggestions).not.toHaveBeenCalled()
    expect(screen.queryByText('bestMatch')).not.toBeInTheDocument()
  })

  it('searches folders, creates a new folder, and handles keyboard actions', async () => {
    const user = userEvent.setup()
    const onMove = vi.fn()
    const onOpenChange = vi.fn()

    renderWithProviders(
      <MoveToFolderDialog
        open
        onOpenChange={onOpenChange}
        noteIds={['n1', 'n2']}
        currentFolder=""
        onMove={onMove}
      />
    )

    expect(screen.getByRole('heading', { name: 'moveItems:2' })).toBeInTheDocument()

    await user.type(await screen.findByPlaceholderText('searchFolders'), 'Research/New')
    await user.click(screen.getByRole('button', { name: 'createFolderNamed:Research/New' }))

    await waitFor(() => expect(notesService.createFolder).toHaveBeenCalledWith('Research/New'))
    expect(onMove).toHaveBeenCalledWith('Research/New')
    expect(onOpenChange).toHaveBeenCalledWith(false)

    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('uses keyboard shortcuts for suggested folders and the footer move button', async () => {
    const user = userEvent.setup()
    const onMove = vi.fn()
    const onOpenChange = vi.fn()

    renderWithProviders(
      <MoveToFolderDialog
        open
        onOpenChange={onOpenChange}
        noteIds={['note-1']}
        currentFolder="Archive"
        onMove={onMove}
      />
    )

    await screen.findByText('Projects/memrynote')
    await user.keyboard('1')
    expect(onMove).toHaveBeenCalledWith('Projects/memrynote')

    onMove.mockClear()
    await user.click(screen.getByRole('button', { name: 'Move' }))
    expect(onMove).toHaveBeenCalledWith('Projects/memrynote')
  })

  it('virtualizes large folder lists, navigates off-screen via keyboard, and blocks moving to currentFolder', async () => {
    const user = userEvent.setup()
    const folders = Array.from({ length: 200 }, (_, i) => ({
      path: `Area-${String(i).padStart(3, '0')}`,
      icon: null
    }))
    vi.mocked(notesService.getFolders).mockResolvedValue(folders)
    vi.mocked(commands.folderViewGetFolderSuggestions).mockResolvedValue({ suggestions: [] })

    const onMove = vi.fn()
    const onOpenChange = vi.fn()

    renderWithProviders(
      <MoveToFolderDialog
        open
        onOpenChange={onOpenChange}
        noteIds={['note-1']}
        currentFolder=""
        onMove={onMove}
      />
    )

    const virtualList = await screen.findByTestId('move-to-folder-virtual-list')
    const mountedRows = virtualList.querySelectorAll('[data-index]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(MOVE_TO_FOLDER_VIRTUALIZE_THRESHOLD)
    expect(mountedRows[0].className).toContain('start-0')
    expect(mountedRows[0].className).toContain('end-0')

    // Index 0 is Notes (root) which matches currentFolder="": disabled, Enter must not move.
    const rootButton = screen.getByRole('button', { name: /Notes \(root\)/ })
    expect(rootButton).toBeDisabled()
    await user.keyboard('{Enter}')
    expect(onMove).not.toHaveBeenCalled()

    // ArrowUp wraps to the 200th folder (Area-199), mounts it, and Enter moves there.
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('button', { name: 'Area-199' })).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(onMove).toHaveBeenCalledWith('Area-199')
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Search filters down below threshold cleanly.
    onMove.mockClear()
    const search = screen.getByPlaceholderText('searchFolders')
    await user.type(search, 'Area-142')
    expect(screen.queryByTestId('move-to-folder-virtual-list')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Area-142/ }))
    expect(onMove).toHaveBeenCalledWith('Area-142')
  })
})
