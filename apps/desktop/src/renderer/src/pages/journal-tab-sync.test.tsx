/**
 * Real TabProvider + TabContent integration tests for JournalPage.
 *
 * Verifies two invariants at the real tab-store boundary:
 * 1. Mounting JournalPage for a non-today date renders that date on render #1
 *    with zero flash or spurious IPC for `today`.
 * 2. Merging `findRequest`, `headingText`, or `versionHistory` into an already
 *    active same-day Journal tab wakes JournalPage immediately, while unrelated
 *    mutations (`setTabModified`, title updates, scroll saves) cause 0 renders.
 */

import React, { useEffect } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabProvider, useTabActions, useTabs } from '@/contexts/tabs'
import { TabContent } from '@/components/split-view/tab-content'
import { FIND_REQUEST_KEY } from '@/lib/find-request'
import { VERSION_HISTORY_REQUEST_KEY } from './note/use-replaced-outside-edit'

const TODAY = '2026-04-10'
const TARGET_DATE = '2025-11-03'

const mocks = vi.hoisted(() => ({
  requestedDates: [] as string[],
  journalRenders: 0,
  openFindAt: vi.fn(),
  scrollToHeadingWhenReady: vi.fn((opts: { onSettled?: () => void }) => {
    opts.onSettled?.()
    return () => {}
  })
}))

vi.mock('@/hooks/use-today', () => ({
  useToday: () => TODAY
}))

vi.mock('@/hooks/use-journal', () => ({
  useJournalEntry: (date: string) => {
    mocks.journalRenders += 1
    mocks.requestedDates.push(date)
    return {
      entry: {
        id: `j${date}`,
        date,
        content: '# Deep Dive\nbody needle',
        tags: [],
        aliases: [],
        wordCount: 4,
        characterCount: 23,
        createdAt: null,
        modifiedAt: null
      },
      isLoading: false,
      loadedForDate: date,
      error: null,
      saveError: null,
      externalUpdateCount: 0,
      updateContent: vi.fn(),
      updateTags: vi.fn(),
      updateInlineTags: vi.fn(),
      forceReload: vi.fn(),
      retrySave: vi.fn(),
      dismissSaveError: vi.fn(),
      deleteEntry: vi.fn()
    }
  },
  useJournalHeatmap: () => ({ data: [] }),
  useMonthEntries: () => ({ data: [] }),
  useSameDayEntries: () => ({ entries: [] }),
  useYearStats: () => ({ data: [] })
}))

vi.mock('@/hooks/use-find-in-page', () => ({
  useFindInPage: () => ({
    isOpen: false,
    query: '',
    matchCount: 0,
    currentIndex: -1,
    inputRef: { current: null },
    open: vi.fn(),
    openAt: mocks.openFindAt,
    close: vi.fn(),
    setQuery: vi.fn(),
    next: vi.fn(),
    prev: vi.fn()
  })
}))

vi.mock('@/lib/scroll-to-heading', () => ({
  scrollToHeadingBlock: vi.fn(() => true),
  scrollToHeadingWhenReady: mocks.scrollToHeadingWhenReady
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({ tags: [] }),
  useNoteLinksQuery: () => ({ incoming: [], outgoing: [], isLoading: false }),
  useNoteMutations: () => ({ createNote: { mutateAsync: vi.fn() } })
}))

vi.mock('@/hooks/use-journal-settings', () => ({
  useJournalSettings: () => ({
    settings: { showOnThisDay: false, allYearsView: false },
    isLoading: false,
    updateSettings: vi.fn()
  })
}))

vi.mock('@/hooks/use-editor-settings', () => ({
  EDITOR_NORMAL_CONTENT_WIDTH: '640px',
  useEditorSettings: () => ({
    settings: { width: 'normal', toolbarMode: 'floating', spellCheck: false },
    updateSettings: vi.fn()
  })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { openPagesInNewTab: true } })
}))

vi.mock('@/hooks/use-bookmarks', () => ({
  useIsBookmarked: () => ({ isBookmarked: false, toggle: vi.fn() })
}))

vi.mock('@/hooks/use-vault-config', () => ({
  useVaultConfig: () => null
}))

vi.mock('@/hooks/use-database-read-only', () => ({
  useDatabaseReadOnly: () => false
}))

vi.mock('@/lib/vault-locks-store', () => ({
  useHasOwnNoteLock: () => false,
  useIsNoteLocked: () => false
}))

vi.mock('@/lib/excluded-notes-store', () => ({
  useIsNoteExcluded: () => false
}))

vi.mock('@/hooks/use-properties-collapsed', () => ({
  usePropertiesCollapsed: () => [true, vi.fn(), vi.fn()] as const
}))

vi.mock('@/hooks/use-property-section', () => ({
  usePropertySection: () => ({
    properties: [],
    newlyAddedPropertyId: null,
    handlePropertyChange: vi.fn(),
    handleAddProperty: vi.fn(),
    handleDeleteProperty: vi.fn(),
    handlePropertyNameChange: vi.fn(),
    handlePropertyOrderChange: vi.fn()
  })
}))

vi.mock('@/hooks/use-active-heading', () => ({
  useActiveHeading: () => ({ activeHeadingId: null })
}))

vi.mock('@/hooks/use-review-rail-shift', () => ({
  useReviewRailShift: () => ({
    shiftStyle: undefined,
    railHidden: false,
    setContentEl: vi.fn()
  })
}))

vi.mock('@/hooks/use-tab-scroll-restore', () => ({
  RESTORE_MAX_MS: 1000,
  useTabScrollRestore: vi.fn()
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ open: vi.fn() })
}))

vi.mock('@/components/tasks/task-detail-host', () => ({
  TaskDetailHost: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOpenTaskDetail: () => vi.fn()
}))

vi.mock('@/components/note/agent-review', () => ({
  AgentReviewSurface: () => null,
  useAgentBodyReview: () => null
}))

vi.mock('@/components/note/review', () => ({
  ReviewBadgeLayer: () => null,
  ReviewRail: () => null,
  useCriticMarkupReview: () => ({
    marks: [],
    activeDraft: null,
    plainMarkdown: '',
    hoveredMarkId: null,
    editorInitialContent: '',
    handleEditorReady: vi.fn(),
    openCommentComposer: vi.fn(),
    getMarkdownSourceOffsetForEditorOffset: vi.fn(),
    getEditorOffsetForMarkdownSourceOffset: vi.fn(),
    persistCurrentMarkdown: vi.fn(),
    handlePlainMarkdownChange: vi.fn(),
    followLivePlainMarkdown: vi.fn(),
    invalidateReviewUndo: vi.fn(),
    setHoveredMarkId: vi.fn(),
    setMarkPositions: vi.fn(),
    replaceMarksFromYjs: vi.fn(),
    setMarksDocBound: vi.fn()
  })
}))

vi.mock('@/components/note/fold/use-note-fold', () => ({
  useNoteFold: () => ({ control: null })
}))

vi.mock('@/components/note/fold/fold-surface', () => ({
  FoldSurface: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

vi.mock('@/components/note/mind-map', () => ({
  MindMapView: () => null,
  useMindMap: () => ({
    isOpen: false,
    isAvailable: false,
    refresh: vi.fn(),
    handleEditorReady: vi.fn(),
    close: vi.fn(),
    expandBranch: vi.fn()
  }),
  useMindMapNavigation: () => ({})
}))

vi.mock('@/components/note', () => ({
  ContentArea: ({ journalDate }: { journalDate?: string }) => (
    <div data-testid="journal-editor" data-date={journalDate} />
  )
}))

vi.mock('@/components/note/version-history', () => ({
  VersionHistory: ({ open }: { open: boolean }) =>
    open ? <div data-testid="journal-version-history">versions</div> : null
}))

vi.mock('@/components/journal', () => ({
  JournalMonthView: () => null,
  JournalYearView: () => null,
  JournalErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  JournalBreadcrumb: () => null,
  JournalHeaderActions: () => null,
  JournalDateDisplay: () => null,
  JournalStatsFooter: () => null
}))

vi.mock('@/components/note/names/note-names-line', () => ({
  NoteNamesLine: () => null
}))

vi.mock('@/components/note/tags-row', () => ({
  TagsRow: () => null
}))

vi.mock('@/components/note/ghost-affordance-row', () => ({
  GhostAffordanceRow: () => null
}))

vi.mock('@/components/note/export-dialog', () => ({
  ExportDialog: () => null
}))

vi.mock('@/components/note/wiki-link-create-dialog', () => ({
  WikiLinkCreateDialog: () => null
}))

vi.mock('@/components/note/save-note-as-template-dialog', () => ({
  SaveNoteAsTemplateDialog: () => null
}))

vi.mock('@/components/note/note-attachments-dialog', () => ({
  NoteAttachmentsDialog: () => null,
  collectOriginalNames: () => []
}))

vi.mock('@/components/note/note-files-download-notice', () => ({
  NoteFilesDownloadNotice: () => null
}))

vi.mock('@/components/find-bar/find-bar', () => ({
  FindBar: () => null
}))

vi.mock('@/components/shared', () => ({
  OutlineInfoPanel: () => null
}))

vi.mock('./journal/use-journal-commands', () => ({
  useJournalCommands: () => ({ commands: {}, runMenuAction: vi.fn() })
}))

vi.mock('@/components/graph/local-graph-panel', () => ({
  LocalGraphPanel: () => null
}))

vi.mock('@/components/diagnostics/incident-report-provider', () => ({
  useReportIncident: () => vi.fn()
}))

vi.mock('@/pages/home', () => ({
  default: () => <div data-testid="home-placeholder">Home</div>
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key, i18n: {} })
}))

vi.mock('motion/react', () => ({
  useReducedMotion: () => true
}))

function ActiveTabHost({
  actionsRef
}: {
  actionsRef: { current: ReturnType<typeof useTabActions> | null }
}): React.JSX.Element | null {
  const { state } = useTabs()
  const actions = useTabActions()
  useEffect(() => {
    actionsRef.current = actions
  }, [actions, actionsRef])

  const group = state.tabGroups[state.activeGroupId]
  const activeTab = group?.tabs.find((t) => t.id === group.activeTabId)
  if (!activeTab) return null
  return <TabContent tab={activeTab} groupId={state.activeGroupId} />
}

describe('JournalPage with real TabProvider and TabContent', () => {
  beforeAll(async () => {
    await import('@/pages/journal')
  })

  beforeEach(() => {
    mocks.requestedDates = []
    mocks.journalRenders = 0
    mocks.openFindAt.mockClear()
    mocks.scrollToHeadingWhenReady.mockClear()
  })

  it('mounts on a non-today date on render #1 with zero today flash and wakes on same-day viewState merges without re-rendering on setTabModified', async () => {
    const actionsRef: { current: ReturnType<typeof useTabActions> | null } = { current: null }

    render(
      <TabProvider>
        <ActiveTabHost actionsRef={actionsRef} />
      </TabProvider>
    )

    await waitFor(() => expect(screen.getByTestId('home-placeholder')).toBeInTheDocument())
    expect(mocks.requestedDates).toEqual([])

    // Open Journal directly onto a non-today date.
    act(() => {
      actionsRef.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: { date: TARGET_DATE }
      })
    })

    const editor = await screen.findByTestId('journal-editor')
    expect(editor).toHaveAttribute('data-date', TARGET_DATE)
    // First render (and every subsequent render) saw TARGET_DATE — never TODAY.
    expect(mocks.requestedDates.length).toBeGreaterThan(0)
    expect(mocks.requestedDates).not.toContain(TODAY)
    expect(new Set(mocks.requestedDates)).toEqual(new Set([TARGET_DATE]))

    const journalTabId = actionsRef.current?.getActiveTabSnapshot()?.id
    expect(journalTabId).toBeTruthy()
    const homeTabId = actionsRef.current
      ?.getState()
      .tabGroups[actionsRef.current.getState().activeGroupId]?.tabs.find(
        (t) => t.id !== journalTabId
      )?.id
    expect(homeTabId).toBeTruthy()

    // Unrelated mutations (setTabModified on this tab, scroll saves, and title/modified
    // updates on other tabs) must trigger 0 JournalPage re-renders.
    const rendersBeforeChurn = mocks.journalRenders
    act(() => {
      if (journalTabId) {
        actionsRef.current?.setTabModified(journalTabId, true)
        actionsRef.current?.setTabModified(journalTabId, false)
        actionsRef.current?.saveTabState(journalTabId, { scrollPosition: 400 })
      }
      if (homeTabId) {
        actionsRef.current?.updateTabTitle(homeTabId, 'Home Renamed')
        actionsRef.current?.setTabModified(homeTabId, true)
      }
    })
    expect(mocks.journalRenders).toBe(rendersBeforeChurn)

    // Same-day findRequest merged via openTab wakes JournalPage immediately.
    act(() => {
      actionsRef.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          date: TARGET_DATE,
          [FIND_REQUEST_KEY]: { query: 'needle', index: 1, nonce: 1 }
        }
      })
    })
    await waitFor(() => expect(mocks.openFindAt).toHaveBeenCalledWith('needle', 1))

    // Same-day headingText merged via openTab wakes JournalPage immediately.
    act(() => {
      actionsRef.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          date: TARGET_DATE,
          headingText: 'Deep Dive'
        }
      })
    })
    await waitFor(() => expect(mocks.scrollToHeadingWhenReady).toHaveBeenCalledTimes(1))

    // Same-day versionHistory merged via openTab wakes JournalPage immediately.
    act(() => {
      actionsRef.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          date: TARGET_DATE,
          [VERSION_HISTORY_REQUEST_KEY]: true
        }
      })
    })
    await waitFor(() => expect(screen.getByTestId('journal-version-history')).toBeInTheDocument())
  })
})
