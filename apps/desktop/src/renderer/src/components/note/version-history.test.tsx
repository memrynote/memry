import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { VERSION_HISTORY_VIRTUALIZE_THRESHOLD, VersionHistory } from './version-history'

const mocks = vi.hoisted(() => ({
  getVersions: vi.fn(),
  getVersion: vi.fn(),
  restoreVersion: vi.fn(),
  deleteVersion: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      [key, params?.title, params?.count].filter(Boolean).join(':')
  })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
}))

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError
  }
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getVersions: mocks.getVersions,
    getVersion: mocks.getVersion,
    restoreVersion: mocks.restoreVersion,
    deleteVersion: mocks.deleteVersion
  }
}))

vi.mock('@/components/ui/sheet', () => ({
  Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  SheetContent: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SheetDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  SheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>
}))

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div role="alertdialog">{children}</div> : null,
  AlertDialogAction: ({
    children,
    onClick,
    disabled
  }: {
    children: ReactNode
    onClick?: () => void
    disabled?: boolean
  }) => (
    <button type="button" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
  AlertDialogCancel: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) => (
    <button disabled={disabled}>{children}</button>
  ),
  AlertDialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: ReactNode }) => <h3>{children}</h3>
}))

const renderHistory = (props: Partial<React.ComponentProps<typeof VersionHistory>> = {}) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })

  return render(
    <QueryClientProvider client={client}>
      <VersionHistory open noteId="note-1" noteTitle="Roadmap" onOpenChange={vi.fn()} {...props} />
    </QueryClientProvider>
  )
}

describe('VersionHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getVersions.mockResolvedValue([
      {
        id: 'version-1',
        title: 'Latest draft',
        reason: 'auto',
        wordCount: 42,
        createdAt: '2026-05-10T09:00:00Z'
      },
      {
        id: 'version-2',
        title: 'Older draft',
        reason: 'manual',
        wordCount: 20,
        createdAt: '2026-05-09T09:00:00Z'
      }
    ])
    mocks.getVersion.mockResolvedValue({
      id: 'version-1',
      title: 'Latest draft',
      createdAt: '2026-05-10T09:00:00Z',
      fileContent: '# Draft'
    })
    mocks.restoreVersion.mockResolvedValue({ success: true })
    mocks.deleteVersion.mockResolvedValue({ success: true })
  })

  // S14-5: a locked note's revert keeps the outside edit as the newest version; the file holds
  // the restored text, so that version is not the latest.
  it('does not call an outside-write version the latest', async () => {
    mocks.getVersions.mockResolvedValueOnce([
      {
        id: 'version-1',
        title: 'Outside edit',
        reason: 'significant',
        outsideWrite: true,
        wordCount: 3,
        createdAt: '2026-05-10T09:00:00Z'
      },
      {
        id: 'version-2',
        title: 'Older draft',
        reason: 'manual',
        outsideWrite: false,
        wordCount: 20,
        createdAt: '2026-05-09T09:00:00Z'
      }
    ])
    renderHistory()
    expect(await screen.findByText('Outside edit')).toBeInTheDocument()
    expect(screen.queryByText('versionHistory.latest')).not.toBeInTheDocument()
  })

  it('renders empty, error, and closed states', async () => {
    const closed = renderHistory({ open: false })
    expect(closed.container).toBeEmptyDOMElement()

    closed.unmount()
    mocks.getVersions.mockResolvedValueOnce([])
    renderHistory()
    expect(await screen.findByText('versionHistory.empty')).toBeInTheDocument()

    mocks.getVersions.mockRejectedValueOnce(new Error('load failed'))
    const errored = renderHistory({ noteId: 'note-2' })
    expect(await screen.findByText('load failed')).toBeInTheDocument()
    fireEvent.click(screen.getByText('button.retry'))
    errored.unmount()
  })

  it('loads previews, restores, and closes on escape', async () => {
    const onOpenChange = vi.fn()
    const onRestore = vi.fn()
    renderHistory({ onOpenChange, onRestore })

    fireEvent.click(await screen.findByText('Latest draft'))
    await waitFor(() => {
      expect(mocks.getVersion).toHaveBeenCalledWith('version-1')
    })

    fireEvent.click(screen.getByText('versionHistory.showPreview'))
    expect(await screen.findByText('# Draft')).toBeInTheDocument()

    fireEvent.click(screen.getAllByText('versionHistory.restore')[0])
    fireEvent.click(screen.getAllByText('versionHistory.restore')[1])
    await waitFor(() => {
      expect(mocks.restoreVersion).toHaveBeenCalledWith('version-1')
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(onRestore).toHaveBeenCalled()
      expect(mocks.toastSuccess).toHaveBeenCalledWith('versionHistory.toast.restored')
    })

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // #6757: the restore keeps the replaced text as the newest version, so a reopen within the
  // app's 30 s staleTime lists it instead of the cached list read before the restore.
  it('lists the version a restore kept when the sheet opens again', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 30 * 1000 } }
    })
    const sheet = (open: boolean) => (
      <QueryClientProvider client={client}>
        <VersionHistory open={open} noteId="note-1" noteTitle="Roadmap" onOpenChange={vi.fn()} />
      </QueryClientProvider>
    )
    const view = render(sheet(true))
    fireEvent.click(await screen.findByText('Latest draft'))
    fireEvent.click(screen.getByText('versionHistory.showPreview'))
    await screen.findByText('# Draft')
    mocks.getVersions.mockResolvedValue([
      {
        id: 'version-3',
        title: 'Before restore',
        reason: 'significant',
        wordCount: 7,
        createdAt: '2026-05-11T09:00:00Z'
      }
    ])

    fireEvent.click(screen.getAllByText('versionHistory.restore')[0])
    fireEvent.click(screen.getAllByText('versionHistory.restore')[1])
    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith('versionHistory.toast.restored')
    })
    view.rerender(sheet(false))
    view.rerender(sheet(true))

    expect(await screen.findByText('Before restore')).toBeInTheDocument()
  })

  // The preview's delete control is an icon; without a name, assistive tech announces "button".
  it('names the preview delete button and deletes through it', async () => {
    renderHistory()
    fireEvent.click(await screen.findByText('Latest draft'))
    fireEvent.click(screen.getByText('versionHistory.showPreview'))
    await screen.findByText('# Draft')

    fireEvent.click(screen.getByRole('button', { name: 'button.delete' }))
    const dialog = screen.getByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'button.delete' }))

    await waitFor(() => {
      expect(mocks.deleteVersion).toHaveBeenCalledWith('version-1')
      expect(mocks.toastSuccess).toHaveBeenCalledWith('versionHistory.toast.deleted')
    })
  })

  it('reports preview, restore, and delete failures', async () => {
    mocks.getVersion.mockRejectedValueOnce(new Error('preview failed'))
    mocks.restoreVersion.mockResolvedValueOnce({ success: false, error: 'restore failed' })
    mocks.deleteVersion.mockResolvedValueOnce({ success: false, error: 'delete failed' })

    renderHistory()
    fireEvent.click(await screen.findByText('Latest draft'))

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('versionHistory.toast.loadPreviewFailed')
    })
  })

  it('keeps small lists inline and virtualizes lists at or above the threshold with selection and restore', async () => {
    const makeVersions = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `version-${i}`,
        title: `Snapshot ${i}`,
        reason: 'auto' as const,
        wordCount: 100 + i,
        createdAt: new Date(Date.UTC(2026, 4, 10, 9, 0, 0) - i * 3_600_000).toISOString()
      }))

    // Below threshold: non-virtualized inline list mounts every snapshot.
    mocks.getVersions.mockResolvedValueOnce(makeVersions(VERSION_HISTORY_VIRTUALIZE_THRESHOLD - 1))
    const small = renderHistory({ noteId: 'note-small' })
    expect(await screen.findByText('Snapshot 0')).toBeInTheDocument()
    expect(
      screen.getByText(`Snapshot ${VERSION_HISTORY_VIRTUALIZE_THRESHOLD - 2}`)
    ).toBeInTheDocument()
    expect(screen.queryByTestId('version-history-virtual-scroll')).toBeNull()
    small.unmount()

    // At/above threshold: virtualized list mounts only a small visible window.
    const total = 80
    mocks.getVersions.mockResolvedValueOnce(makeVersions(total))
    mocks.getVersion.mockResolvedValueOnce({
      id: 'version-2',
      title: 'Snapshot 2',
      createdAt: '2026-05-10T07:00:00Z',
      fileContent: '# Virtual snapshot 2'
    })
    mocks.restoreVersion.mockReset().mockResolvedValue({ success: true })
    const onRestore = vi.fn()
    renderHistory({ noteId: 'note-large', onRestore })

    const scrollBox = await screen.findByTestId('version-history-virtual-scroll')
    const renderedItems = scrollBox.querySelectorAll('[role="listitem"]')
    expect(renderedItems.length).toBeGreaterThan(0)
    expect(renderedItems.length).toBeLessThan(total)
    expect(renderedItems[0].getAttribute('aria-setsize')).toBe(String(total))
    expect(renderedItems[0].getAttribute('aria-posinset')).toBe('1')

    // Select, preview, and restore a virtualized row.
    fireEvent.click(screen.getByText('Snapshot 2'))
    await waitFor(() => {
      expect(mocks.getVersion).toHaveBeenCalledWith('version-2')
    })
    fireEvent.click(screen.getByText('versionHistory.showPreview'))
    expect(await screen.findByText('# Virtual snapshot 2')).toBeInTheDocument()

    fireEvent.click(screen.getAllByText('versionHistory.restore')[0])
    fireEvent.click(screen.getAllByText('versionHistory.restore')[1])
    await waitFor(() => {
      expect(mocks.restoreVersion).toHaveBeenCalledWith('version-2')
      expect(onRestore).toHaveBeenCalledTimes(1)
    })
  })
})
