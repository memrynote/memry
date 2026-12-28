import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { FolderViewPage } from './folder-view'
import { TabIdentityProvider } from '@/contexts/tabs/tab-identity'
import type React from 'react'
import type * as TagsServiceModule from '@/services/tags-service'
import type * as UseDisplayDensityModule from '@/hooks/use-display-density'

const mocks = vi.hoisted(() => ({
  openTab: vi.fn(),
  closeTab: vi.fn(),
  getActiveTab: vi.fn(),
  activeTab: { id: 'tab-1' } as { id: string } | null,
  openSidebarItem: vi.fn(),
  setDensity: vi.fn(),
  setFolderIcon: vi.fn(),
  createNote: vi.fn(),
  moveNote: vi.fn(),
  deleteNote: vi.fn(),
  refresh: vi.fn(),
  removeNotesOptimistically: vi.fn(),
  updateNoteProperty: vi.fn(),
  updateNoteHeaderTags: vi.fn(),
  updateNoteIcons: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  setActiveViewIndex: vi.fn(),
  updateView: vi.fn(),
  addView: vi.fn(),
  deleteView: vi.fn(),
  renameView: vi.fn(),
  setViewAsDefault: vi.fn(),
  updateColumns: vi.fn(),
  updateSorting: vi.fn(),
  updateFilters: vi.fn(),
  updateDisplayName: vi.fn(),
  updateSummaryConfig: vi.fn(),
  toggleShowSummaries: vi.fn(),
  updateGroupBy: vi.fn(),
  addFormula: vi.fn(),
  updateFormula: vi.fn(),
  deleteFormula: vi.fn(),
  renameTag: vi.fn(async () => ({ success: true })),
  updateTagIcon: vi.fn(async () => ({ success: true })),
  deleteTag: vi.fn(async () => ({ success: true })),
  renamedHandler: null as ((event: { oldName: string; newName: string }) => void) | null,
  deletedHandler: null as ((event: { tag: string }) => void) | null,
  folderState: {
    isLoading: false,
    error: null as string | null,
    folderNotFound: false,
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- widens the mock field; tests assign other values later
    activeView: null as unknown,
    notes: [] as unknown[],
    serverTotal: undefined as number | undefined,
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- widens the mock field; tests assign summary entries later
    summaries: {} as Record<string, unknown>,
    hasMore: false
  },
  loadMore: vi.fn(async () => {}),
  loadAll: vi.fn(async () => [])
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) => values?.count ?? key,
    i18n: { language: 'en' }
  })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    openTab: mocks.openTab,
    closeTab: mocks.closeTab,
    getActiveTab: mocks.getActiveTab
  }),
  // useOpenPage (open-preference plumbing) reads openTab from here.
  useTabActions: () => ({
    openTab: mocks.openTab,
    closeTab: mocks.closeTab,
    getActiveTabSnapshot: mocks.getActiveTab
  }),
  useActiveTab: () => mocks.activeTab,
  // The page's view name and search now live in the tab; outside a tab provider
  // the hook degrades to plain local state, which is what these tests exercise.
  useTabActionsOptional: () => null
}))

vi.mock('@/services/tags-service', async (importOriginal) => {
  const actual = await importOriginal<typeof TagsServiceModule>()
  return {
    ...actual,
    tagsService: {
      ...actual.tagsService,
      renameTag: mocks.renameTag,
      updateTagIcon: mocks.updateTagIcon,
      deleteTag: mocks.deleteTag
    },
    onTagRenamed: (handler: (event: { oldName: string; newName: string }) => void) => {
      mocks.renamedHandler = handler
      return vi.fn()
    },
    onTagDeleted: (handler: (event: { tag: string }) => void) => {
      mocks.deletedHandler = handler
      return vi.fn()
    }
  }
})

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: mocks.openSidebarItem })
}))

vi.mock('@/hooks/use-display-density', async (importOriginal) => ({
  ...(await importOriginal<typeof UseDisplayDensityModule>()),
  useDisplayDensity: () => ({ density: 'comfortable', setDensity: mocks.setDensity })
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({ tags: [{ tag: 'work', color: 'blue' }] }),
  useNoteFoldersQuery: () => ({ folders: [], setFolderIcon: mocks.setFolderIcon }),
  useNoteMutations: () => ({ createNote: { mutateAsync: mocks.createNote } })
}))

vi.mock('@/components/folder-view/folder-emoji-chip', () => ({
  FolderEmojiChip: () => <div data-testid="folder-emoji-chip" />
}))

vi.mock('@/features/tag-fields/use-tag-schemas', () => ({
  useTagSchemas: () => ({ data: undefined, isLoading: false }),
  useResolvedTag: () => null,
  resolveTag: () => null,
  tagHasFields: () => false,
  useEditTagSchema: () => vi.fn()
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    move: mocks.moveNote,
    delete: mocks.deleteNote
  }
}))

vi.mock('@/features/tag-fields/use-tag-schemas', () => ({
  useResolvedTag: () => null,
  useObjectIdentityLookup: () => () => null
}))

vi.mock('@/hooks/use-property-definitions', () => ({
  usePropertyDefinitions: () => ({ getDefinition: () => undefined })
}))

vi.mock('@/hooks/use-folder-view', () => ({
  useFolderView: () => ({
    views: [{ id: 'default', name: 'Default' }],
    activeViewIndex: 0,
    activeView: mocks.folderState.activeView ?? {
      id: 'default',
      name: 'Default',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [],
      showSummaries: false
    },
    notes: mocks.folderState.notes,
    totalNotes: mocks.folderState.notes.length,
    serverTotal: mocks.folderState.serverTotal ?? mocks.folderState.notes.length,
    unfilteredCount: mocks.folderState.notes.length,
    isLoading: mocks.folderState.isLoading,
    error: mocks.folderState.error,
    folderNotFound: mocks.folderState.folderNotFound,
    setActiveViewIndex: mocks.setActiveViewIndex,
    updateView: mocks.updateView,
    addView: mocks.addView,
    deleteView: mocks.deleteView,
    renameView: mocks.renameView,
    setViewAsDefault: mocks.setViewAsDefault,
    updateColumns: mocks.updateColumns,
    updateSorting: mocks.updateSorting,
    updateFilters: mocks.updateFilters,
    updateDisplayName: mocks.updateDisplayName,
    updateSummaryConfig: mocks.updateSummaryConfig,
    toggleShowSummaries: mocks.toggleShowSummaries,
    updateGroupBy: mocks.updateGroupBy,
    availableProperties: [{ name: 'rating', type: 'rating' }],
    builtInColumns: [{ id: 'title', displayName: 'Title' }],
    formulas: [],
    formulasMap: {},
    summaries: mocks.folderState.summaries,
    addFormula: mocks.addFormula,
    updateFormula: mocks.updateFormula,
    deleteFormula: mocks.deleteFormula,
    refresh: mocks.refresh,
    removeNotesOptimistically: mocks.removeNotesOptimistically,
    updateNoteProperty: mocks.updateNoteProperty,
    updateNoteHeaderTags: mocks.updateNoteHeaderTags,
    updateNoteIcons: mocks.updateNoteIcons,
    hasMore: mocks.folderState.hasMore,
    isFetchingMore: false,
    notesDataUpdatedAt: 1,
    loadMore: mocks.loadMore,
    loadAll: mocks.loadAll
  })
}))

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError }
}))

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  )
}))

vi.mock('@/components/ui/skeleton', () => ({
  Skeleton: (props: React.HTMLAttributes<HTMLDivElement>) => (
    <div data-testid="skeleton" {...props} />
  )
}))

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuCheckboxItem: ({
    children,
    onCheckedChange
  }: {
    children: React.ReactNode
    onCheckedChange: () => void
  }) => (
    <button type="button" onClick={onCheckedChange}>
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onClick
  }: {
    children: React.ReactNode
    onClick?: () => void
  }) => (
    <button type="button" role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuRadioGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuRadioItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div>{children}</div> : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  AlertDialogAction: ({
    children,
    onClick
  }: {
    children: React.ReactNode
    onClick: () => void
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  )
}))

vi.mock('@/components/folder-view/folder-view-empty-state', () => ({
  FolderViewEmptyState: ({
    variant,
    onRetry,
    onGoBack
  }: {
    variant: string
    onRetry?: () => void
    onGoBack?: () => void
  }) => (
    <div>
      <span>{variant}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Retry folder
        </button>
      )}
      {onGoBack && (
        <button type="button" onClick={onGoBack}>
          Go back folder
        </button>
      )}
    </div>
  )
}))

vi.mock('@/components/folder-view/column-selector', () => ({
  ColumnSelector: ({
    onColumnsChange,
    onSearchChange,
    onFormulaAdd,
    onSummaryChange
  }: {
    onColumnsChange: (columns: unknown) => void
    onSearchChange: (value: string) => void
    onFormulaAdd: (formula: unknown) => void
    onSummaryChange: (summary: unknown) => void
  }) => (
    <div>
      <button type="button" onClick={() => onSearchChange('title')}>
        Search columns
      </button>
      <button type="button" onClick={() => onColumnsChange([])}>
        Change columns
      </button>
      <button type="button" onClick={() => onFormulaAdd({ id: 'f1' })}>
        Add formula
      </button>
      <button type="button" onClick={() => onSummaryChange({ title: 'count' })}>
        Change summary
      </button>
    </div>
  )
}))

vi.mock('@/components/folder-view/filter-builder', () => ({
  FilterBuilder: ({
    onFiltersChange,
    lockedCondition
  }: {
    onFiltersChange: (filters: unknown) => void
    lockedCondition?: { label: string; color?: string }
  }) => (
    <div>
      {lockedCondition && <span data-testid="locked-condition">{lockedCondition.label}</span>}
      <button type="button" onClick={() => onFiltersChange({ op: 'and', conditions: [] })}>
        Change filters
      </button>
    </div>
  )
}))

vi.mock('@/components/folder-view/group-by-selector', () => ({
  GroupBySelector: ({ onGroupByChange }: { onGroupByChange: (groupBy: unknown) => void }) => (
    <button type="button" onClick={() => onGroupByChange({ columnId: 'rating' })}>
      Group folder
    </button>
  )
}))

vi.mock('@/components/folder-view/sort-selector', () => ({
  SortSelector: ({ onSortingChange }: { onSortingChange: (order: unknown) => void }) => (
    <button
      type="button"
      onClick={() => onSortingChange([{ property: 'title', direction: 'asc' }])}
    >
      Sort header
    </button>
  )
}))

vi.mock('@/components/folder-view/view-switcher', () => ({
  ViewSwitcher: ({
    onViewChange,
    onAddView,
    onSetViewAsDefault,
    onDeleteView
  }: {
    onViewChange: (index: number) => void
    onAddView: () => void
    onSetViewAsDefault: (id: string) => void
    onDeleteView: (id: string) => void
  }) => (
    <div>
      <button type="button" onClick={() => onViewChange(0)}>
        Pick view
      </button>
      <button type="button" onClick={onAddView}>
        Add view
      </button>
      <button type="button" onClick={() => onSetViewAsDefault('default')}>
        Default view
      </button>
      <button type="button" onClick={() => onDeleteView('default')}>
        Delete view
      </button>
    </div>
  )
}))

vi.mock('@/components/folder-view/folder-table-view', () => ({
  FolderTableView: ({
    notes,
    onNoteOpen,
    onOpenInNewTab,
    onFolderClick,
    onTagClick,
    onTagRemove,
    onPropertyUpdate,
    onSortingChange,
    onDisplayNameChange,
    onDelete,
    onMoveToFolder,
    onCreateNote,
    onClearAll,
    onSelectionChange,
    hasMore,
    onLoadMore
  }: {
    notes: Array<{ id: string; title: string }>
    onNoteOpen: (id: string) => void
    onOpenInNewTab: (id: string) => void
    onFolderClick: (path: string) => void
    onTagClick: (tag: string) => void
    onTagRemove: (id: string, tag: string) => void
    onPropertyUpdate: (id: string, property: string, value: unknown) => void
    onSortingChange: (sort: unknown) => void
    onDisplayNameChange: (id: string, name: string) => void
    onDelete: (ids: string[]) => void
    onMoveToFolder: (ids: string[]) => void
    onCreateNote: () => void
    onClearAll: () => void
    onSelectionChange: (selection: Set<string>) => void
    hasMore?: boolean
    onLoadMore?: () => void
  }) => (
    <div>
      <span>{notes[0]?.title}</span>
      {hasMore && onLoadMore && (
        <button type="button" onClick={onLoadMore}>
          Load more rows
        </button>
      )}
      <button type="button" onClick={() => onNoteOpen('note-1')}>
        Open note
      </button>
      <button type="button" onClick={() => onNoteOpen('task-1')}>
        Open task row
      </button>
      <button type="button" onClick={() => onNoteOpen('inbox-1')}>
        Open inbox row
      </button>
      <button type="button" onClick={() => onOpenInNewTab('note-1')}>
        Open note new tab
      </button>
      <button type="button" onClick={() => onFolderClick('/Child')}>
        Open child folder
      </button>
      <button type="button" onClick={() => onTagClick('work')}>
        Open tag
      </button>
      <button type="button" onClick={() => onTagRemove('note-1', 'work')}>
        Remove tag
      </button>
      <button type="button" onClick={() => onTagRemove('task-1', 'work')}>
        Remove tag on task row
      </button>
      <button type="button" onClick={() => onTagRemove('inbox-1', 'work')}>
        Remove tag on inbox row
      </button>
      <button type="button" onClick={() => onPropertyUpdate('note-1', 'rating', 5)}>
        Update property
      </button>
      <button type="button" onClick={() => onSortingChange([{ id: 'title' }])}>
        Sort folder
      </button>
      <button type="button" onClick={() => onDisplayNameChange('title', 'Name')}>
        Rename column
      </button>
      <button type="button" onClick={() => onSelectionChange(new Set(['note-1']))}>
        Select note
      </button>
      <button type="button" onClick={() => onSelectionChange(new Set(['note-1', 'task-1']))}>
        Select mixed rows
      </button>
      <button type="button" onClick={() => onSelectionChange(new Set(['note-1', 'note-2']))}>
        Select two notes
      </button>
      <button type="button" onClick={() => onDelete(['note-1'])}>
        Delete note
      </button>
      <button type="button" onClick={() => onMoveToFolder(['note-1'])}>
        Move note
      </button>
      <button type="button" onClick={onCreateNote}>
        Create table note
      </button>
      <button type="button" onClick={onClearAll}>
        Clear table filters
      </button>
    </div>
  )
}))

vi.mock('@/components/folder-view/grouped-table', () => ({
  GroupedTable: (props: {
    notes: Array<{ id: string; title: string }>
    onNoteOpen: (id: string) => void
  }) => (
    <div>
      <span>Grouped {props.notes[0]?.title}</span>
      <button type="button" onClick={() => props.onNoteOpen('note-1')}>
        Open grouped note
      </button>
    </div>
  )
}))

vi.mock('@/components/folder-view/move-to-folder-dialog', () => ({
  MoveToFolderDialog: ({ open, onMove }: { open: boolean; onMove: (folder: string) => void }) =>
    open ? (
      <button type="button" onClick={() => onMove('Archive')}>
        Confirm move
      </button>
    ) : null
}))

vi.mock('@/components/folder-view/bulk-action-bar', () => ({
  BulkActionBar: ({
    scope,
    selectedRows,
    count,
    onDelete,
    onMove,
    onAddTag,
    onSetIcon,
    onClear
  }: {
    scope?: { kind: string }
    selectedRows?: Array<{ id: string; kind?: string }>
    count: number
    onDelete: () => void
    onMove: () => void
    onAddTag: (tag: string) => void
    onSetIcon: (icon: string | null) => void
    onClear: () => void
  }) => (
    <div>
      <span data-testid="bulk-scope-kind">{scope?.kind ?? ''}</span>
      <span data-testid="bulk-selected-rows">{JSON.stringify(selectedRows ?? [])}</span>
      <span data-testid="bulk-count">{count}</span>
      <button type="button" onClick={onDelete}>
        Bulk delete
      </button>
      <button type="button" onClick={onMove}>
        Bulk move
      </button>
      <button type="button" onClick={() => onAddTag('urgent')}>
        Bulk add tag
      </button>
      <button type="button" onClick={() => onSetIcon('x')}>
        Bulk set icon
      </button>
      <button type="button" onClick={onClear}>
        Clear bulk selection
      </button>
    </div>
  )
}))

const note = {
  id: 'note-1',
  title: 'Folder Note',
  emoji: 'x',
  tags: ['work']
}

// Task/inbox rows, as `NoteWithProperties` looks under tag scope (`kind`
// absent means 'note' — see use-folder-view.ts).
const taskRow = {
  id: 'task-1',
  title: 'Tag Task',
  emoji: null,
  tags: ['work'],
  kind: 'task' as const
}

const inboxRow = {
  id: 'inbox-1',
  title: 'Tag Inbox Item',
  emoji: null,
  tags: ['work'],
  kind: 'inbox' as const
}

// A second plain note row, used to prove a selection that stays fully
// visible across a filter change is left alone (pruning must not be
// over-eager).
const secondNote = {
  id: 'note-2',
  title: 'Second Folder Note',
  emoji: null,
  tags: ['work']
}

describe('FolderViewPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note]
    mocks.folderState.serverTotal = undefined
    mocks.folderState.summaries = {}
    mocks.folderState.hasMore = false
    mocks.getActiveTab.mockReturnValue({ id: 'folder-tab' })
    mocks.activeTab = { id: 'tab-1' }
    mocks.renamedHandler = null
    mocks.deletedHandler = null
    mocks.createNote.mockResolvedValue({
      success: true,
      note: { id: 'new-note', title: 'Untitled' }
    })
    mocks.moveNote.mockResolvedValue({ success: true })
    mocks.deleteNote.mockResolvedValue({ success: true })
  })

  it('keeps incremental pagination on demand for unsorted and modified ASC views instead of draining on mount', () => {
    mocks.folderState.hasMore = true
    mocks.folderState.serverTotal = 2150
    const first = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />
    )

    expect(mocks.loadMore).not.toHaveBeenCalled()
    expect(mocks.loadAll).not.toHaveBeenCalled()
    expect(screen.getByText('2150 notes')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Load more rows' }))
    expect(mocks.loadMore).toHaveBeenCalledTimes(1)
    first.unmount()

    mocks.loadMore.mockClear()
    mocks.loadAll.mockClear()
    mocks.folderState.activeView = {
      id: 'modified-asc',
      name: 'Modified ASC',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [{ property: 'modified', direction: 'asc' }],
      showSummaries: false
    }
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />)
    expect(mocks.loadAll).not.toHaveBeenCalled()
    expect(mocks.loadMore).not.toHaveBeenCalled()
  })

  it('bulk-loads remaining pages when sort order diverges from server modified ASC or when client-side filter, groupBy, summary, or formula sort is active', () => {
    mocks.folderState.hasMore = true
    mocks.folderState.activeView = {
      id: 'title-asc',
      name: 'Default',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [{ property: 'title', direction: 'asc' }],
      showSummaries: false
    }
    const titleSorted = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />
    )
    expect(mocks.loadAll).toHaveBeenCalledTimes(1)
    expect(mocks.loadMore).not.toHaveBeenCalled()
    titleSorted.unmount()

    mocks.loadAll.mockClear()
    mocks.folderState.activeView = {
      id: 'modified-desc',
      name: 'Newest First',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [{ property: 'modified', direction: 'desc' }],
      showSummaries: false
    }
    const modDesc = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />
    )
    expect(mocks.loadAll).toHaveBeenCalledTimes(1)
    modDesc.unmount()

    mocks.loadAll.mockClear()
    mocks.folderState.activeView = {
      id: 'filtered',
      name: 'Filtered',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      filters: 'status == "done"',
      order: [],
      showSummaries: false
    }
    const first = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />
    )
    expect(mocks.loadAll).toHaveBeenCalledTimes(1)
    expect(mocks.loadMore).not.toHaveBeenCalled()
    first.unmount()

    mocks.loadAll.mockClear()
    mocks.folderState.activeView = {
      id: 'grouped',
      name: 'Grouped',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      groupBy: { property: 'folder', direction: 'asc' },
      order: [],
      showSummaries: false
    }
    const second = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />
    )
    expect(mocks.loadAll).toHaveBeenCalledTimes(1)
    second.unmount()

    mocks.loadAll.mockClear()
    mocks.folderState.summaries = { wordCount: { type: 'sum' } }
    mocks.folderState.activeView = {
      id: 'summaries',
      name: 'Summaries',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [],
      showSummaries: true
    }
    const third = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />
    )
    expect(mocks.loadAll).toHaveBeenCalledTimes(1)
    third.unmount()

    mocks.loadAll.mockClear()
    mocks.folderState.summaries = {}
    mocks.folderState.activeView = {
      id: 'formula-sorted',
      name: 'Formula Sorted',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [{ property: 'formula.score', direction: 'desc' }],
      showSummaries: false
    }
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />)
    expect(mocks.loadAll).toHaveBeenCalledTimes(1)
  })

  it('does not load more once every page is in', () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />)
    expect(mocks.loadMore).not.toHaveBeenCalled()
    expect(mocks.loadAll).not.toHaveBeenCalled()
  })

  it('drives the standard folder table workflows', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />)

    expect(screen.getByText('Plans')).toBeInTheDocument()
    expect(screen.getByText('Folder Note')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open note' }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'note-1', title: 'Folder Note' }),
      { reuseActiveTab: true }
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open child folder' }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'folder', entityId: 'Work/Plans/Child' }),
      { reuseActiveTab: true }
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open tag' }))
    expect(mocks.openSidebarItem).toHaveBeenCalledWith({
      type: 'tag',
      title: 'work',
      path: '/tags/work',
      entityId: 'work',
      color: 'blue'
    })

    fireEvent.click(screen.getByRole('button', { name: 'Remove tag' }))
    expect(mocks.updateNoteHeaderTags).toHaveBeenCalledWith('note-1', { remove: ['work'] })

    fireEvent.click(screen.getByRole('button', { name: 'Update property' }))
    expect(mocks.updateNoteProperty).toHaveBeenCalledWith('note-1', 'rating', 5)

    fireEvent.click(screen.getByRole('button', { name: 'Create table note' }))
    await waitFor(() =>
      expect(mocks.createNote).toHaveBeenCalledWith({ title: 'New note', folder: 'Work/Plans' })
    )
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'new-note' }),
        { reuseActiveTab: true }
      )
    )

    fireEvent.click(screen.getByRole('button', { name: 'Clear table filters' }))
    expect(mocks.updateFilters).toHaveBeenCalledWith(undefined)
  })

  it('shows a chart as tab state without writing it into the saved view', async () => {
    // #given a note rated today
    mocks.folderState.notes = [
      {
        ...note,
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        properties: { rating: 4 }
      }
    ]
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />)

    // #when the layout switches to Chart and a property is picked
    await userEvent.click(screen.getByRole('button', { name: 'editor.chart.layout' }))
    expect(await screen.findByTestId('folder-chart')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('option', { name: /rating/ }))

    // #then the chart draws and the folder's view config is untouched
    expect(await screen.findByText('editor.chart.average')).toBeInTheDocument()
    expect(mocks.updateView).not.toHaveBeenCalled()

    // #and leaving it for a list writes only the list
    await userEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsFolderViewViewSwitcher.list' })
    )
    expect(screen.queryByTestId('folder-chart')).toBeNull()
    expect(mocks.updateView).toHaveBeenCalledWith({ type: 'list' })
  })

  it('drives view toolbar and destructive dialogs', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work/Plans' }} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add view' }))
    expect(mocks.addView).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Change columns' }))
    expect(mocks.updateColumns).toHaveBeenCalledWith([])

    fireEvent.click(screen.getByRole('button', { name: 'Add formula' }))
    expect(mocks.addFormula).toHaveBeenCalledWith({ id: 'f1' })

    fireEvent.click(screen.getByRole('button', { name: 'Delete note' }))
    fireEvent.click(screen.getByRole('button', { name: 'button.delete' }))
    await waitFor(() => expect(mocks.removeNotesOptimistically).toHaveBeenCalledWith(['note-1']))
    expect(mocks.deleteNote).toHaveBeenCalledWith('note-1')

    fireEvent.click(screen.getByRole('button', { name: 'Move note' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
    await waitFor(() => expect(mocks.moveNote).toHaveBeenCalledWith('note-1', 'Archive'))
  })

  it.each(['grid', 'list'])('sorts the %s layout by the view order', (type) => {
    // #given a view sorted by title, descending, over notes loaded in another order
    mocks.folderState.activeView = {
      id: 'default',
      name: 'Default',
      type,
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      order: [{ property: 'title', direction: 'desc' }],
      showSummaries: false
    }
    mocks.folderState.notes = ['Apple', 'Cherry', 'Banana'].map((title) => ({
      ...note,
      id: title,
      title,
      tags: [],
      folder: 'Work',
      created: '2026-01-01T00:00:00.000Z',
      modified: '2026-01-01T00:00:00.000Z',
      wordCount: 0,
      properties: {}
    }))

    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    // #then the cards follow the view order
    const titles = screen
      .getAllByText(/^(Apple|Cherry|Banana)$/)
      .map((element) => element.textContent)
    expect(titles).toEqual(['Cherry', 'Banana', 'Apple'])
  })

  it('renders grouped, loading, error, and not-found states', async () => {
    mocks.folderState.activeView = {
      id: 'grouped',
      name: 'Grouped',
      columns: [{ id: 'title', displayName: 'Title', width: 150 }],
      groupBy: { columnId: 'rating' },
      showSummaries: false
    }
    const { rerender } = renderWithProviders(
      <FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open grouped note' }))
    expect(mocks.openTab).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'note-1' }), {
      reuseActiveTab: true
    })

    mocks.folderState.activeView = null
    mocks.folderState.isLoading = true
    rerender(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0)

    mocks.folderState.isLoading = false
    mocks.folderState.error = 'No folder'
    rerender(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry folder' }))
    expect(mocks.refresh).toHaveBeenCalled()

    mocks.folderState.error = null
    mocks.folderState.folderNotFound = true
    rerender(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Go back folder' }))
    expect(mocks.closeTab).toHaveBeenCalledWith('folder-tab')
  })
})

describe('FolderViewPage tag scope', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note]
    mocks.activeTab = { id: 'tab-1' }
    mocks.renamedHandler = null
    mocks.deletedHandler = null
    mocks.createNote.mockResolvedValue({
      success: true,
      note: { id: 'new-note', title: 'Untitled' }
    })
  })

  it('renders the tag chip and item count instead of a breadcrumb', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)
    expect(await screen.findByText('araba')).toBeInTheDocument()
  })

  it('still renders a folder breadcrumb under folder scope', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'projects' }} />)
    expect(await screen.findByText('projects')).toBeInTheDocument()
  })

  it('segments a hierarchical tag into its parts', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba/lastik' }} />)
    expect(await screen.findByText('araba')).toBeInTheDocument()
    expect(screen.getByText('lastik')).toBeInTheDocument()
  })

  /** The tag tab `tag-tab` in the `right` pane, while `tab-1` is the active tab. */
  function renderTagTab(tag: string): void {
    renderWithProviders(
      <TabIdentityProvider tabId="tag-tab" groupId="right" entityId={tag}>
        <FolderViewPage scope={{ kind: 'tag', tag }} />
      </TabIdentityProvider>
    )
  }

  it('closes the tab when the tag is renamed from another window', async () => {
    renderTagTab('araba')
    await screen.findByText('araba')

    mocks.renamedHandler?.({ oldName: 'araba', newName: 'oto' })

    await waitFor(() => expect(mocks.closeTab).toHaveBeenCalledWith('tag-tab', 'right'))
  })

  it('does not close the tab when a different tag is renamed', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)
    await screen.findByText('araba')

    mocks.renamedHandler?.({ oldName: 'other', newName: 'oto' })

    expect(mocks.closeTab).not.toHaveBeenCalled()
  })

  // Split view: the active tab is the other pane's, which a delete of this tag leaves open.
  it('closes its own tab, not the active one, when the tag is deleted from another window', async () => {
    renderTagTab('araba')
    await screen.findByText('araba')

    mocks.deletedHandler?.({ tag: 'araba' })

    await waitFor(() => expect(mocks.closeTab).toHaveBeenCalledWith('tag-tab', 'right'))
    expect(mocks.closeTab).toHaveBeenCalledTimes(1)
  })

  it('does not close the tab when a different tag is deleted', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)
    await screen.findByText('araba')

    mocks.deletedHandler?.({ tag: 'other' })

    expect(mocks.closeTab).not.toHaveBeenCalled()
  })

  it('applies the scoped tag to a note created from the header', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(screen.getByRole('button', { name: 'Create table note' }))

    await waitFor(() =>
      expect(mocks.createNote).toHaveBeenCalledWith(expect.objectContaining({ tags: ['araba'] }))
    )
  })
})

describe('FolderViewPage tag scope row opening by kind', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note, taskRow, inboxRow]
    mocks.activeTab = { id: 'tab-1' }
  })

  it('opens a note row through sidebar navigation, not a plain tab', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Open note' }))

    expect(mocks.openSidebarItem).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'note-1', title: 'Folder Note' })
    )
    expect(mocks.openTab).not.toHaveBeenCalled()
  })

  it('opens a task row in the Tasks page with no selectedProjectId', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Open task row' }))

    expect(mocks.openSidebarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tasks',
        viewState: expect.objectContaining({ openTaskId: 'task-1' })
      })
    )
    const [item] = mocks.openSidebarItem.mock.calls[0]
    expect(item.viewState).not.toHaveProperty('selectedProjectId')
  })

  it('opens an inbox row with a fresh focus token on every open', async () => {
    // Real Date.now() resolution (1ms) could tie two back-to-back clicks on
    // a fast machine — spy with a strictly-increasing counter so the "fresh
    // token" assertion is deterministic, not a timing race.
    let now = 0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => ++now)

    try {
      renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)
      const openInboxButton = await screen.findByRole('button', { name: 'Open inbox row' })

      await userEvent.click(openInboxButton)
      await userEvent.click(openInboxButton)

      expect(mocks.openSidebarItem).toHaveBeenCalledTimes(2)
      expect(mocks.openSidebarItem).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          type: 'inbox',
          viewState: expect.objectContaining({ focusInboxItemId: 'inbox-1' })
        })
      )
      const [first, second] = mocks.openSidebarItem.mock.calls.map(
        (call) => call[0].viewState.focusedAt
      )
      expect(first).toBeDefined()
      expect(second).not.toBe(first)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('still opens a folder-scope row as a plain tab, not via sidebar navigation', async () => {
    mocks.folderState.notes = [note]
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Open note' }))

    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'note-1' }),
      { reuseActiveTab: true }
    )
    expect(mocks.openSidebarItem).not.toHaveBeenCalled()
  })
})

describe('FolderViewPage locked filter condition', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note]
  })

  it('passes a locked tag condition to the filter builder under tag scope', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    expect(await screen.findByTestId('locked-condition')).toBeInTheDocument()
  })

  it('passes no locked condition under folder scope', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    await screen.findByText('Folder Note')
    expect(screen.queryByTestId('locked-condition')).not.toBeInTheDocument()
  })
})

describe('FolderViewPage bulk action bar wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note, taskRow]
  })

  it('passes the live scope and the actual selected rows (not stale/partial) to the bulk bar', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select mixed rows' }))

    expect(await screen.findByTestId('bulk-scope-kind')).toHaveTextContent('tag')
    const selectedRowsJson = screen.getByTestId('bulk-selected-rows').textContent
    expect(JSON.parse(selectedRowsJson ?? '[]')).toEqual([
      { id: 'note-1', emoji: 'x' },
      { id: 'task-1', kind: 'task', emoji: null }
    ])
  })

  it('does not render a scope for the bulk bar under folder scope', async () => {
    mocks.folderState.notes = [note]
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select note' }))

    expect(await screen.findByTestId('bulk-scope-kind')).toHaveTextContent('folder')
  })
})

describe('FolderViewPage tag mutations stay note-only', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note, taskRow, inboxRow]
  })

  it('bulk add tag hits the note IPC once per note row and never with a task or inbox id', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select mixed rows' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk add tag' }))

    await waitFor(() =>
      expect(mocks.updateNoteHeaderTags).toHaveBeenCalledWith('note-1', { add: ['urgent'] })
    )
    expect(mocks.updateNoteHeaderTags).toHaveBeenCalledTimes(1)
    expect(mocks.updateNoteHeaderTags).not.toHaveBeenCalledWith('task-1', expect.anything())
    expect(mocks.updateNoteHeaderTags).not.toHaveBeenCalledWith('inbox-1', expect.anything())
  })

  it('removing a tag chip on a task row does not touch the note IPC', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove tag on task row' }))

    expect(mocks.updateNoteHeaderTags).not.toHaveBeenCalled()
  })

  it('removing a tag chip on an inbox row does not touch the note IPC', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove tag on inbox row' }))

    expect(mocks.updateNoteHeaderTags).not.toHaveBeenCalled()
  })

  it('still removes a tag chip on a note row under tag scope', async () => {
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove tag' }))

    expect(mocks.updateNoteHeaderTags).toHaveBeenCalledWith('note-1', { remove: ['work'] })
  })

  it('still bulk adds a tag to every selected row under folder scope', async () => {
    mocks.folderState.notes = [note, secondNote]
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select two notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk add tag' }))

    await waitFor(() =>
      expect(mocks.updateNoteHeaderTags).toHaveBeenCalledWith('note-1', { add: ['urgent'] })
    )
    expect(mocks.updateNoteHeaderTags).toHaveBeenCalledWith('note-2', { add: ['urgent'] })
    expect(mocks.updateNoteHeaderTags).toHaveBeenCalledTimes(2)
  })
})

describe('FolderViewPage bulk set icon', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.updateNoteIcons.mockImplementation(
      async (changes: Array<{ noteId: string; emoji: string | null }>) =>
        changes.map(({ noteId }) => ({ noteId, emoji: `was-${noteId}` }))
    )
  })

  it('writes only the notes whose icon changes and offers an Undo that replays the old icons', async () => {
    mocks.folderState.notes = [note, secondNote]
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select two notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk set icon' }))

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledTimes(1))
    expect(mocks.updateNoteIcons.mock.calls).toEqual([[[{ noteId: 'note-2', emoji: 'x' }]]])

    const [message, options] = mocks.toastSuccess.mock.calls[0] as [
      unknown,
      { action: { onClick: () => void } }
    ]
    expect(message).toBe(1)
    options.action.onClick()
    expect(mocks.updateNoteIcons.mock.calls[1]).toEqual([
      [{ noteId: 'note-2', emoji: 'was-note-2' }]
    ])
  })

  it('skips a task row in a mixed selection', async () => {
    mocks.folderState.notes = [{ ...note, emoji: null }, taskRow]
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select mixed rows' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk set icon' }))

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledTimes(1))
    expect(mocks.updateNoteIcons.mock.calls).toEqual([[[{ noteId: 'note-1', emoji: 'x' }]]])
  })

  it('skips a PDF row, whose metadata the main process refuses to write', async () => {
    mocks.folderState.notes = [
      { ...note, emoji: null },
      { ...secondNote, fileType: 'pdf' }
    ]
    renderWithProviders(<FolderViewPage scope={{ kind: 'folder', path: 'Work' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select two notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk set icon' }))

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledTimes(1))
    expect(mocks.updateNoteIcons.mock.calls).toEqual([[[{ noteId: 'note-1', emoji: 'x' }]]])
  })
})

describe('FolderViewPage stale selection after a filter change', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderState.isLoading = false
    mocks.folderState.error = null
    mocks.folderState.folderNotFound = false
    mocks.folderState.activeView = null
    mocks.folderState.notes = [note, taskRow]
    mocks.deleteNote.mockResolvedValue({ success: true })
    mocks.moveNote.mockResolvedValue({ success: true })
  })

  it('refuses to delete a row that vanished from view after a filter change drops it', async () => {
    const { rerender } = renderWithProviders(
      <FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />
    )

    // Mixed selection: a note row and a task row. Delete would be disabled
    // by BulkActionBar's own guard at this point (not exercised here, since
    // the mock bar always renders its buttons).
    fireEvent.click(await screen.findByRole('button', { name: 'Select mixed rows' }))

    // Filter change drops the task row — `notes` shrinks reactively, as
    // use-folder-view.ts applies filters client-side. `task-1` is still in
    // `selectedRowIds` at this point.
    mocks.folderState.notes = [note]
    rerender(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Bulk delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'button.delete' }))

    await waitFor(() => expect(mocks.deleteNote).toHaveBeenCalledWith('note-1'))
    expect(mocks.deleteNote).not.toHaveBeenCalledWith('task-1')
  })

  it('refuses to move a row that vanished from view after a filter change drops it', async () => {
    const { rerender } = renderWithProviders(
      <FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Select mixed rows' }))

    mocks.folderState.notes = [note]
    rerender(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Bulk move' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm move' }))

    await waitFor(() => expect(mocks.moveNote).toHaveBeenCalledWith('note-1', 'Archive'))
    expect(mocks.moveNote).not.toHaveBeenCalledWith('task-1', 'Archive')
  })

  it('keeps a selection intact across an unrelated filter change (pruning is not over-eager)', async () => {
    mocks.folderState.notes = [note, secondNote, taskRow]
    const { rerender } = renderWithProviders(
      <FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Select two notes' }))

    // Unrelated filter change drops only the task row — both selected notes
    // stay visible, so their selection must survive untouched.
    mocks.folderState.notes = [note, secondNote]
    rerender(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Bulk delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'button.delete' }))

    await waitFor(() => expect(mocks.deleteNote).toHaveBeenCalledWith('note-1'))
    expect(mocks.deleteNote).toHaveBeenCalledWith('note-2')
  })

  it('brings back a note the user kept, and says why', async () => {
    mocks.folderState.notes = [note, secondNote]
    mocks.deleteNote.mockImplementation(async (id: string) =>
      id === 'note-2' ? { success: false, error: 'The note was kept.' } : { success: true }
    )
    renderWithProviders(<FolderViewPage scope={{ kind: 'tag', tag: 'araba' }} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select two notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'button.delete' }))

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('The note was kept.'))
    expect(mocks.refresh).toHaveBeenCalled()
  })
})
