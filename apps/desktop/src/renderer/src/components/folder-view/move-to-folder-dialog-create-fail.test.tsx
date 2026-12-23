import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@tests/utils/render'

import { MoveToFolderDialog } from './move-to-folder-dialog'
import { notesService } from '@/services/notes-service'

const mocks = vi.hoisted(() => ({ toastError: vi.fn(), logError: vi.fn() }))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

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
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-interactions -- test double mirrors the real widget ARIA role; key handler forwards the test hook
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

async function createAndMove(name: string): Promise<{
  onMove: ReturnType<typeof vi.fn>
  onOpenChange: ReturnType<typeof vi.fn>
}> {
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

  const search = await screen.findByPlaceholderText('searchFolders')
  await user.type(search, name)
  // The create row sits after every listed folder; ArrowUp wraps to it from the first row.
  await user.keyboard('{ArrowUp}{Enter}')
  return { onMove, onOpenChange }
}

describe('MoveToFolderDialog create-and-move failure', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(notesService.getFolders).mockResolvedValue([{ path: 'Archive', icon: null }])
  })

  it('shows the create error and does not move when createFolder answers a failure', async () => {
    // The contract types only `success`; the ported service also answers the failure text.
    const failure = { success: false, error: 'Folder already exists' }
    vi.mocked(notesService.createFolder).mockResolvedValue(failure)

    const { onMove, onOpenChange } = await createAndMove('Research')

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Folder already exists'))
    expect(notesService.createFolder).toHaveBeenCalledWith('Research')
    expect(mocks.logError).toHaveBeenCalled()
    expect(onMove).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(screen.getByRole('button', { name: 'Move' })).toBeEnabled()
  })

  it('falls back to the generic create error when the failure carries no message', async () => {
    vi.mocked(notesService.createFolder).mockResolvedValue({ success: false })

    const { onMove } = await createAndMove('Research')

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('failedToCreateFolder'))
    expect(onMove).not.toHaveBeenCalled()
  })

  it('shows the create error when createFolder rejects', async () => {
    vi.mocked(notesService.createFolder).mockRejectedValue(new Error('disk full'))

    const { onMove, onOpenChange } = await createAndMove('Research')

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('disk full'))
    expect(mocks.logError).toHaveBeenCalled()
    expect(onMove).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})
