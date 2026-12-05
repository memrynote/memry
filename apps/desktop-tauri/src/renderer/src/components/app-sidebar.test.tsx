import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { forwardRef, useEffect, useImperativeHandle, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

import { DndContext } from '@dnd-kit/core'

import { useAppCommands } from '@/commands'
import { AppSidebar } from './app-sidebar'

const mocks = vi.hoisted(() => ({
  setSelectedFolder: vi.fn(),
  openSidebarItem: vi.fn(),
  isActiveItem: vi.fn(() => false),
  openTab: vi.fn(),
  openSettings: vi.fn(),
  newNote: vi.fn(),
  createCanvas: vi.fn(),
  importFiles: vi.fn(),
  notesTreeExpandAll: vi.fn(),
  notesTreeCollapseAll: vi.fn(),
  notesTreeCreateNote: vi.fn(),
  notesTreeCreateFolder: vi.fn(),
  canvasTreeCreateFolder: vi.fn(),
  fileDrop: {
    onDrop: null as
      | ((dropped: { files: File[] }, targetFolder: string) => Promise<void> | void)
      | null
  },
  // Keyless calls collapse to the last key segment; interpolated ones append
  // their values so a test can prove the caller passed them through.
  translate: (key: string, values?: Record<string, unknown>): string => {
    const label = key.split('.').at(-1) ?? key
    return values ? `${label}:${JSON.stringify(values)}` : label
  },
  authState: { status: 'unauthenticated' },
  inboxItems: [
    { id: 'inbox-1', type: 'note' },
    { id: 'reminder-1', type: 'reminder', viewedAt: null },
    { id: 'reminder-2', type: 'reminder', viewedAt: '2026-01-01T00:00:00Z' }
  ]
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: mocks.translate })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => mocks.translate })
}))

vi.mock('@/components/onboarding/use-first-run-tour', () => ({
  useFirstRunTour: () => {}
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn()
  }
}))

vi.mock('@/components/vault-switcher', () => ({
  VaultSwitcher: () => <div>Vault switcher</div>
}))

vi.mock('@/components/ui/sidebar', () => ({
  Sidebar: ({ children }: { children: ReactNode }) => <aside>{children}</aside>,
  SidebarContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarFooter: ({ children }: { children: ReactNode }) => <footer>{children}</footer>,
  SidebarHeader: ({ children }: { children?: ReactNode }) => <header>{children}</header>,
  SidebarRail: () => <div data-testid="sidebar-rail" />,
  useSidebar: () => ({ state: 'expanded' })
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('@/components/sidebar/app-rail', () => ({
  AppRail: ({
    items,
    onNavClick,
    inboxCount,
    todayTasksCount,
    dock
  }: {
    items: Array<{ title: string; page: string }>
    onNavClick: (page: never) => (event: React.MouseEvent) => void
    inboxCount: number
    todayTasksCount: number
    dock: ReactNode
  }) => (
    <nav>
      <span>Inbox count {inboxCount}</span>
      <span>Today count {todayTasksCount}</span>
      {items.map((item) => (
        <button key={item.page} type="button" onClick={onNavClick(item.page as never)}>
          {item.title}
        </button>
      ))}
      {dock}
    </nav>
  )
}))

vi.mock('@/components/sidebar-section', () => ({
  expandSidebarSection: vi.fn(),
  SidebarSection: ({
    label,
    actions,
    children,
    totalCount
  }: {
    label: string
    actions?: ReactNode
    children: ReactNode
    totalCount?: number
  }) => (
    <section>
      <h2>{label}</h2>
      {totalCount !== undefined && <span>{`${label} total ${totalCount}`}</span>}
      {actions}
      {children}
    </section>
  )
}))

vi.mock('@/components/notes-tree', () => ({
  NotesTree: forwardRef(
    (
      {
        onTargetFolderChange
      }: {
        onTargetFolderChange: (folder: string) => void
      },
      ref
    ) => {
      useImperativeHandle(ref, () => ({
        expandAll: mocks.notesTreeExpandAll,
        collapseAll: mocks.notesTreeCollapseAll,
        createNote: mocks.notesTreeCreateNote,
        createFolder: mocks.notesTreeCreateFolder
      }))
      useEffect(() => {
        onTargetFolderChange('Projects')
      }, [onTargetFolderChange])
      return <div>Notes tree</div>
    }
  )
}))

// Heavy child, and the only one that subscribes to canvas IPC events. The
// spatialCanvas flag defaults on, so this tree now mounts in every sidebar
// test; its own behavior is covered by canvas-tree.test.tsx. The stub reports a
// count and a target folder so the sidebar's half of that contract is testable.
vi.mock('@/components/sidebar/canvas-tree/canvas-tree', () => ({
  CanvasTree: forwardRef<
    { createFolder: () => void },
    {
      onCountChange?: (count: number) => void
      onTargetFolderChange?: (folder: string | null) => void
    }
  >(function CanvasTree({ onCountChange, onTargetFolderChange }, ref) {
    useImperativeHandle(ref, () => ({ createFolder: mocks.canvasTreeCreateFolder }))
    useEffect(() => {
      onCountChange?.(3)
      onTargetFolderChange?.('Work')
    }, [onCountChange, onTargetFolderChange])
    return <div>Canvas tree</div>
  })
}))

vi.mock('@/services/canvas-service', () => ({
  canvasService: { create: mocks.createCanvas }
}))

vi.mock('@/components/sidebar/sidebar-tag-list', () => ({
  SidebarTagList: ({ onActionsReady }: { onActionsReady: (node: ReactNode) => void }) => {
    useEffect(() => {
      onActionsReady(<button type="button">Tag action</button>)
    }, [onActionsReady])
    return (
      <button
        type="button"
        onClick={() =>
          mocks.openSidebarItem({
            type: 'tag',
            title: 'work',
            path: '/tags/work',
            entityId: 'work',
            color: '#2563eb'
          })
        }
      >
        Tag work
      </button>
    )
  }
}))

vi.mock('@/components/sidebar/sidebar-bookmark-list', () => ({
  SidebarBookmarkList: () => <div>Bookmark list</div>
}))

vi.mock('@/components/sidebar/sidebar-drill-down-container', () => ({
  SidebarDrillDownContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/sidebar/sidebar-update-row', () => ({
  SidebarUpdateRow: () => null
}))

vi.mock('@/components/sidebar/sidebar-feedback-button', () => ({
  SidebarFeedbackButton: () => null
}))

vi.mock('@/contexts/selected-folder-context', () => ({
  useSelectedFolder: () => ({ setSelectedFolder: mocks.setSelectedFolder })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({
    settings: { createInSelectedFolder: true, openPagesInNewTab: true }
  })
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({
    openSidebarItem: mocks.openSidebarItem,
    isActiveItem: mocks.isActiveItem
  })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    state: {
      tabGroups: { 'pane-1': { id: 'pane-1', tabs: [], activeTabId: null } },
      layout: { type: 'leaf', tabGroupId: 'pane-1' },
      activeGroupId: 'pane-1'
    }
  }),
  useTabActions: () => ({ openTab: mocks.openTab })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ open: mocks.openSettings })
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    importFiles: mocks.importFiles
  }
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: mocks.authState })
}))

vi.mock('@/components/sync/sync-status', () => ({
  SyncStatus: ({ onOpenSettings }: { onOpenSettings: () => void }) => (
    <button type="button" onClick={onOpenSettings}>
      Sync status
    </button>
  )
}))

vi.mock('@/hooks/use-inbox', () => ({
  useInboxList: () => ({ items: mocks.inboxItems })
}))

// A drop has no path: the real helper stages each file in the shell and hands the import the copies.
vi.mock('@/lib/drop-stage', () => ({
  dropErrorMessage: (error: Error) => error.message,
  droppedNames: (dropped: { files: File[] }) => dropped.files.map((file) => file.name),
  withStagedFiles: (dropped: { files: File[] }, run: (paths: string[]) => Promise<unknown>) =>
    run(dropped.files.map((file) => `/staged/${file.name}`))
}))

vi.mock('@/hooks/use-file-drop', () => ({
  FILE_DROP_FOLDER_ATTR: 'data-file-drop-folder',
  useFileDrop: (options: {
    onDrop: (dropped: { files: File[] }, targetFolder: string) => Promise<void> | void
  }) => {
    mocks.fileDrop.onDrop = options.onDrop
    return { isDraggingFiles: false, dropFolder: null, dropHandlers: {} }
  }
}))

// Minimal stateful Picker mock: the real Radix Popover does not open on click in
// jsdom. Content is gated on a trigger click so the create-menu items only exist
// after the chevron is clicked (avoids colliding with other tests that query
// buttons like "newNote").
vi.mock('@/components/ui/picker', async () => {
  const React = await import('react')
  const PickerCtx = React.createContext<{ open: boolean; toggle: () => void }>({
    open: false,
    toggle: () => {}
  })
  const Picker = ({ children }: { children: ReactNode }) => {
    const [open, setOpen] = React.useState(false)
    return (
      <PickerCtx.Provider
        // oxlint-disable-next-line react/jsx-no-constructed-context-values -- value is constructed once for this static test provider
        value={{
          open,
          toggle: () => setOpen((value) => !value)
        }}
      >
        {children}
      </PickerCtx.Provider>
    )
  }
  Picker.Trigger = ({
    children,
    'data-testid': testId
  }: {
    children: ReactNode
    'data-testid'?: string
  }) => {
    const { toggle } = React.useContext(PickerCtx)
    return (
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- test stub wrapper
      <span data-testid={testId} onClick={toggle}>
        {children}
      </span>
    )
  }
  Picker.Content = ({ children }: { children: ReactNode }) => {
    const { open } = React.useContext(PickerCtx)
    return open ? <div>{children}</div> : null
  }
  Picker.List = ({ children }: { children: ReactNode }) => <div>{children}</div>
  Picker.Separator = () => <hr />
  Picker.Item = ({
    label,
    onClick,
    checked,
    'data-testid': testId
  }: {
    label: string
    onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
    checked?: boolean
    'data-testid'?: string
  }) => (
    <button type="button" data-testid={testId} aria-pressed={checked} onClick={onClick}>
      {label}
    </button>
  )
  return { Picker }
})

// AppSidebar's sections are sortable, and dnd-kit's monitor requires an enclosing
// DndContext — the app mounts one in App.tsx (DragProvider) around everything.
const DndWrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <DndContext>{children}</DndContext>
)

/** The shell's `nav.newNote` owner, which creates the note for the sidebar's New button. */
function ShellOwner(): null {
  useAppCommands('shell', {
    'nav.newNote': { run: mocks.newNote },
    'nav.search': { run: vi.fn() },
    'nav.commands': { run: vi.fn() },
    'view.shortcuts': { run: vi.fn() }
  })
  return null
}

const dropped = (...names: string[]) => ({ files: names.map((name) => new File(['x'], name)) })

describe('AppSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authState.status = 'unauthenticated'
    mocks.createCanvas.mockResolvedValue({ id: 'canvas-1', title: 'Fresh canvas' })
  })

  it('shows the canvas count and creates a canvas in the folder the tree reports', async () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    // The collapsed canvases header can only show `(n)` if the count reaches it.
    await waitFor(() => expect(screen.getByText('sectionLabel total 3')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'newCanvas' }))

    await waitFor(() => expect(mocks.createCanvas).toHaveBeenCalledWith({ folder: 'Work' }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'canvas',
        title: 'Fresh canvas',
        entityId: 'canvas-1'
      })
    )
  })

  it('offers a root-level New folder beside New canvas, the way NOTES does', async () => {
    // A folder row's own menu can only create a CHILD folder, so without a
    // section-level control a user with no folders can never make their first.
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    fireEvent.click(screen.getByRole('button', { name: 'newCanvasFolder' }))

    expect(mocks.canvasTreeCreateFolder).toHaveBeenCalledTimes(1)
  })

  it('opens app sections, runs New note through its command, and forwards tree actions', () => {
    render(
      <>
        <ShellOwner />
        <AppSidebar currentPage="inbox" viewCounts={{ today: 5 }} />
      </>,
      { wrapper: DndWrapper }
    )

    expect(screen.getByText('Inbox count 2')).toBeInTheDocument()
    expect(screen.getByText('Today count 5')).toBeInTheDocument()
    expect(mocks.setSelectedFolder).toHaveBeenCalledWith('Projects')

    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
    // A plain click carries the modifier state too, so ⌘/Ctrl-click can ask for a
    // second tab through the same path.
    expect(mocks.openSidebarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'inbox',
        title: 'Inbox',
        path: '/inbox',
        viewState: { focusCaptureAt: expect.any(Number) }
      }),
      { inNewTab: false, inBackground: false }
    )

    // The panel header's New button: its name is the label plus the shortcut Kbd,
    // so it is addressed by the title that carries the full hint.
    fireEvent.click(screen.getByTitle('newNoteN'))
    expect(mocks.newNote).toHaveBeenCalledWith({ source: 'ui' })

    // The folders toggle is named by the View menu's commands.expandFolders /
    // commands.collapseFolders keys, so its name and tooltip follow the locale.
    fireEvent.click(screen.getByRole('button', { name: 'expandFolders' }))
    expect(mocks.notesTreeExpandAll).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'collapseFolders' }))
    expect(mocks.notesTreeCollapseAll).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'newNote' }))
    expect(mocks.notesTreeCreateNote).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'newFolder' }))
    expect(mocks.notesTreeCreateFolder).toHaveBeenCalled()
  })

  it('opens the new-item menu from the chevron and routes to journal', async () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    fireEvent.click(screen.getByRole('button', { name: 'newItemMenu' }))
    fireEvent.click(await screen.findByText('journal'))

    expect(mocks.openSidebarItem).toHaveBeenCalledWith(
      { type: 'journal', title: 'Journal', path: '/journal' },
      {}
    )
  })

  it('opens tags, account settings, and the settings panel via the gear', () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    fireEvent.click(screen.getByRole('button', { name: 'Tag work' }))
    expect(mocks.openSidebarItem).toHaveBeenCalledWith({
      type: 'tag',
      title: 'work',
      path: '/tags/work',
      entityId: 'work',
      color: '#2563eb'
    })

    fireEvent.click(screen.getByRole('button', { name: 'syncDisabled' }))
    expect(mocks.openSettings).toHaveBeenCalledWith('account')

    fireEvent.click(screen.getByRole('button', { name: 'settings' }))
    expect(mocks.openSettings).toHaveBeenCalledWith()
  })

  it('uses SyncStatus for authenticated accounts and hides sync action while checking', () => {
    mocks.authState.status = 'authenticated'
    const { rerender } = render(<AppSidebar currentPage="inbox" viewCounts={{}} />, {
      wrapper: DndWrapper
    })

    fireEvent.click(screen.getByRole('button', { name: 'Sync status' }))
    expect(mocks.openSettings).toHaveBeenCalledWith('account')

    mocks.authState.status = 'checking'
    rerender(<AppSidebar currentPage="inbox" viewCounts={{}} />)
    expect(screen.queryByRole('button', { name: 'Sync status' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'syncDisabled' })).not.toBeInTheDocument()
  })

  // Both import toasts used to be interpolated template literals, which the i18n
  // lint gate could not see (issue #1340). Assert the key *and* the count so a
  // regression back to English prose fails here, not just in review.
  it('reports dropped-file import results through translation keys with counts', async () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })
    mocks.importFiles.mockResolvedValueOnce({
      imported: 2,
      failed: 1,
      errors: ['bad.zip: unsupported']
    })

    await act(async () => {
      await mocks.fileDrop.onDrop?.(dropped('a.md', 'b.md', 'bad.zip'), '')
    })

    expect(toast.success).toHaveBeenCalledWith('filesImported:{"count":2}')
    expect(toast.error).toHaveBeenCalledWith('filesImportFailed:{"count":1}', {
      description: 'bad.zip: unsupported'
    })
  })

  it('reports an import that throws through the drop error message', async () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })
    mocks.importFiles.mockRejectedValueOnce(new Error('vault is read-only'))

    await act(async () => {
      await mocks.fileDrop.onDrop?.(dropped('a.pdf'), '')
    })

    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('vault is read-only')
  })

  // With "Show files" off a dropped PDF lands and then does not appear in the
  // tree, so the toast has to say why instead of reading as a failed import.
  it('explains a file import the sidebar hides while files are off', async () => {
    const realSettings = window.api.settings
    window.api.settings = {
      ...realSettings,
      getSidebarShowFiles: vi.fn(() => Promise.resolve(false))
    }
    try {
      render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })
      await waitFor(() => expect(window.api.settings.getSidebarShowFiles).toHaveBeenCalled())
      mocks.importFiles.mockResolvedValue({ imported: 1, failed: 0, errors: [] })

      await act(async () => {
        await mocks.fileDrop.onDrop?.(dropped('note.md'), '')
      })
      expect(toast.success).toHaveBeenLastCalledWith('filesImported:{"count":1}')

      await act(async () => {
        await mocks.fileDrop.onDrop?.(dropped('scan.PDF'), '')
      })
      expect(toast.success).toHaveBeenLastCalledWith('filesImported:{"count":1}', {
        description: 'filesHiddenInSidebar'
      })
    } finally {
      window.api.settings = realSettings
    }
  })

  // Only Collections has a tree to reorder or filter; every other section keeps
  // exactly the sort menu it had.
  it('offers the two tree view options in the Collections sort menu only', async () => {
    const setSidebarNotesFirst = vi.fn(() => Promise.resolve({ success: true }))
    const realSettings = window.api.settings
    window.api.settings = { ...realSettings, setSidebarNotesFirst }
    try {
      render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

      for (const surface of ['projects', 'bookmarks']) {
        fireEvent.click(screen.getByTestId(`sidebar-sort-${surface}`))
      }
      expect(screen.queryByTestId('sidebar-view-option-notes-first')).not.toBeInTheDocument()
      expect(screen.queryByTestId('sidebar-view-option-show-files')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTestId('sidebar-sort-collections'))
      const notesFirst = screen.getByTestId('sidebar-view-option-notes-first')
      expect(notesFirst).toHaveAttribute('aria-pressed', 'false')
      expect(screen.getByTestId('sidebar-view-option-show-files')).toHaveAttribute(
        'aria-pressed',
        'true'
      )

      fireEvent.click(notesFirst)
      expect(setSidebarNotesFirst).toHaveBeenCalledWith(true)
      await waitFor(() => expect(notesFirst).toHaveAttribute('aria-pressed', 'true'))
    } finally {
      window.api.settings = realSettings
    }
  })

  it('imports into the folder the drop landed on, ignoring the selected folder', async () => {
    // #given — the tree mock reports `Projects` as the selected folder, which is
    // what used to decide the destination on its own
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })
    mocks.importFiles.mockResolvedValueOnce({ imported: 1, failed: 0, errors: [] })

    // #when — the file is dropped over a different folder row
    await act(async () => {
      await mocks.fileDrop.onDrop?.(dropped('sample.pdf'), 'movies')
    })

    // #then — the drop wins over the selection
    expect(mocks.importFiles).toHaveBeenCalledWith(['/staged/sample.pdf'], 'movies')
  })
})
