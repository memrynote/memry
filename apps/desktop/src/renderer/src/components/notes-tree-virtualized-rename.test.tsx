/**
 * Verification: does the sidebar's rename input survive virtualization?
 *
 * The sidebar swaps whole components at `VIRTUALIZATION_THRESHOLD` (100 tree
 * items). `notes-tree.test.tsx` pins `shouldVirtualize` to false and stubs
 * `VirtualizedNotesTree` out entirely, so nothing in the suite exercises the
 * component real users above that threshold actually get.
 */

import type React from 'react'
import { cloneElement, isValidElement, useEffect, useState } from 'react'
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { SelectedFolderProvider } from '@/contexts/selected-folder-context'
import { createRendererI18n } from '@memry/i18n/renderer'
import { NotesTree } from './notes-tree'
import type { NoteListItem } from '@/hooks/use-notes-query'
import type { FolderInfo } from '@/services/notes-types'
import { TooltipProvider } from '@/components/ui/tooltip'

const mocks = vi.hoisted(() => ({
  scrollToIndex: vi.fn(),
  renameFolder: vi.fn().mockResolvedValue({}),
  openTab: vi.fn(),
  splitView: vi.fn(() => 'side-pane')
}))

vi.mock('@/lib/ipc-error', () => ({
  extractErrorMessage: (_err: unknown, fallback: string) => fallback
}))

// `useOpenTarget` reads layout/activeGroupId off `getState()`, so the stub has
// to be a believable single-pane layout rather than an empty object. Which pane
// the tab lands in is proved against the real reducer in
// use-sidebar-navigation.split.test.tsx; here we only care that the rows exist
// and are wired, in both renderers.
const mockTabState = {
  tabGroups: { 'pane-1': { id: 'pane-1', tabs: [], activeTabId: null } },
  layout: { type: 'leaf', tabGroupId: 'pane-1' },
  activeGroupId: 'pane-1'
}

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    state: mockTabState,
    openTab: mocks.openTab,
    closeTab: vi.fn()
  }),
  useTabActions: () => ({
    openTab: mocks.openTab,
    closeTab: vi.fn(),
    updateTabTitleByEntityId: vi.fn(),
    splitView: mocks.splitView,
    getState: () => mockTabState
  })
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNotesList: vi.fn(),
  useNoteFoldersQuery: vi.fn(),
  useNoteMutations: vi.fn(),
  notesKeys: { notes: () => ['notes'], note: (id: string) => ['notes', id] }
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getFolderConfig: vi.fn().mockResolvedValue({}),
    setFolderConfig: vi.fn().mockResolvedValue({}),
    getFolderTemplate: vi.fn().mockResolvedValue(null),
    openExternal: vi.fn().mockResolvedValue({}),
    revealInFinder: vi.fn().mockResolvedValue({}),
    deleteFolder: vi.fn().mockResolvedValue({}),
    renameFolder: mocks.renameFolder,
    getAllPositions: vi.fn().mockResolvedValue({ success: true, positions: {} }),
    reorder: vi.fn().mockResolvedValue({ success: true })
  }
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({
    settings: {
      createInSelectedFolder: true,
      theme: 'system' as const,
      fontSize: 'medium' as const,
      fontFamily: 'system' as const,
      accentColor: '#6366f1',
      startOnBoot: false,
      language: 'en',
      onboardingCompleted: false
    },
    isLoading: false,
    error: null,
    updateSettings: vi.fn().mockResolvedValue(true)
  })
}))

vi.mock('@/components/note/template-selector', () => ({
  TemplateSelector: () => <div data-testid="template-selector">Template Selector</div>
}))

// Radix renders menu content only once opened through a real pointer stack.
// Forwarding onContextMenu lets both the per-row plain tree and the hoisted
// virtualized tree resolve the right-clicked row cleanly.
vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="row">{children}</div>
  ),
  ContextMenuTrigger: ({
    children,
    onContextMenu
  }: {
    children: React.ReactNode
    onContextMenu?: (e: React.MouseEvent) => void
  }) => {
    if (isValidElement<{ onContextMenu?: (e: React.MouseEvent) => void }>(children)) {
      const existing = children.props.onContextMenu
      return cloneElement(children, {
        onContextMenu: (e: React.MouseEvent) => {
          onContextMenu?.(e)
          existing?.(e)
        }
      })
    }
    return <>{children}</>
  },
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />
}))

// jsdom measures every element at 0px, so the real virtualizer would render no
// rows at all and "no input" would prove nothing. Mount a viewport's worth
// instead of every row: the real virtualizer never mounts more than the visible
// rows plus its overscan, and every keystroke into a rename input re-renders
// the whole tree, so mounting all 150 fillers made the typing case cost 6.6s on
// a quiet CI worker (#1921). 'Projects' is row 0 and 'Note 0' is row 1.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: Math.min(count, 20) }, (_, index) => ({
        index,
        key: index,
        start: index * 28,
        size: 28
      })),
    getTotalSize: () => count * 28,
    scrollToIndex: mocks.scrollToIndex
  })
}))

import { useNotesList, useNoteFoldersQuery, useNoteMutations } from '@/hooks/use-notes-query'

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

const renderTree = () =>
  render(
    <I18nextProvider i18n={i18nEn}>
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
          })
        }
      >
        <TooltipProvider>
          <SelectedFolderProvider>
            <NotesTree />
          </SelectedFolderProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </I18nextProvider>
  )

// The sidebar's default sort is `manual`, which falls back to newest-first, so
// the row a note lands on is decided by its timestamp. `new Date()` per note
// ties on a fast machine (insertion order survives) and spreads across
// milliseconds on a slow one (the last note created sorts first), which put
// 'Note 0' at row 1 locally and row 150 in CI. Stamp each note one millisecond
// older than the one before it so newest-first is insertion order everywhere.
let stamp = Date.UTC(2026, 0, 1)
const createNote = (id: string, path: string): NoteListItem => ({
  id,
  path,
  title: path.split('/').pop()?.replace('.md', '') || 'Untitled',
  emoji: null,
  created: new Date(stamp),
  modified: new Date(stamp--),
  wordCount: 100,
  tags: []
})

const folders: FolderInfo[] = [{ path: 'Projects', icon: null }]

const setupMocks = (notes: NoteListItem[]) => {
  ;(useNotesList as ReturnType<typeof vi.fn>).mockReturnValue({
    notes,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
    total: notes.length,
    hasMore: false
  })
  ;(useNoteFoldersQuery as ReturnType<typeof vi.fn>).mockReturnValue({
    folders,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    refreshFolders: vi.fn(),
    createFolder: vi.fn().mockResolvedValue(true),
    setFolderIcon: vi.fn().mockResolvedValue(true)
  })
  ;(useNoteMutations as ReturnType<typeof vi.fn>).mockReturnValue({
    createNote: {
      mutateAsync: vi
        .fn()
        .mockResolvedValue({ success: true, note: { id: 'new-note', path: 'Untitled.md' } })
    },
    deleteNote: { mutateAsync: vi.fn().mockResolvedValue({ success: true }) },
    renameNote: { mutateAsync: vi.fn().mockResolvedValue({ success: true, note: {} }) },
    moveNote: { mutateAsync: vi.fn().mockResolvedValue({ success: true, note: {} }) }
  })
}

const clickRenameOnProjectsFolder = async () => {
  const user = userEvent.setup()
  const label = screen.getAllByText('Projects')[0]
  fireEvent.contextMenu(label)
  const row = label.closest('[data-testid="row"]')
  expect(row).not.toBeNull()
  await user.click(within(row as HTMLElement).getByRole('button', { name: /rename/i }))
}

const smallVault = [
  createNote('n1', 'Projects/Alpha.md'),
  createNote('n2', 'Projects/Beta.md'),
  createNote('n3', 'Root.md')
]

const largeVault = [
  ...Array.from({ length: 150 }, (_, i) => createNote(`n${i}`, `Note ${i}.md`)),
  createNote('p1', 'Projects/Alpha.md')
]

const openInNewTabOnNote = async (noteTitle: string) => {
  const user = userEvent.setup()
  const label = screen.getAllByText(noteTitle)[0]
  fireEvent.contextMenu(label)
  const row = label.closest('[data-testid="row"]')
  expect(row).not.toBeNull()
  await user.click(within(row as HTMLElement).getByRole('button', { name: /open in new tab/i }))
}

describe('"Open in New Tab" / "Open to the Side" across the virtualization threshold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('below the threshold: a note row offers both open targets', async () => {
    setupMocks(smallVault)
    renderTree()

    // A root-level note: notes inside 'Projects' only mount once it is expanded.
    await openInNewTabOnNote('Root')

    // forceNew is the whole difference from a plain click: without it the open
    // finds the note already elsewhere and just focuses it.
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'n3', type: 'note' }),
      expect.objectContaining({ forceNew: true })
    )
  })

  it('above the threshold: the virtualized note row offers them too', async () => {
    setupMocks(largeVault)
    renderTree()

    await openInNewTabOnNote('Note 0')

    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'n0', type: 'note' }),
      expect.objectContaining({ forceNew: true })
    )
  })

  it('above the threshold: a folder row offers them too', async () => {
    setupMocks(largeVault)
    renderTree()

    const user = userEvent.setup()
    const label = screen.getAllByText('Projects')[0]
    fireEvent.contextMenu(label)
    const row = label.closest('[data-testid="row"]')
    await user.click(within(row as HTMLElement).getByRole('button', { name: /open to the side/i }))

    // No pane beside this one yet, so the gesture has to make one — and must not
    // seed it with a clone of what we are opening away from.
    expect(mocks.splitView).toHaveBeenCalledWith('horizontal', 'pane-1', { cloneActiveTab: false })
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'Projects', type: 'folder' }),
      expect.objectContaining({ groupId: 'side-pane' })
    )
  })
})

describe('sidebar folder rename across the virtualization threshold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('below the threshold: Rename opens an inline input', async () => {
    setupMocks(smallVault)
    renderTree()

    expect(screen.queryByRole('textbox', { name: /rename/i })).not.toBeInTheDocument()
    await clickRenameOnProjectsFolder()

    expect(screen.getByRole('textbox', { name: /rename/i })).toBeInTheDocument()
  })

  it('above the threshold: Rename opens an inline input too', async () => {
    setupMocks(largeVault)
    renderTree()

    await clickRenameOnProjectsFolder()

    expect(screen.getByRole('textbox', { name: /rename/i })).toBeInTheDocument()
  })

  it('above the threshold: renaming a note opens an inline input too', async () => {
    setupMocks(largeVault)
    renderTree()

    const user = userEvent.setup()
    const label = screen.getAllByText('Note 0')[0]
    fireEvent.contextMenu(label)
    const row = label.closest('[data-testid="row"]')
    expect(row).not.toBeNull()
    await user.click(within(row as HTMLElement).getByRole('button', { name: /rename/i }))

    expect(screen.getByRole('textbox', { name: /rename/i })).toBeInTheDocument()
  })

  // The real virtualizer mounts only visible rows, and so does the mock above.
  // A folder created from the sidebar goes straight into rename mode and
  // usually sorts off screen, so unless the tree scrolls to it there is still
  // no input to type into.
  it('above the threshold: entering rename mode scrolls the row into view', async () => {
    setupMocks(largeVault)
    const { container } = renderTree()

    // Rows are mounted in flattened order, so their DOM order is the order the
    // virtualizer indexes into.
    const flattenedIds = [...container.querySelectorAll('[data-tree-node-id]')].map((el) =>
      el.getAttribute('data-tree-node-id')
    )
    const expectedIndex = flattenedIds.indexOf('folder-Projects')
    expect(expectedIndex).toBeGreaterThanOrEqual(0)

    await clickRenameOnProjectsFolder()

    await waitFor(() =>
      expect(mocks.scrollToIndex).toHaveBeenCalledWith(expectedIndex, { align: 'center' })
    )
  })

  it('above the threshold: the inline input commits the rename', async () => {
    setupMocks(largeVault)
    renderTree()

    await clickRenameOnProjectsFolder()

    const input = screen.getByRole('textbox', { name: /rename/i })
    // The input focuses itself a frame after mounting; typing before that lands
    // its `select()` mid-word.
    await waitFor(() => expect(input).toHaveFocus())

    const user = userEvent.setup()
    await user.clear(input)
    await user.type(input, 'Renamed{Enter}')

    await waitFor(() => expect(mocks.renameFolder).toHaveBeenCalledWith('Projects', 'Renamed'))
  })
})

// A vault still listing crosses the threshold under the user: the plain tree is swapped for the
// virtualized one. 'Projects' and 'Alpha' plus `rootNotes` root notes make `rootNotes + 2` items,
// so 97 root notes is one item short of the threshold (100) and 98 reaches it.
const vaultOf = (rootNotes: number) => [
  createNote('p1', 'Projects/Alpha.md'),
  ...Array.from({ length: rootNotes }, (_, i) => createNote(`n${i}`, `Note ${i}.md`))
]

describe('an open folder across the virtualization threshold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  const client = new QueryClient()
  // Re-renders NotesTree whenever `grow` fires, with whatever `setupMocks` set last.
  function Sidebar({ grow }: { grow: EventTarget }) {
    const [, setRenders] = useState(0)
    useEffect(() => {
      const onGrow = () => setRenders((n) => n + 1)
      grow.addEventListener('grow', onGrow)
      return () => grow.removeEventListener('grow', onGrow)
    }, [grow])
    return (
      <I18nextProvider i18n={i18nEn}>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <SelectedFolderProvider>
              <NotesTree />
            </SelectedFolderProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </I18nextProvider>
    )
  }

  const expectVirtualizedWithProjectsOpen = (container: HTMLElement) => {
    // The virtualized tree is mounted: its rows sit in absolutely positioned wrappers.
    const folderRow = container.querySelector<HTMLElement>('[data-tree-node-id="folder-Projects"]')
    expect(folderRow?.style.position).toBe('absolute')
    expect(screen.getByText('Alpha')).toBeInTheDocument()
  }

  it('a folder opened in the plain tree is still open once the tree turns virtualized', async () => {
    const grow = new EventTarget()
    setupMocks(vaultOf(97))
    const { container } = render(<Sidebar grow={grow} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('Projects'))
    expect(screen.getByText('Alpha')).toBeInTheDocument()

    setupMocks(vaultOf(98))
    act(() => {
      grow.dispatchEvent(new Event('grow'))
    })

    expectVirtualizedWithProjectsOpen(container)
  })

  // The open and the growth land in one React render, so the plain tree never commits the open.
  it('a folder opened in the render that crosses the threshold is open in the virtualized tree', () => {
    const grow = new EventTarget()
    setupMocks(vaultOf(97))
    const { container } = render(<Sidebar grow={grow} />)
    const projects = screen.getByText('Projects')
    // Fired from inside the click, the growth gets the click's priority and batches with the open.
    projects.addEventListener('click', () => {
      setupMocks(vaultOf(98))
      grow.dispatchEvent(new Event('grow'))
    })

    fireEvent.click(projects)

    expectVirtualizedWithProjectsOpen(container)
  })
})
