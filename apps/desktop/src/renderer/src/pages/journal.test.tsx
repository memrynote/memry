import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands, events } from '../../../generated/bindings'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { JournalPage } from './journal'
import React from 'react'
import type { VaultLockState } from '@memry/contracts/vault-locks-api'
import { toast } from 'sonner'
import type * as BacklinksModule from '@/components/note/backlinks'
import type * as SyncServiceModule from '@/services/sync-service'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { beginVaultSwitch, resetVaultSwitchState } from '@/lib/vault-switch-state'

const mocks = vi.hoisted(() => ({
  downloadNoteFiles: vi.fn(),
  isDayExcluded: false,
  databaseReadOnly: false,
  openTab: vi.fn(),
  activeTab: {
    type: 'journal',
    viewState: { date: '2026-01-15' }
  } as any,
  openSettingsModal: vi.fn(),
  /** The tab actions `useTabViewState` reads the tab's view state through; `null`: none. */
  tabActions: null as any,
  updateContent: vi.fn(),
  updateTags: vi.fn(),
  updateInlineTags: vi.fn(),
  forceReload: vi.fn(),
  retrySave: vi.fn(),
  dismissSaveError: vi.fn(),
  updateEntry: vi.fn(),
  bookmarksToggle: vi.fn(),
  readBookmark: vi.fn(),
  deleteEntry: vi.fn(),
  resolveWikiLink: vi.fn(),
  handlePropertyChange: vi.fn(),
  handleAddProperty: vi.fn(),
  handleDeleteProperty: vi.fn(),
  handlePropertyNameChange: vi.fn(),
  handlePropertyOrderChange: vi.fn(),
  setPropertiesCollapsed: vi.fn(),
  togglePropertiesCollapsed: vi.fn(),
  saveError: null as string | null,
  entryError: null as string | null,
  externalUpdateCount: 0,
  /** `undefined`: the open tab's date, as a loaded day reports it. */
  loadedForDate: undefined as string | null | undefined,
  contentAreaMounts: 0,
  contentAreaProps: null as any,
  propertySectionOptions: null as any,
  vaultConfig: { journalFolder: 'Journal', journalDateFormat: 'YYYY-MM-DD' } as any,
  heatmapYears: [] as number[],
  heatmapByYear: {
    2025: [{ date: '2025-12-21', level: 2, characterCount: 300 }],
    2026: [{ date: '2026-01-15', level: 2, characterCount: 7 }]
  } as Record<number, Array<{ date: string; level: number; characterCount: number }>>,
  noHeatmap: [] as Array<{ date: string; level: number; characterCount: number }>,
  yearStats: [{ month: 1, entryCount: 1, totalCharacterCount: 7, averageLevel: 2 }],
  entry: null as any,
  baseEntry: {
    id: 'j2026-01-15',
    date: '2026-01-15',
    content: '# Today',
    tags: ['work'],
    wordCount: 2,
    characterCount: 7,
    createdAt: '2026-01-15T08:00:00.000Z',
    modifiedAt: '2026-01-15T09:00:00.000Z'
  } as any,
  findInPage: {
    isOpen: true,
    query: 'today',
    matchCount: 1,
    currentIndex: 0,
    inputRef: { current: null },
    setQuery: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    close: vi.fn()
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string, values?: Record<string, unknown>) => values?.target ?? key })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(() => 'toast-id'),
    info: vi.fn(),
    dismiss: vi.fn()
  }
}))

vi.mock('@/contexts/tabs', () => ({
  // The page reads its date off ITS OWN tab now, not off the globally active
  // one, so the mocked session has to actually contain the tab.
  useTabs: () => ({
    openTab: mocks.openTab,
    state: {
      activeGroupId: 'group-1',
      tabGroups: {
        'group-1': { activeTabId: 'tab-1', tabs: [{ id: 'tab-1', ...mocks.activeTab }] }
      }
    }
  }),
  useTabSelector: (selector: (state: unknown) => unknown) =>
    selector({
      activeGroupId: 'group-1',
      tabGroups: {
        'group-1': { activeTabId: 'tab-1', tabs: [{ id: 'tab-1', ...mocks.activeTab }] }
      }
    }),
  useActiveTab: () => mocks.activeTab,
  useTabActions: () => ({ openTab: mocks.openTab }),
  useTabActionsOptional: () => mocks.tabActions
}))

vi.mock('@/contexts/tabs/tab-identity', () => ({
  useTabIdentity: () => ({ tabId: 'tab-1', groupId: 'group-1' })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ open: mocks.openSettingsModal })
}))

vi.mock('@/hooks/use-journal', () => ({
  useJournalEntry: () => ({
    entry: mocks.entry,
    isLoading: false,
    loadedForDate:
      mocks.loadedForDate === undefined
        ? (mocks.activeTab.viewState?.date ?? '2026-01-15')
        : mocks.loadedForDate,
    error: mocks.entryError,
    saveError: mocks.saveError,
    externalUpdateCount: mocks.externalUpdateCount,
    updateContent: mocks.updateContent,
    updateTags: mocks.updateTags,
    updateInlineTags: mocks.updateInlineTags,
    forceReload: mocks.forceReload,
    retrySave: mocks.retrySave,
    dismissSaveError: mocks.dismissSaveError,
    deleteEntry: mocks.deleteEntry
  }),
  useJournalHeatmap: (year: number) => {
    mocks.heatmapYears.push(year)
    return { data: mocks.heatmapByYear[year] ?? mocks.noHeatmap }
  },
  useMonthEntries: () => ({
    data: [{ date: '2026-01-15', preview: 'Today', characterCount: 7 }]
  }),
  useSameDayEntries: () => ({ entries: [], error: null }),
  useYearStats: () => ({ data: mocks.yearStats })
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteLinksQuery: () => ({
    incoming: [
      {
        sourceId: 'note-1',
        sourceTitle: 'Source Note',
        sourcePath: 'notes/Work/source.md',
        contexts: [{ snippet: 'See [[journal]]', linkStart: 4, linkEnd: 15 }]
      },
      {
        sourceId: 'j2026-01-14',
        sourceTitle: 'Yesterday',
        sourcePath: 'notes/Journal/2026-01-14.md',
        contexts: []
      },
      // Same sourceId as the first entry, but referenced through a relation
      // property instead of a wikilink — the two must resolve to different
      // `id`s (see backlinkId in components/note/backlinks/types.ts), or
      // BacklinksSection would key two sibling cards identically.
      {
        sourceId: 'note-1',
        sourceTitle: 'Source Note',
        sourcePath: 'notes/Work/source.md',
        contexts: [],
        via: { kind: 'property', propertyName: 'father' }
      }
    ],
    outgoing: [{ sourceId: 'j2026-01-15', targetId: 'note-2', targetTitle: 'Linked Note' }],
    isLoading: false
  }),
  useNoteTagsQuery: () => ({
    tags: [
      { tag: 'work', color: 'blue' },
      { tag: 'life', color: 'red' }
    ]
  }),
  useNoteMutations: () => ({
    createNote: { mutateAsync: vi.fn() }
  })
}))

vi.mock('@/hooks/use-active-heading', () => ({
  useActiveHeading: () => ({ activeHeadingId: 'h1' })
}))

vi.mock('@/hooks/use-properties-collapsed', () => ({
  usePropertiesCollapsed: () => [
    false,
    mocks.togglePropertiesCollapsed,
    mocks.setPropertiesCollapsed
  ]
}))

vi.mock('@/hooks/use-property-section', () => ({
  usePropertySection: (options: unknown) => {
    mocks.propertySectionOptions = options
    return {
      properties: [
        { id: 'p-date', name: 'date', value: '2026-01-15', type: 'date' },
        { id: 'p-mood', name: 'mood', value: 'focused', type: 'text' }
      ],
      newlyAddedPropertyId: null,
      handlePropertyChange: mocks.handlePropertyChange,
      handleAddProperty: mocks.handleAddProperty,
      handleDeleteProperty: mocks.handleDeleteProperty,
      handlePropertyNameChange: mocks.handlePropertyNameChange,
      handlePropertyOrderChange: mocks.handlePropertyOrderChange
    }
  }
}))

vi.mock('@/hooks/use-database-read-only', () => ({
  useDatabaseReadOnly: () => mocks.databaseReadOnly
}))

vi.mock('@/hooks/use-vault-config', () => ({
  useVaultConfig: () => mocks.vaultConfig
}))

// The real lock store, fed the way Rust feeds it (through the bindings mock of
// tests/setup-dom.ts): the list at the first subscriber, then each change event.
const lockBroadcasts: Array<(state: VaultLockState) => void> = []
vi.spyOn(commands, 'vaultLocksList').mockResolvedValue({ notes: [], folders: [] })
const lockSet = vi.spyOn(commands, 'vaultLocksSet')
vi.spyOn(events.vaultLocksChangedEvent, 'listen').mockImplementation(async (handler) => {
  lockBroadcasts.push((payload) => handler({ id: 1, event: 'vault-locks-changed-event', payload }))
  return () => {}
})

function broadcastLocks(state: VaultLockState): void {
  act(() => {
    for (const callback of lockBroadcasts) callback(state)
  })
}

vi.mock('@/hooks/use-journal-settings', () => ({
  useJournalSettings: () => ({ settings: { showStatsFooter: true }, isLoading: false })
}))

vi.mock('@/hooks/use-editor-settings', () => ({
  EDITOR_NORMAL_CONTENT_WIDTH: '640px',
  useEditorSettings: () => ({ settings: { toolbarMode: 'sticky', width: 'normal' } })
}))

vi.mock('@/hooks/use-find-in-page', () => ({
  useFindInPage: () => mocks.findInPage
}))

vi.mock('@/lib/wikilink-resolver', () => ({
  resolveWikiLink: mocks.resolveWikiLink
}))

vi.mock('@/lib/excluded-notes-store', () => ({
  useIsNoteExcluded: () => mocks.isDayExcluded
}))

vi.mock('@/components/find-bar/find-bar', () => ({
  FindBar: ({ query, onQueryChange, onNext, onPrev, onClose }: any) => (
    <div data-testid="find-bar">
      {query}
      <button onClick={() => onQueryChange('next')}>query</button>
      <button onClick={onNext}>next match</button>
      <button onClick={onPrev}>prev match</button>
      <button onClick={onClose}>close find</button>
    </div>
  )
}))

// Its read-only bodies pull BlockNote and react-pdf, which need DOMMatrix jsdom lacks.
vi.mock('@/components/journal/journal-past-years', () => ({ JournalPastYears: () => null }))

vi.mock('@/components/journal', () => ({
  JournalErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  JournalBreadcrumb: ({
    onMonthClick,
    onYearClick,
    onTodayClick,
    onPreviousDay,
    onNextDay
  }: any) => (
    <div data-testid="breadcrumb">
      <button onClick={onPreviousDay}>prev day</button>
      <button onClick={onNextDay}>next day</button>
      <button onClick={() => onMonthClick(2026, 0)}>month</button>
      <button onClick={() => onYearClick(2026)}>year</button>
      <button onClick={onTodayClick}>today</button>
    </div>
  ),
  JournalHeaderActions: ({
    onPrevious,
    onNext,
    onToggleFullWidth,
    isBookmarked,
    onBookmarkToggle,
    onVersionHistory,
    onExport,
    onOpenSettings,
    onMenuAction,
    lockAction
  }: any) => (
    <div data-testid="header-actions">
      {lockAction && <button onClick={() => onMenuAction?.('lock')}>{lockAction} entry</button>}
      <button onClick={onPrevious}>header prev</button>
      <button onClick={onNext}>header next</button>
      <button onClick={onToggleFullWidth}>width</button>
      <button onClick={onBookmarkToggle}>
        {isBookmarked ? 'Remove bookmark' : 'Add bookmark'}
      </button>
      <button onClick={onVersionHistory}>history</button>
      <button onClick={onExport}>export</button>
      <button onClick={onOpenSettings}>settings</button>
      <button onClick={() => onMenuAction?.('delete')}>delete entry</button>
    </div>
  ),
  JournalDateDisplay: ({ viewState }: any) => (
    <div data-testid="date-display">{viewState.type}</div>
  ),
  JournalStatsFooter: ({ wordCount, characterCount }: any) => (
    <div data-testid="stats-footer">
      {wordCount}:{characterCount}
    </div>
  ),
  JournalMonthView: ({ year, month, heatmapData, onDayClick }: any) => (
    <div data-testid="month-view">
      {year}:{month}
      <span data-testid="month-heatmap">
        {heatmapData.map((e: { date: string }) => e.date).join(',')}
      </span>
      <button onClick={() => onDayClick('2026-01-20')}>open day</button>
    </div>
  ),
  JournalYearView: ({ year, monthStats, onMonthClick }: any) => (
    <div data-testid="year-view">
      {year}
      <span data-testid="year-dots">
        {monthStats.map((s: { activityDots: number[] }) => s.activityDots.join('')).join('|')}
      </span>
      <button onClick={() => onMonthClick(2)}>open month</button>
    </div>
  )
}))

// The in-page agent review mounts a real BlockNote editor; these tests cover
// the page with no agent edit pending.
vi.mock('@/components/note/agent-review', () => ({
  AgentReviewSurface: () => null,
  useAgentBodyReview: () => null
}))

vi.mock('@/components/note', () => ({
  ContentArea: (props: any) => {
    const {
      initialContent,
      placeholder,
      externalContentRevision,
      onMarkdownChange,
      onLinkClick,
      onInternalLinkClick,
      onHeadingsChange,
      focusAtEndRef
    } = props
    mocks.contentAreaProps = props
    focusAtEndRef.current = vi.fn()
    // Counting mounts (not renders) is the whole point: an external update must
    // reach the live editor as a prop, never as a fresh editor instance.
    React.useEffect(() => {
      mocks.contentAreaMounts += 1
    }, [])
    return (
      <div
        data-testid="content-area"
        data-external-revision={String(externalContentRevision ?? 'none')}
      >
        {initialContent}:{placeholder}
        <div
          data-testid="blocknote-editor"
          contentEditable
          suppressContentEditableWarning
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- test stub of a contentEditable editor, which is focusable
          tabIndex={0}
        >
          BlockNote editor
        </div>
        <button onClick={() => onMarkdownChange('updated')}>edit markdown</button>
        <button onClick={() => onLinkClick('https://memry.test')}>external link</button>
        <button onClick={() => onInternalLinkClick('Linked Note')}>internal link</button>
        <button onClick={() => onInternalLinkClick('#Intro')}>same-entry heading link</button>
        <button
          onClick={() => onHeadingsChange([{ id: 'h1', level: 1, text: 'Intro', position: 0 }])}
        >
          headings
        </button>
        {/* The heading block, as BlockNote renders it: inside the editor, not
            loose in the document. Both jump paths look it up through the page's
            own container ref, so a node outside it must NOT be found. */}
        <div data-id="h1">Intro</div>
      </div>
    )
  }
}))

vi.mock('@/components/note/backlinks', async (importOriginal) => ({
  ...(await importOriginal<typeof BacklinksModule>()),
  BacklinksSection: ({ backlinks, onBacklinkClick }: any) => (
    <div data-testid="backlinks">
      {backlinks.map((backlink: any) => (
        <button
          key={backlink.id}
          data-id={backlink.id}
          onClick={() => onBacklinkClick(backlink.noteId)}
        >
          {backlink.noteTitle}
        </button>
      ))}
    </div>
  )
}))

vi.mock('@/components/note/tags-row', () => ({
  TagsRow: ({ tags, onAddTag, onCreateTag, onRemoveTag, disabled }: any) => (
    <div data-testid="tags-row" data-disabled={String(!!disabled)}>
      {tags.map((tag: any) => tag.name).join(',')}
      <button onClick={() => onAddTag('life')}>add tag</button>
      <button onClick={() => onCreateTag('new', 'green')}>create tag</button>
      <button onClick={() => onRemoveTag('work')}>remove tag</button>
    </div>
  )
}))

vi.mock('@/components/note/info-section', () => ({
  InfoSection: ({ properties, onAddProperty, onToggleExpand, disabled }: any) => (
    <div data-testid="info-section" data-disabled={String(!!disabled)}>
      {properties.map((property: any) => property.name).join(',')}
      <button onClick={() => onAddProperty({ name: 'energy', type: 'text' })}>add property</button>
      <button onClick={onToggleExpand}>collapse props</button>
    </div>
  )
}))

vi.mock('@/components/note/ghost-affordance-row', () => ({
  GhostAffordanceRow: ({ onAddTag, onCreateTag, onAddProperty, disabled }: any) => (
    <div data-testid="ghost-row" data-disabled={String(!!disabled)}>
      <button onClick={() => onAddTag('life')}>ghost tag</button>
      <button onClick={() => onCreateTag('ghost', 'stone')}>ghost create</button>
      <button onClick={() => onAddProperty({ name: 'focus', type: 'text' })}>ghost prop</button>
    </div>
  )
}))

vi.mock('@/components/shared', () => ({
  OutlineInfoPanel: ({ headings, onHeadingClick, activeHeadingId, stats }: any) => (
    <div data-testid="outline">
      {activeHeadingId}:{stats?.wordCount}
      {headings.map((heading: any) => (
        <button key={heading.id} onClick={() => onHeadingClick(heading.id)}>
          {heading.text}
        </button>
      ))}
    </div>
  )
}))

vi.mock('@/services/sync-service', async (importOriginal) => ({
  ...(await importOriginal<typeof SyncServiceModule>()),
  syncService: { downloadNoteFiles: mocks.downloadNoteFiles },
  onSyncStatusChanged: () => () => undefined
}))

vi.mock('@/services/bookmarks-service', () => ({
  bookmarksService: { toggle: mocks.bookmarksToggle, isBookmarked: mocks.readBookmark },
  onBookmarkCreated: () => () => undefined,
  onBookmarkDeleted: () => () => undefined
}))

vi.mock('@/services/journal-service', () => ({
  journalService: { updateEntry: mocks.updateEntry }
}))

vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: { spatialCanvas: false },
    isLoading: false,
    error: null,
    isEnabled: (feature: string) => feature !== 'spatialCanvas',
    setFlag: vi.fn()
  })
}))

// Sigma needs WebGL, which jsdom does not have.
vi.mock('@/components/graph/local-graph-panel', () => ({
  LocalGraphPanel: () => <div data-testid="local-graph" />
}))

// The real navigation hook, so outline clicks still scroll this pane; the map
// itself (Excalidraw) and its tab-state hook are stubbed.
vi.mock('@/components/note/mind-map', async () => ({
  ...(await vi.importActual<Record<string, unknown>>(
    '@/components/note/mind-map/use-mind-map-navigation'
  )),
  MindMapView: () => <div data-testid="mind-map" />,
  useMindMap: ({ onEditorReady }: { onEditorReady: (editor: unknown) => void }) => ({
    isAvailable: false,
    isOpen: false,
    toggle: vi.fn(),
    close: vi.fn(),
    map: null,
    expandBranch: vi.fn(),
    handleEditorReady: onEditorReady,
    refresh: vi.fn()
  })
}))

vi.mock('@/components/note/export-dialog', () => ({
  ExportDialog: ({ open, noteTitle }: any) => (
    <div data-testid="export-dialog">{open ? noteTitle : 'closed export'}</div>
  )
}))

vi.mock('@/components/note/version-history', () => ({
  VersionHistory: ({ open, onRestore }: any) => (
    <div data-testid="version-history">
      {open ? 'open history' : 'closed history'}
      <button onClick={onRestore}>restore version</button>
    </div>
  )
}))

describe('JournalPage', () => {
  /** Every element `scrollIntoView` was called on, in order. */
  let scrolledInto: Element[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.downloadNoteFiles.mockResolvedValue({ success: true })
    mocks.readBookmark.mockReset().mockResolvedValue(false)
    mocks.updateEntry.mockReset()
    mocks.bookmarksToggle.mockReset().mockResolvedValue({ success: true, isBookmarked: true })
    scrolledInto = []
    mocks.isDayExcluded = false
    mocks.databaseReadOnly = false
    mocks.activeTab = { type: 'journal', viewState: { date: '2026-01-15' } }
    mocks.tabActions = null
    mocks.saveError = null
    mocks.entryError = null
    mocks.externalUpdateCount = 0
    mocks.loadedForDate = undefined
    mocks.contentAreaMounts = 0
    mocks.heatmapYears = []
    mocks.yearStats = [{ month: 1, entryCount: 1, totalCharacterCount: 7, averageLevel: 2 }]
    mocks.entry = { ...mocks.baseEntry }
    mocks.vaultConfig = { journalFolder: 'Journal', journalDateFormat: 'YYYY-MM-DD' }
    mocks.resolveWikiLink.mockResolvedValue({ type: 'note', id: 'note-2', title: 'Linked Note' })
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => 'false'),
      setItem: vi.fn()
    })
    // Same block id as the in-pane heading, deliberately outside the editor
    // container and earlier in the document — this is what the other pane of a
    // split view looks like. An unscoped `document.querySelector` finds THIS
    // one, so the tests below check which element was scrolled, not just that
    // something was.
    document.body.innerHTML = '<div data-id="h1" data-outside-pane></div>'
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolledInto.push(this)
    })
  })

  it('hands an external update to the live editor instead of remounting it', () => {
    const { rerender } = render(<JournalPage />)

    expect(screen.getByTestId('content-area')).toHaveTextContent('# Today')
    expect(mocks.contentAreaMounts).toBe(1)

    // A sync/agent/on-disk edit lands: useJournalEntry swaps the entry and bumps
    // externalUpdateCount.
    mocks.entry = { ...mocks.entry, content: '# Edited elsewhere' }
    mocks.externalUpdateCount = 1
    rerender(<JournalPage />)

    // The new content must be visible...
    expect(screen.getByTestId('content-area')).toHaveTextContent('# Edited elsewhere')
    expect(screen.getByTestId('content-area')).toHaveAttribute('data-external-revision', '1')
    // ...without throwing away the editor instance.
    expect(mocks.contentAreaMounts).toBe(1)
  })

  it('renders the day editor and drives tags, properties, backlinks, and links', async () => {
    render(<JournalPage />)

    expect(screen.getByTestId('content-area')).toHaveTextContent('# Today')
    expect(screen.getByTestId('tags-row')).toHaveTextContent('work')
    expect(screen.getByTestId('info-section')).toHaveTextContent('mood')
    expect(screen.getByTestId('stats-footer')).toHaveTextContent('2:7')

    fireEvent.click(screen.getByText('edit markdown'))
    expect(mocks.updateContent).toHaveBeenCalledWith('updated')

    fireEvent.click(screen.getByText('add tag'))
    fireEvent.click(screen.getByText('create tag'))
    fireEvent.click(screen.getByText('remove tag'))
    expect(mocks.updateTags).toHaveBeenCalledWith(['work', 'life'])
    expect(mocks.updateTags).toHaveBeenCalledWith(['work', 'new'])
    expect(mocks.updateTags).toHaveBeenCalledWith([])

    fireEvent.click(screen.getByText('add property'))
    expect(mocks.setPropertiesCollapsed).toHaveBeenCalledWith(false)
    expect(mocks.handleAddProperty).toHaveBeenCalledWith({ name: 'energy', type: 'text' })

    fireEvent.click(screen.getAllByText('Source Note')[0])
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'note-1' })
    )

    fireEvent.click(screen.getByText('Yesterday'))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-14' } })
    )

    fireEvent.click(screen.getByText('internal link'))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'note-2' })
      )
    )

    fireEvent.click(screen.getByText('headings'))
    fireEvent.click(screen.getByRole('button', { name: 'Intro' }))
    // The outline scrolls THIS pane's block, not the node with the same id
    // sitting earlier in the document.
    expect(scrolledInto).toHaveLength(1)
    expect(scrolledInto[0]?.hasAttribute('data-outside-pane')).toBe(false)
  })

  it('hands the editor the tag props the note page does, so inline #tags render as chips', () => {
    mocks.entry = { ...mocks.entry, content: 'A day with #life in it' }
    render(<JournalPage />)

    // Without these the editor has nothing to promote `#work` against, and a
    // body tag reopened from the vault file renders as plain text. A body tag
    // with fields never reaches the header, so the body is read for it too.
    const props = mocks.contentAreaProps
    expect(props.noteTags).toEqual(['work', 'life'])
    expect(props.tagColorMap.get('work')).toBe('blue')
    expect(props.tagIconMap).toBeInstanceOf(Map)
    expect(props.onInlineTagsChange).toEqual(expect.any(Function))
  })

  it('seeds the inline tag baseline on open and saves only changes to the entry tags', () => {
    render(<JournalPage />)
    const { onInlineTagsChange } = mocks.contentAreaProps

    // #when the entry opens carrying `#work` and `#draft` in its body
    void act(() => onInlineTagsChange(['work', 'draft'], 'load'))

    // #then opening it modified nothing (#1454)
    expect(mocks.updateInlineTags).not.toHaveBeenCalled()

    // #when the user types `#life`
    void act(() => onInlineTagsChange(['work', 'draft', 'life'], 'edit'))
    expect(mocks.updateInlineTags).toHaveBeenCalledWith({ add: ['life'], remove: [] })

    void act(() => onInlineTagsChange(['work', 'life'], 'edit'))
    expect(mocks.updateInlineTags).toHaveBeenCalledTimes(1)

    void act(() => onInlineTagsChange(['life'], 'edit'))
    expect(mocks.updateInlineTags).toHaveBeenLastCalledWith({ add: [], remove: ['work'] })
  })

  it("opens an entry's outgoing link through the wiki-link resolver", async () => {
    render(<JournalPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Linked Note' }))

    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'note-2' })
      )
    )
    expect(mocks.resolveWikiLink).toHaveBeenCalledWith('Linked Note')
  })

  it('jumps to a heading inside the entry for [[#Heading]] instead of opening a tab', () => {
    render(<JournalPage />)

    // The editor has to have emitted its headings first — the link carries the
    // heading's TEXT, and only `onHeadingsChange` maps that to a block id.
    fireEvent.click(screen.getByText('headings'))
    fireEvent.click(screen.getByText('same-entry heading link'))

    expect(scrolledInto).toHaveLength(1)
    expect(scrolledInto[0]?.hasAttribute('data-outside-pane')).toBe(false)
    // No lookup, no tab: `[[#Heading]]` addresses the entry it is written in.
    expect(mocks.resolveWikiLink).not.toHaveBeenCalled()
    expect(mocks.openTab).not.toHaveBeenCalled()
  })

  it('leaves a [[#Heading]] naming no heading in the entry inert', () => {
    render(<JournalPage />)

    // Headings never emitted, so the page has no block id for "Intro". The
    // target still must not fall through to a note lookup — `#Intro` names no
    // note, and resolving it would open (or offer to create) one.
    fireEvent.click(screen.getByText('same-entry heading link'))
    expect(scrolledInto).toHaveLength(0)
    expect(mocks.resolveWikiLink).not.toHaveBeenCalled()
    expect(mocks.openTab).not.toHaveBeenCalled()
  })

  it('assigns distinct backlink ids to a wikilink entry and a property entry sharing a sourceId', () => {
    // Exercises the real page transform (only BacklinksSection itself is
    // mocked) — this is what actually computes `id` via backlinkId(). If the
    // transform reverted to `id: bl.sourceId` for every entry, both buttons
    // below would carry the same data-id.
    render(<JournalPage />)

    const sourceNoteButtons = screen.getAllByText('Source Note').map((el) => el.closest('button'))
    const ids = sourceNoteButtons.map((button) => button?.getAttribute('data-id'))

    expect(ids).toEqual(['note-1', 'note-1:property:father'])
  })

  it('navigates month and year views and header actions', () => {
    render(<JournalPage />)

    fireEvent.click(screen.getByText('header prev'))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-14' } })
    )

    fireEvent.click(screen.getByText('header next'))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-16' } })
    )

    fireEvent.click(screen.getByText('month'))
    expect(screen.getByTestId('month-view')).toHaveTextContent('2026:0')
    fireEvent.click(screen.getByText('header prev'))
    expect(screen.getByTestId('month-view')).toHaveTextContent('2025:11')
    fireEvent.click(screen.getByText('header next'))
    expect(screen.getByTestId('month-view')).toHaveTextContent('2026:0')

    fireEvent.click(screen.getByText('open day'))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-20' } })
    )

    fireEvent.click(screen.getByText('year'))
    expect(screen.getByTestId('year-view')).toHaveTextContent('2026')
    fireEvent.click(screen.getByText('header prev'))
    expect(screen.getByTestId('year-view')).toHaveTextContent('2025')
    fireEvent.click(screen.getByText('header next'))
    expect(screen.getByTestId('year-view')).toHaveTextContent('2026')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-15' } })
    )

    fireEvent.click(screen.getByText('year'))
    fireEvent.click(screen.getByText('open month'))
    expect(screen.getByTestId('month-view')).toHaveTextContent('2026:2')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByTestId('year-view')).toHaveTextContent('2026')

    fireEvent.click(screen.getByText('width'))
    fireEvent.click(screen.getByText('settings'))
    expect(localStorage.setItem).toHaveBeenCalledWith('memry_journal_full_width', 'true')
    expect(mocks.openSettingsModal).toHaveBeenCalledWith('journal')
  })

  it("keys the month view heatmap to the viewed month's year, not the selected day's", () => {
    // Selected day is 2026-01-15; month navigation never moves it.
    render(<JournalPage />)

    fireEvent.click(screen.getByText('month'))
    expect(screen.getByTestId('month-heatmap')).toHaveTextContent('2026-01-15')

    fireEvent.click(screen.getByText('header prev'))
    expect(screen.getByTestId('month-view')).toHaveTextContent('2025:11')
    expect(screen.getByTestId('month-heatmap')).toHaveTextContent('2025-12-21')
    expect(mocks.heatmapYears.at(-1)).toBe(2025)
  })

  it('shows activity in the year view for a month whose entries have no counted characters', () => {
    // September has one entry whose characterCount is 0/NULL -> averageLevel 0.
    mocks.yearStats = [{ month: 9, entryCount: 1, totalCharacterCount: 0, averageLevel: 0 }]
    render(<JournalPage />)

    fireEvent.click(screen.getByText('year'))
    const monthDots = screen.getByTestId('year-dots').textContent?.split('|')
    expect(monthDots?.[8]).toBe('11111')
    expect(monthDots?.[7]).toBe('00000')
  })

  it('navigates day view with arrow keys after BlockNote loses focus', () => {
    render(<JournalPage />)

    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-14' } })
    )

    fireEvent.keyDown(document, { key: 'ArrowRight' })
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-16' } })
    )

    mocks.openTab.mockClear()
    const blocknoteEditor = screen.getByTestId('blocknote-editor')
    blocknoteEditor.focus()
    expect(document.activeElement).toBe(blocknoteEditor)

    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    expect(mocks.openTab).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).not.toBe(blocknoteEditor)

    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: '2026-01-14' } })
    )
  })

  it('routes external links and every wiki-link resolution branch', async () => {
    const open = vi.spyOn(commands, 'shellOpenLink').mockResolvedValue(null)
    mocks.resolveWikiLink
      .mockResolvedValueOnce({
        type: 'file',
        id: 'file-1',
        title: 'Plan.pdf',
        icon: 'file'
      })
      .mockResolvedValueOnce({ type: 'create', title: 'Linked Note' })
      .mockResolvedValueOnce({ type: 'not-found' })
      .mockRejectedValueOnce(new Error('resolver failed'))

    render(<JournalPage />)

    fireEvent.click(screen.getByText('external link'))
    expect(open).toHaveBeenCalledWith('https://memry.test')

    fireEvent.click(screen.getByText('internal link'))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'file', entityId: 'file-1' })
      )
    )

    // The old dead-end "not found" toast is now the create-confirm dialog
    // (#1716); Cancel leaves everything as it was.
    fireEvent.click(screen.getByText('internal link'))
    expect(await screen.findByText('wikiLinkCreateDialog.body')).toBeInTheDocument()
    fireEvent.click(screen.getByText('button.cancel'))
    await waitFor(() =>
      expect(screen.queryByText('wikiLinkCreateDialog.body')).not.toBeInTheDocument()
    )
    expect(toast.info).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('internal link'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Linked Note'))

    fireEvent.click(screen.getByText('internal link'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('toast.openLinkedItemFailed'))
  })

  // The replaced-outside-edit toast of a day no longer shown opens the journal on that day with
  // this request (#7732).
  it("opens the day's version history when its tab asks for it", () => {
    mocks.activeTab = {
      type: 'journal',
      viewState: { date: '2026-01-15', versionHistory: true }
    }
    mocks.tabActions = {
      openTab: mocks.openTab,
      dispatch: vi.fn(),
      getTab: () => ({ id: 'tab-1', ...mocks.activeTab })
    }

    render(<JournalPage />)

    expect(screen.getByTestId('version-history')).toHaveTextContent('open history')
  })

  it('shows entry errors, save retry toast, export, history, and find controls', async () => {
    mocks.entryError = 'Load failed'
    mocks.saveError = 'Save failed'

    render(<JournalPage />)

    expect(screen.getByText(/Load failed/)).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith(
      'Save failed',
      expect.objectContaining({ description: 'toast.unsavedRetry' })
    )

    fireEvent.click(screen.getByText('query'))
    fireEvent.click(screen.getByText('next match'))
    fireEvent.click(screen.getByText('prev match'))
    fireEvent.click(screen.getByText('close find'))
    expect(mocks.findInPage.setQuery).toHaveBeenCalledWith('next')
    expect(mocks.findInPage.next).toHaveBeenCalled()
    expect(mocks.findInPage.prev).toHaveBeenCalled()
    expect(mocks.findInPage.close).toHaveBeenCalled()

    fireEvent.click(screen.getByText('export'))
    expect(screen.getByTestId('export-dialog')).not.toHaveTextContent('closed export')

    fireEvent.click(screen.getByText('history'))
    expect(screen.getByTestId('version-history')).toHaveTextContent('open history')

    fireEvent.click(screen.getByText('restore version'))
    await waitFor(() => expect(mocks.forceReload).toHaveBeenCalled())
  })

  // With auto-download off, opening the day is what fetches a peer's pictures.
  it("asks for the day's files on open and offers Try again on a failure (#5735)", async () => {
    mocks.downloadNoteFiles.mockResolvedValueOnce({ success: false, error: 'R2 unavailable' })
    render(<JournalPage />)

    expect(await screen.findByTestId('note-files-download-failed')).toBeInTheDocument()
    expect(mocks.downloadNoteFiles).toHaveBeenCalledWith('j2026-01-15')

    fireEvent.click(screen.getByRole('button', { name: 'page.noteFiles.retry' }))
    await waitFor(() => expect(mocks.downloadNoteFiles).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(screen.queryByTestId('note-files-download-failed')).not.toBeInTheDocument()
    )
  })

  it('asks for no files on a day that has no entry yet', () => {
    mocks.entry = null
    render(<JournalPage />)

    expect(mocks.downloadNoteFiles).not.toHaveBeenCalled()
  })

  it('shows incoming references on a journal day that has no entry yet', () => {
    mocks.entry = null
    render(<JournalPage />)

    expect(screen.getByTestId('backlinks')).toHaveTextContent('Source Note')
    expect(mocks.updateEntry).not.toHaveBeenCalled()
  })

  it('shows the empty day as bookmarked without a created event or a fresh read', async () => {
    const staleRead = Promise.withResolvers<boolean>()
    const write = Promise.withResolvers<{ success: true; isBookmarked: true }>()
    mocks.entry = null
    mocks.readBookmark.mockReturnValue(staleRead.promise)
    mocks.updateEntry.mockResolvedValue(mocks.baseEntry)
    mocks.bookmarksToggle.mockReturnValue(write.promise)
    const { rerender } = render(<JournalPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
    await waitFor(() => expect(mocks.bookmarksToggle).toHaveBeenCalledTimes(1))
    // The journal update reaches the page before the bookmark write returns.
    mocks.entry = mocks.baseEntry
    rerender(<JournalPage />)
    await act(async () => write.resolve({ success: true, isBookmarked: true }))
    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()

    await act(async () => staleRead.resolve(false))
    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()
  })

  it('keeps the next day unbookmarked when the previous day’s write finishes', async () => {
    const write = Promise.withResolvers<{ success: true; isBookmarked: true }>()
    mocks.entry = null
    mocks.updateEntry.mockResolvedValue(mocks.baseEntry)
    mocks.bookmarksToggle.mockReturnValue(write.promise)
    const { rerender } = render(<JournalPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
    await waitFor(() => expect(mocks.bookmarksToggle).toHaveBeenCalledTimes(1))
    mocks.activeTab.viewState.date = '2026-01-16'
    rerender(<JournalPage />)

    await act(async () => write.resolve({ success: true, isBookmarked: true }))
    expect(screen.getByRole('button', { name: 'Add bookmark' })).toBeVisible()
  })

  it('shows the bookmark when returning to the same day before its write answers', async () => {
    const returnedDayRead = Promise.withResolvers<boolean>()
    const write = Promise.withResolvers<{ success: true; isBookmarked: true }>()
    mocks.entry = null
    mocks.updateEntry.mockResolvedValue(mocks.baseEntry)
    mocks.readBookmark.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    mocks.readBookmark.mockReturnValueOnce(returnedDayRead.promise)
    mocks.bookmarksToggle.mockReturnValue(write.promise)
    const { rerender } = render(<JournalPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
    await waitFor(() => expect(mocks.bookmarksToggle).toHaveBeenCalledTimes(1))
    mocks.activeTab.viewState.date = '2026-01-16'
    rerender(<JournalPage />)
    mocks.activeTab.viewState.date = '2026-01-15'
    mocks.entry = mocks.baseEntry
    rerender(<JournalPage />)
    await waitFor(() => expect(mocks.readBookmark).toHaveBeenCalledTimes(3))
    await act(async () => returnedDayRead.resolve(false))
    expect(screen.getByRole('button', { name: 'Add bookmark' })).toBeVisible()

    await act(async () => write.resolve({ success: true, isBookmarked: true }))
    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()
  })

  it('does not repaint a newer removal with an older receipt for the returned entry ID', async () => {
    const add = Promise.withResolvers<{ success: true; isBookmarked: true }>()
    const afterRemoval = Promise.withResolvers<boolean>()
    const entry = { ...mocks.baseEntry, id: 'existing-day-id' }
    mocks.entry = null
    mocks.updateEntry.mockResolvedValue(entry)
    mocks.bookmarksToggle
      .mockReturnValueOnce(add.promise)
      .mockResolvedValueOnce({ success: true, isBookmarked: false })
    const { rerender } = render(<JournalPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
    await waitFor(() =>
      expect(mocks.bookmarksToggle).toHaveBeenCalledWith({ itemType: 'journal', itemId: entry.id })
    )
    // The add is committed, but its IPC reply is still in flight.
    mocks.entry = entry
    mocks.readBookmark.mockResolvedValue(true)
    rerender(<JournalPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove bookmark' }))
    expect(await screen.findByRole('button', { name: 'Add bookmark' })).toBeVisible()

    mocks.readBookmark.mockReturnValueOnce(afterRemoval.promise)
    await act(async () => add.resolve({ success: true, isBookmarked: true }))
    expect(screen.getByRole('button', { name: 'Add bookmark' })).toBeVisible()

    // A subsequent add finishes before the reconciliation read of the removal returns.
    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
    expect(await screen.findByRole('button', { name: 'Remove bookmark' })).toBeVisible()
    await act(async () => afterRemoval.resolve(false))
    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()
  })

  it('does not send the bookmark to the next vault when day creation answers during a switch', async () => {
    const create = Promise.withResolvers<{ id: string }>()
    mocks.entry = null
    mocks.updateEntry.mockReturnValue(create.promise)
    render(
      <VaultScopeProvider vaultPath="/first-vault">
        <JournalPage />
      </VaultScopeProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
    await waitFor(() => expect(mocks.updateEntry).toHaveBeenCalledTimes(1))
    try {
      beginVaultSwitch({ path: '/next-vault', name: 'Next vault' }, null)
      await act(async () => create.resolve({ id: 'j2026-01-15' }))
      expect(mocks.bookmarksToggle).not.toHaveBeenCalled()
    } finally {
      resetVaultSwitchState()
    }
  })

  it.each([
    { order: 'success first', returnToDay: false },
    { order: 'rejection first', returnToDay: false },
    { order: 'rejection first', returnToDay: true }
  ])(
    'shows the persisted bookmark after overlapping toggles settle ($order, revisit: $returnToDay)',
    async ({ order, returnToDay }) => {
      const add = Promise.withResolvers<{ success: true; isBookmarked: true }>()
      const refused = Promise.withResolvers<never>()
      let persisted = false
      mocks.entry = null
      mocks.updateEntry.mockResolvedValue(mocks.baseEntry)
      mocks.readBookmark.mockImplementation(() => Promise.resolve(persisted))
      mocks.bookmarksToggle
        .mockImplementationOnce(() => {
          persisted = true
          return add.promise
        })
        .mockReturnValueOnce(refused.promise)
      const { rerender } = render(<JournalPage />)

      fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
      await waitFor(() => expect(mocks.bookmarksToggle).toHaveBeenCalledTimes(1))
      mocks.entry = mocks.baseEntry
      rerender(<JournalPage />)
      fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))
      await waitFor(() => expect(mocks.bookmarksToggle).toHaveBeenCalledTimes(2))
      if (returnToDay) {
        mocks.readBookmark.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
        mocks.entry = null
        mocks.activeTab.viewState.date = '2026-01-16'
        rerender(<JournalPage />)
        mocks.entry = mocks.baseEntry
        mocks.activeTab.viewState.date = '2026-01-15'
        rerender(<JournalPage />)
      }
      expect(screen.getByRole('button', { name: 'Add bookmark' })).toBeVisible()

      const succeed = () => add.resolve({ success: true, isBookmarked: true })
      const reject = () => refused.reject(new Error('Second toggle refused'))
      if (order === 'success first') {
        await act(async () => succeed())
        await act(async () => reject())
      } else {
        await act(async () => reject())
        await act(async () => succeed())
      }

      expect(toast.error).toHaveBeenCalledWith('Second toggle refused')
      expect(await screen.findByRole('button', { name: 'Remove bookmark' })).toBeVisible()
    }
  )

  it('keeps Add bookmark and reports when the empty day’s bookmark is refused', async () => {
    mocks.entry = null
    mocks.updateEntry.mockResolvedValue(mocks.baseEntry)
    mocks.bookmarksToggle.mockRejectedValue(new Error('Bookmark write refused'))
    render(<JournalPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Bookmark write refused'))
    expect(screen.getByRole('button', { name: 'Add bookmark' })).toBeVisible()
  })

  it('removes an existing day’s bookmark without creating an entry', async () => {
    mocks.readBookmark.mockResolvedValue(true)
    mocks.bookmarksToggle.mockResolvedValue({ success: true, isBookmarked: false })
    render(<JournalPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove bookmark' }))

    expect(await screen.findByRole('button', { name: 'Add bookmark' })).toBeVisible()
    expect(mocks.updateEntry).not.toHaveBeenCalled()
  })

  it('deletes the entry after confirmation and remounts the editor', async () => {
    mocks.deleteEntry.mockResolvedValue({ success: true })
    render(<JournalPage />)
    const mountsBefore = mocks.contentAreaMounts

    fireEvent.click(screen.getByText('delete entry'))
    fireEvent.click(await screen.findByRole('button', { name: 'page.deleteConfirm.confirm' }))

    await waitFor(() => expect(mocks.deleteEntry).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(mocks.contentAreaMounts).toBeGreaterThan(mountsBefore))
  })

  // The editor shown while the day loads is replaced by a new one once it has: what was typed
  // into it would be dropped, or saved and then overwritten by the next save from the new one.
  it('takes no input before its day has loaded', () => {
    mocks.loadedForDate = null
    const { rerender } = render(<JournalPage />)
    expect(mocks.contentAreaProps.editable).toBe(false)

    mocks.loadedForDate = undefined
    rerender(<JournalPage />)
    expect(mocks.contentAreaProps.editable).toBe(true)
  })

  // This device can't save (#4268). An empty day's editor is bound to no note, so no editor host
  // says so: the page asks, and takes no typing and no field edit.
  describe('a read-only database', () => {
    it('keeps an empty day from taking input and says why', () => {
      mocks.entry = null
      mocks.databaseReadOnly = true
      render(<JournalPage />)

      expect(screen.getByTestId('note-database-read-only')).toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(false)
      expect(screen.getByTestId('tags-row')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('ghost-row')).toHaveAttribute('data-disabled', 'true')
      expect(mocks.propertySectionOptions.canEdit()).toBe(false)
      void act(() => mocks.propertySectionOptions.onBlocked('update'))
      expect(toast.error).toHaveBeenCalledWith('editor.databaseReadOnly')
    })

    it("leaves a day with a note to its editor's own notice", () => {
      mocks.databaseReadOnly = true
      render(<JournalPage />)

      expect(screen.queryByTestId('note-database-read-only')).not.toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(false)
      expect(screen.getByTestId('info-section')).toHaveAttribute('data-disabled', 'true')
    })

    it('takes input on an empty day while the database is writable', () => {
      mocks.entry = null
      render(<JournalPage />)

      expect(screen.queryByTestId('note-database-read-only')).not.toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(true)
    })
  })

  describe('a journal entry under a lock (#2606)', () => {
    afterEach(() => broadcastLocks({ notes: [], folders: [] }))

    function expectReadOnly(): void {
      expect(screen.getByTestId('note-locked-indicator')).toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(false)
      expect(screen.getByTestId('tags-row')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('info-section')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('ghost-row')).toHaveAttribute('data-disabled', 'true')
    }

    it('opens read-only with the lock line when the journal folder is locked', () => {
      render(<JournalPage />)
      broadcastLocks({ notes: [], folders: ['Journal'] })

      expectReadOnly()
    })

    it('opens read-only when a folder above a nested journal folder is locked', () => {
      mocks.vaultConfig = { journalFolder: 'Life/Daily', journalDateFormat: 'YYYY/YYYY-MM-DD' }
      render(<JournalPage />)
      broadcastLocks({ notes: [], folders: ['Life'] })

      expectReadOnly()
    })

    it('opens read-only when the entry itself is locked', () => {
      render(<JournalPage />)
      broadcastLocks({ notes: ['j2026-01-15'], folders: [] })

      expectReadOnly()
    })

    it('keeps an empty day read-only, since main refuses to create the entry', () => {
      mocks.entry = null
      render(<JournalPage />)
      broadcastLocks({ notes: [], folders: ['Journal'] })

      expect(screen.getByTestId('note-locked-indicator')).toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(false)
    })

    it('stays editable when only another folder is locked, and after unlock', () => {
      render(<JournalPage />)
      broadcastLocks({ notes: [], folders: ['Journal archive'] })

      expect(screen.queryByTestId('note-locked-indicator')).not.toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(true)

      broadcastLocks({ notes: [], folders: ['Journal'] })
      expect(mocks.contentAreaProps.editable).toBe(false)

      broadcastLocks({ notes: [], folders: [] })
      expect(screen.queryByTestId('note-locked-indicator')).not.toBeInTheDocument()
      expect(mocks.contentAreaProps.editable).toBe(true)
      expect(screen.getByTestId('tags-row')).toHaveAttribute('data-disabled', 'false')
    })

    it('locks the entry itself from its menu, then unlocks it', async () => {
      const set = lockSet
      set.mockResolvedValueOnce({ notes: ['j2026-01-15'], folders: [] })
      render(<JournalPage />)

      fireEvent.click(screen.getByText('lock entry'))

      await waitFor(() =>
        expect(set).toHaveBeenCalledWith({ kind: 'note', target: 'j2026-01-15', locked: true })
      )
      expectReadOnly()

      set.mockResolvedValueOnce({ notes: [], folders: [] })
      fireEvent.click(screen.getByText('unlock entry'))

      await waitFor(() =>
        expect(set).toHaveBeenLastCalledWith({
          kind: 'note',
          target: 'j2026-01-15',
          locked: false
        })
      )
      expect(mocks.contentAreaProps.editable).toBe(true)
    })

    it('offers no entry lock under a folder lock', () => {
      render(<JournalPage />)
      broadcastLocks({ notes: [], folders: ['Journal'] })
      expect(screen.queryByText(/lock entry/)).not.toBeInTheDocument()
    })

    it('offers no entry lock on an empty day', () => {
      mocks.entry = null
      render(<JournalPage />)
      expect(screen.queryByText(/lock entry/)).not.toBeInTheDocument()
    })

    it('shows a failed lock change as a toast', async () => {
      lockSet.mockRejectedValueOnce(new Error('disk full'))
      render(<JournalPage />)

      fireEvent.click(screen.getByText('lock entry'))

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('disk full'))
    })

    it('refuses a property edit with the lock text', () => {
      render(<JournalPage />)
      expect(mocks.propertySectionOptions.canEdit()).toBe(true)

      broadcastLocks({ notes: [], folders: ['Journal'] })

      expect(mocks.propertySectionOptions.canEdit()).toBe(false)
      void act(() => mocks.propertySectionOptions.onBlocked('update'))
      expect(toast.error).toHaveBeenCalledWith('errors:vaultLock.noteReadOnly')
    })

    it('refuses a property edit of an excluded day with the exclusion text (#3530)', () => {
      mocks.isDayExcluded = true
      render(<JournalPage />)

      expect(mocks.propertySectionOptions.canEdit()).toBe(false)
      void act(() => mocks.propertySectionOptions.onBlocked('update'))
      expect(toast.error).toHaveBeenCalledWith('errors:note.excluded')
    })
  })
})
