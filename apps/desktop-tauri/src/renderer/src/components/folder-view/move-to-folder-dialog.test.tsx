import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, getMockApi } from '@tests/utils/render'
import { installPortedApi, type PortedApiHost } from '@/lib/ported-api'
import { commands } from '../../../../generated/bindings'

import { AISettingsProvider } from '@/contexts/ai-settings-context'
import { MoveToFolderDialog } from './move-to-folder-dialog'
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
    const api = getMockApi() as any
    api.folderView = {
      getFolderSuggestions: vi.fn().mockResolvedValue({
        suggestions: [
          { path: 'Projects/memrynote', confidence: 0.92, reason: 'similar note' },
          { path: 'Archive', confidence: 0.75, reason: 'current folder skipped' }
        ]
      })
    }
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

  describe('without the not-ported shim', () => {
    const host = window as unknown as PortedApiHost
    let shimmed: unknown

    beforeEach(() => {
      shimmed = host.api
      const bare: PortedApiHost = {}
      installPortedApi(bare)
      host.api = bare.api
    })

    afterEach(() => {
      host.api = shimmed
      vi.restoreAllMocks()
    })

    it('shows the folders folder_view_get_folder_suggestions ranks', async () => {
      const suggest = vi.spyOn(commands, 'folderViewGetFolderSuggestions').mockResolvedValue({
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
  })

  it('does not request or render AI folder suggestions when AI is disabled', async () => {
    const api = getMockApi() as any
    api.settings.getAISettings.mockResolvedValue({ enabled: false })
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
    expect(api.folderView.getFolderSuggestions).not.toHaveBeenCalled()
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
})
