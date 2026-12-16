/**
 * Journal Page - Contemplative Editorial Design
 * A refined, warm aesthetic that makes journaling feel premium
 * Full-width journal writing area with breadcrumb navigation
 * Day context (calendar + tasks) available via global Day Panel
 */

import { foldTag } from '@memry/shared/tag-fold'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type UIEvent
} from 'react'
import { cn } from '@/lib/utils'
import { useReducedMotion } from 'motion/react'
import { Loader2 } from '@/lib/icons'
import {
  JournalMonthView,
  JournalYearView,
  JournalErrorBoundary,
  JournalBreadcrumb,
  JournalHeaderActions,
  JournalDateDisplay,
  JournalStatsFooter,
  type JournalViewState
} from '@/components/journal'
import { MindMapView, useMindMap, useMindMapNavigation } from '@/components/note/mind-map'
import { useOpenTaskDetail } from '@/components/tasks/task-detail-host'
import { LocalGraphPanel } from '@/components/graph/local-graph-panel'
import { SaveNoteAsTemplateDialog } from '@/components/note/save-note-as-template-dialog'
import {
  NoteAttachmentsDialog,
  collectOriginalNames
} from '@/components/note/note-attachments-dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { journalService } from '@/services/journal-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { ContentArea, type Block, type HeadingInfo } from '@/components/note'
import { FoldLevelControl } from '@/components/note/fold/fold-level-control'
import { FoldSurface } from '@/components/note/fold/fold-surface'
import { useNoteFold } from '@/components/note/fold/use-note-fold'
import { useInlineTagEdits, type InlineTagEdit } from '@/hooks/use-inline-tag-edits'
import { useVaultConfig } from '@/hooks/use-vault-config'
import { useDatabaseReadOnly } from '@/hooks/use-database-read-only'
import { useHasOwnNoteLock, useIsNoteLocked } from '@/lib/vault-locks-store'
import { useIsNoteExcluded } from '@/lib/excluded-notes-store'
import { journalPathForDate } from '@/lib/journal-path'
import { DatabaseReadOnlyNotice, LockedNoteNotice } from '@/components/note/locked-note-notice'
import { NoteFilesDownloadNotice } from '@/components/note/note-files-download-notice'
import { isOutsideAllBlocks } from '@/components/note/content-area/marquee-hit-test'
import type { WikiLinkOpenTarget } from '@/components/note/content-area/types'
import { useOpenTarget } from '@/hooks/use-open-target'
import {
  BacklinksSection,
  OutgoingLinksSection,
  type Backlink,
  toBacklink
} from '@/components/note/backlinks'

import { TagsRow, type Tag } from '@/components/note/tags-row'
import { InfoSection, type NewProperty, type Property } from '@/components/note/info-section'
import { PropertyHistoryButton } from '@/components/property-chart/property-history-popover'
import { GhostAffordanceRow } from '@/components/note/ghost-affordance-row'
import { NoteNamesLine } from '@/components/note/names/note-names-line'
import { requestNoteNameInput } from '@/components/note/names/note-name-input-request'
import { OutlineInfoPanel, type HeadingItem } from '@/components/shared'
import { useActiveHeading } from '@/hooks/use-active-heading'
import { useReviewRailShift } from '@/hooks/use-review-rail-shift'
import { useNoteTagsQuery, useNoteLinksQuery, useNoteMutations } from '@/hooks/use-notes-query'
import { usePropertiesCollapsed } from '@/hooks/use-properties-collapsed'
import { usePropertySection } from '@/hooks/use-property-section'
import { useJournalSettings } from '@/hooks/use-journal-settings'
import { useToday } from '@/hooks/use-today'
import { useEditorSettings, EDITOR_NORMAL_CONTENT_WIDTH } from '@/hooks/use-editor-settings'
import { ExportDialog } from '@/components/note/export-dialog'
import { WikiLinkCreateDialog } from '@/components/note/wiki-link-create-dialog'
import { VersionHistory } from '@/components/note/version-history'
import { toast } from 'sonner'
import { useTabs, useActiveTab } from '@/contexts/tabs'
import { useTabIdentity } from '@/contexts/tabs/tab-identity'
import { useTabViewState } from '@/hooks/use-tab-view-state'
import { RESTORE_MAX_MS, useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import { generateJournalId } from '@memry/contracts/journal-api'
import {
  DEFAULT_JOURNAL_DRILL,
  JOURNAL_DATE_KEY,
  JOURNAL_VIEW_STATE_KEYS,
  journalScrollKey,
  parseJournalDrill,
  resolveJournalDate,
  toJournalViewState,
  type JournalDrill
} from './journal-view-state'
import { VERSION_HISTORY_REQUEST_KEY } from './note/use-replaced-outside-edit'
import { resolveWikiLink } from '@/lib/wikilink-resolver'
import { journalDayTab } from '@/lib/memry-links'
import { scrollToHeadingBlock, scrollToHeadingWhenReady } from '@/lib/scroll-to-heading'
import { splitWikiTarget, normalizeHeading } from '@memry/shared/wiki-target'
import { extractInlineTagsFromMarkdown } from '@memry/shared/inline-tags'
import { JournalPastYears } from '@/components/journal/journal-past-years'
import {
  createJournalDateLabels,
  formatDateToISO,
  formatDateParts,
  parseISODate,
  addDays,
  getMonthStats,
  getMonthName,
  type MonthStat
} from '@/lib/journal-utils'
import {
  useJournalEntry,
  useJournalHeatmap,
  useMonthEntries,
  useSameDayEntries,
  useYearStats
} from '@/hooks/use-journal'
import { useIsBookmarked } from '@/hooks/use-bookmarks'
import { createLogger } from '@/lib/logger'
import { FindBar } from '@/components/find-bar/find-bar'
import { useFindInPage } from '@/hooks/use-find-in-page'
import { FIND_REQUEST_KEY, readFindRequest, type FindRequest } from '@/lib/find-request'
import { useSettingsModal } from '@/contexts/settings-modal-context'
import { ReviewBadgeLayer, ReviewRail, useCriticMarkupReview } from '@/components/note/review'
import { AgentReviewSurface, useAgentBodyReview } from '@/components/note/agent-review'
import { useT } from '@memry/i18n/renderer'
import { useDialogState } from '@/hooks/use-dialog-state'
import { useJournalCommands, type JournalDialog } from './journal/use-journal-commands'
import { openLink } from '@/lib/external-link-guard'
import { bookmarksService } from '@/services/bookmarks-service'

const log = createLogger('Page:Journal')

function isTextInputElement(element: Element | null): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  )
}

function isContentEditableElement(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false
  const contentEditableAttr = element.getAttribute('contenteditable')
  return (
    element.isContentEditable ||
    element.contentEditable === 'true' ||
    element.contentEditable === 'plaintext-only' ||
    contentEditableAttr === 'true' ||
    contentEditableAttr === 'plaintext-only'
  )
}

function isKeyboardEditingElementFocused(): boolean {
  const activeElement = document.activeElement
  return isTextInputElement(activeElement) || isContentEditableElement(activeElement)
}

// =============================================================================
// CONSTANTS
// =============================================================================

// =============================================================================
// MAIN COMPONENT
// =============================================================================

interface JournalPageProps {
  className?: string
}

export function JournalPage({ className }: JournalPageProps): React.JSX.Element {
  const { t, i18n: _i18n } = useT('journal')
  const { t: commonT } = useT('common')
  const { t: notesT } = useT('notes')
  const activeTab = useActiveTab()
  const { openTab, state: tabState } = useTabs()
  const { openInNewTab, openToTheSide } = useOpenTarget()
  const openTaskDetail = useOpenTaskDetail()
  const identity = useTabIdentity()
  const today = useToday()
  const dateLabels = useMemo(() => createJournalDateLabels(t), [t])
  // The date is read off THIS tab, not off the globally active one: a journal
  // sitting in the inactive pane of a split view would otherwise read another
  // tab's `date` key, or none at all. Reactive, because `openTab` writes the
  // date into the tab and the page has to follow it.
  const tabDate = useMemo(() => {
    if (!identity) return undefined
    const tab = tabState.tabGroups[identity.groupId]?.tabs.find((tg) => tg.id === identity.tabId)
    const raw = tab?.viewState?.[JOURNAL_DATE_KEY]
    return typeof raw === 'string' ? raw : undefined
  }, [identity, tabState.tabGroups])

  // Get initial date from tab viewState or default to today
  const initialDate = resolveJournalDate(tabDate, today)
  const [selectedDateState, setSelectedDateState] = useState(initialDate)
  // The drill level lives in the tab: month and year view used to be local
  // state, so drilling up and switching tabs put the user back on a day.
  const [drill, setDrill] = useTabViewState<JournalDrill>({
    key: JOURNAL_VIEW_STATE_KEYS.drill,
    defaultValue: DEFAULT_JOURNAL_DRILL,
    parse: parseJournalDrill
  })
  const selectedDate = resolveJournalDate(tabDate, selectedDateState)
  const [headingRequest, setHeadingRequest] = useTabViewState<string | undefined>({
    key: 'headingText',
    defaultValue: undefined,
    parse: (raw) => (typeof raw === 'string' ? raw : undefined)
  })
  // The replaced-outside-edit toast of a day no longer shown opens the day here, with its version
  // history (#7732), as a note's opens in its note tab. Taken once the day has loaded.
  const [versionsRequested, setVersionsRequested] = useTabViewState<boolean>({
    key: VERSION_HISTORY_REQUEST_KEY,
    defaultValue: false,
    parse: (raw) => (raw === true ? true : undefined)
  })
  const currentViewState = useMemo<JournalViewState>(
    () => toJournalViewState(drill, selectedDate),
    [drill, selectedDate]
  )

  const dialog = useDialogState<JournalDialog>()
  // The unresolved wiki-link title awaiting the user's create/cancel (#1716).
  const [pendingWikiLinkCreate, setPendingWikiLinkCreate] = useState<string | null>(null)
  const { createNote } = useNoteMutations()
  const [isLocalGraphOpen, setIsLocalGraphOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  // Opens the editor's template picker at the caret, same path as the note menu.
  const openTemplateInsertRef = useRef<(() => void) | null>(null)

  // Headings state for outline panel
  const [headings, setHeadings] = useState<HeadingItem[]>([])

  const dateParts = useMemo(
    () => formatDateParts(selectedDate, dateLabels),
    [selectedDate, dateLabels]
  )
  const journalNoteTitle = useMemo(
    () =>
      t('export.noteTitle', {
        month: dateParts.month,
        day: dateParts.day,
        year: dateParts.year
      }),
    [dateParts.day, dateParts.month, dateParts.year, t]
  )

  // Journal entry hook
  const {
    entry,
    isLoading: isEntryLoading,
    loadedForDate,
    error: entryError,
    saveError,
    externalUpdateCount,
    updateContent,
    updateTags,
    updateInlineTags,
    forceReload,
    retrySave,
    dismissSaveError,
    deleteEntry
  } = useJournalEntry(selectedDate, {
    title: journalNoteTitle,
    showVersionHistory: () => dialog.show('versionHistory')
  })
  const entryId = entry?.id ?? null
  const vaultConfig = useVaultConfig()
  // A journal file sits under a folder lock when the owner locked the journal
  // folder (shown in the sidebar) or a folder above it, or in an excluded folder
  // (#3530); main refuses the write.
  const dayPath = vaultConfig ? journalPathForDate(selectedDate, vaultConfig) : null
  const isExcluded = useIsNoteExcluded(dayPath)
  const isLocked = useIsNoteLocked(entryId, dayPath) || isExcluded
  // This device can't save (#4268). A day with no note yet has no editor host to say so.
  const databaseReadOnly = useDatabaseReadOnly()
  const fieldsReadOnly = isLocked || databaseReadOnly
  const hasOwnLock = useHasOwnNoteLock(entryId)
  const lockAction = hasOwnLock ? 'unlock' : entryId && !isLocked ? 'lock' : undefined

  // Show toast when save error occurs
  useEffect(() => {
    if (!saveError) return undefined

    const toastId = toast.error(saveError, {
      description: t('toast.unsavedRetry'),
      action: {
        label: commonT('button.retry'),
        onClick: () => {
          void retrySave()
        }
      },
      duration: Infinity,
      onDismiss: dismissSaveError
    })

    return () => {
      toast.dismiss(toastId)
    }
  }, [saveError, retrySave, dismissSaveError, commonT, t])

  const {
    incoming: rawBacklinks,
    outgoing: outgoingLinks,
    isLoading: backlinksLoading
  } = useNoteLinksQuery(entry?.id ?? generateJournalId(selectedDate))

  // Tags hook
  const { tags: allAvailableTags } = useNoteTagsQuery()

  // Journal settings
  const {
    settings: journalSettings,
    isLoading: isJournalSettingsLoading,
    updateSettings: updateJournalSettings
  } = useJournalSettings()
  const toggleAllYears = useCallback(
    () => void updateJournalSettings({ allYearsView: !journalSettings.allYearsView }),
    [updateJournalSettings, journalSettings.allYearsView]
  )

  // Editor settings — width follows the global setting (Normal / Full) unless
  // the user overrides it for Journal, which applies to every journal page.
  const { settings: editorSettings, updateSettings: updateEditorSettings } = useEditorSettings()

  const [journalWidthOverride, setJournalWidthOverride] = useState<boolean | null>(() => {
    const saved = localStorage.getItem('memry_journal_full_width')
    return saved === null ? null : saved === 'true'
  })
  const isFullWidth = journalWidthOverride ?? editorSettings.width === 'full'
  const journalContentWidth = isFullWidth ? undefined : EDITOR_NORMAL_CONTENT_WIDTH

  const toggleJournalWidth = useCallback(() => {
    setJournalWidthOverride((prev) => {
      const current = prev ?? editorSettings.width === 'full'
      const next = !current
      localStorage.setItem('memry_journal_full_width', String(next))
      return next
    })
  }, [editorSettings.width])

  // Settings modal
  const { open: openSettingsModal } = useSettingsModal()

  // Bookmark state - use entry.id (e.g., "j2026-01-13") to match notes_cache lookup
  const { isBookmarked, toggle: toggleBookmark } = useIsBookmarked('journal', entryId ?? '')

  // An empty day has no entry file to bookmark yet, so bookmarking it creates
  // the entry first. `updateEntry` creates a missing entry and leaves an
  // existing entry's content alone, so it cannot clobber the editor's own save.
  const handleBookmarkToggle = useCallback(async () => {
    if (entryId) {
      await toggleBookmark()
      return
    }
    try {
      const created = await journalService.updateEntry({ date: selectedDate })
      await bookmarksService.toggle({ itemType: 'journal', itemId: created.id })
    } catch (err) {
      log.error('Failed to bookmark journal entry:', err)
      toast.error(extractErrorMessage(err, t('toast.bookmarkFailed')))
    }
  }, [entryId, toggleBookmark, selectedDate, t])

  const entryTags = useMemo(() => entry?.tags ?? [], [entry?.tags])
  const chipTags = useMemo(
    () => [...entryTags, ...extractInlineTagsFromMarkdown(entry?.content ?? '')],
    [entryTags, entry?.content]
  )

  const [editorRevision, setEditorRevision] = useState(0)

  const editorLoadState = loadedForDate === selectedDate ? 'loaded' : 'pending'
  // `externalUpdateCount` is deliberately NOT part of the key: an external
  // update (device sync, an on-disk edit, an agent write) is handed to the live
  // editor via `externalContentRevision` instead of throwing the editor away and
  // building a new one for every remote change. `editorRevision` stays in the
  // key — it is the error-boundary recovery path, where a fresh editor is the
  // point.
  const editorState = useMemo(
    () => ({
      key: `${selectedDate}-${editorLoadState}-${editorRevision}`,
      content: editorLoadState === 'loaded' ? (entry?.content ?? '') : ''
    }),
    [selectedDate, editorLoadState, editorRevision, entry?.content]
  )

  const isDataPending = isEntryLoading || loadedForDate !== selectedDate
  const [showLoadingSpinner, setShowLoadingSpinner] = useState(false)
  if (!isDataPending && showLoadingSpinner) {
    setShowLoadingSpinner(false)
  }

  useEffect(() => {
    if (isDataPending) {
      const timer = setTimeout(() => setShowLoadingSpinner(true), 150)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [isDataPending])

  const showEditorLoading = isDataPending && showLoadingSpinner

  const focusAtEndRef = useRef<((clickY?: number) => void) | null>(null)

  // Find in page (Cmd+F)
  const editorContainerRef = useRef<HTMLDivElement>(null)
  const isActiveJournal = activeTab?.type === 'journal'
  const findInPage = useFindInPage(
    editorContainerRef,
    isActiveJournal && currentViewState.type === 'day'
  )

  // A search-palette hit on this day: open the find bar on its match. Cleared
  // from the tab once taken, so coming back to the tab does not jump again.
  const [findRequest, setFindRequest] = useTabViewState<FindRequest | null>({
    key: FIND_REQUEST_KEY,
    defaultValue: null,
    parse: (raw) => readFindRequest({ [FIND_REQUEST_KEY]: raw }) ?? undefined
  })
  const openFindAt = findInPage.openAt
  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-event-handler -- find request arrives via tab state from another surface; effect consumes it once
    if (!findRequest || !isActiveJournal || currentViewState.type !== 'day') return
    openFindAt(findRequest.query, findRequest.index)
    setFindRequest(null)
  }, [findRequest, isActiveJournal, currentViewState.type, openFindAt, setFindRequest])

  // Date parts and heatmap
  const isToday = selectedDate === today
  const selectedDateObj = parseISODate(selectedDate)

  const viewMonth =
    currentViewState.type === 'month' ? currentViewState.month : dateParts.monthIndex
  const viewYear =
    currentViewState.type === 'month' || currentViewState.type === 'year'
      ? currentViewState.year
      : dateParts.year

  // Keyed to the viewed year: month/year navigation never moves selectedDate,
  // so the selected day's year is not the year on screen.
  const { data: heatmapData } = useJournalHeatmap(viewYear)
  const { data: monthEntriesData } = useMonthEntries(viewYear, viewMonth + 1)
  const { data: yearStatsData } = useYearStats(viewYear)

  const monthEntries = useMemo(() => {
    const entries = new Map<string, { preview: string; characterCount: number }>()
    monthEntriesData.forEach((monthEntry) => {
      entries.set(monthEntry.date, {
        preview: monthEntry.preview || '',
        characterCount: monthEntry.characterCount
      })
    })
    return entries
  }, [monthEntriesData])

  const monthStats: MonthStat[] = useMemo(() => {
    if (yearStatsData.length > 0) {
      const statsMap = new Map(yearStatsData.map((s) => [s.month, s]))
      const result: MonthStat[] = []

      for (let month = 0; month < 12; month++) {
        const backendStats = statsMap.get(month + 1)
        const monthName = getMonthName(month, dateLabels)

        if (backendStats) {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Math.round of a 0..4 average; the backend bounds it to the level range
          const avgLevel = Math.round(backendStats.averageLevel) as 0 | 1 | 2 | 3 | 4
          // Entries with no counted characters average to level 0; a month
          // with entries still shows activity.
          const activityDots: (0 | 1 | 2 | 3 | 4)[] = Array(5).fill(
            backendStats.entryCount > 0 ? Math.max(1, avgLevel) : 0
          )

          result.push({
            month,
            monthName,
            entryCount: backendStats.entryCount,
            totalChars: backendStats.totalCharacterCount,
            activityDots
          })
        } else {
          result.push({
            month,
            monthName,
            entryCount: 0,
            totalChars: 0,
            activityDots: [0, 0, 0, 0, 0]
          })
        }
      }
      return result
    }

    return getMonthStats(viewYear, heatmapData, dateLabels)
  }, [yearStatsData, viewYear, heatmapData, dateLabels])

  const journalScrollRef = useRef<HTMLDivElement>(null)
  const [journalScrollEl, setJournalScrollEl] = useState<HTMLDivElement | null>(null)
  const setJournalScrollRef = useCallback((el: HTMLDivElement | null) => {
    journalScrollRef.current = el
    setJournalScrollEl(el)
  }, [])
  const getJournalScrollEl = useCallback(() => journalScrollRef.current, [])
  // Day view throws the editor away and rebuilds it from a key on every date
  // change and on every load transition, so an offset applied while the entry
  // is still pending lands on an empty editor and gets clamped to 0. Waiting
  // for `loaded` is enough — the hook re-runs when `enabled` flips. Month and
  // year view have no editor and never wait.
  useTabScrollRestore({
    getScrollElement: getJournalScrollEl,
    enabled: currentViewState.type !== 'day' || editorLoadState === 'loaded',
    restore: !headingRequest,
    key: journalScrollKey(currentViewState)
  })
  const prefersReducedMotion = useReducedMotion()
  // Scroll-edge effect for the floating chrome (state only flips at the 0 boundary)
  const [isChromeScrolled, setIsChromeScrolled] = useState(false)
  const handleChromeScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    setIsChromeScrolled(e.currentTarget.scrollTop > 0)
  }, [])
  const [marqueeZoneEl, setMarqueeZoneEl] = useState<HTMLDivElement | null>(null)

  // Click anywhere in the marquee zone (full scroll area, minus metadata
  // and editable text) → focus editor at end. Attached imperatively so it
  // coexists with the marquee hook's own mousedown listener.
  useEffect(() => {
    if (!marqueeZoneEl) return undefined
    const handler = (event: MouseEvent): void => {
      if (event.button !== 0) return
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- event.target is an HTMLElement or null for DOM mousedown events
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-marquee-ignore]')) return
      if (target.closest('button, a, input, textarea, select, [role="button"]')) return
      // BlockNote's side menu, drag-handle menu, toolbars and their nested
      // dropdowns render inside the marquee zone (not portaled). A mousedown on
      // one must NOT focus the editor: stealing focus unmounts the menu between
      // mousedown and mouseup, so the item's click never fires. Mirror the
      // marquee hook's exclusion list, plus menu roles for nested submenus.
      // `listbox` is the toolbar's block type dropdown: it portals into the
      // editor's portal element, which sits inside this zone, so a press on an
      // option used to land here, jump the caret to the end and drop the pick.
      if (
        target.closest(
          '.bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu, .bn-link-toolbar, .bn-drag-handle-menu, .bn-menu-dropdown, [role="menu"], [role="listbox"]'
        )
      )
        return
      // "Outside every block" — deliberately NOT the same test as the marquee
      // start rule's "is there text here". See marquee-hit-test.ts.
      if (!isOutsideAllBlocks(target)) return
      event.preventDefault()
      focusAtEndRef.current?.(event.clientY)
    }
    marqueeZoneEl.addEventListener('mousedown', handler)
    return () => marqueeZoneEl.removeEventListener('mousedown', handler)
  }, [marqueeZoneEl])

  const { activeHeadingId } = useActiveHeading({
    headings,
    offset: 120,
    scrollContainerRef: journalScrollRef
  })

  const documentStats = useMemo(() => {
    if (!entry) return undefined
    return {
      wordCount: entry.wordCount ?? 0,
      characterCount: entry.characterCount ?? 0,
      createdAt: entry.createdAt ?? null,
      modifiedAt: entry.modifiedAt ?? null
    }
  }, [entry])

  // Tags & Properties
  const [pendingTagColors, setPendingTagColors] = useState(() => new Map<string, string>())

  // Maps keyed by lowercase: tag identity is case-insensitive, display keeps user casing
  const tagColorMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const tagInfo of allAvailableTags) {
      map.set(foldTag(tagInfo.tag), tagInfo.color)
    }
    // Just-created tags aren't in allAvailableTags until reindex+refetch;
    // without this the editor pill falls back to the hashed default color
    for (const [key, color] of pendingTagColors) {
      if (!map.has(key)) map.set(key, color)
    }
    return map
  }, [allAvailableTags, pendingTagColors])

  const tagIconMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const tagInfo of allAvailableTags) {
      if (tagInfo.icon) map.set(foldTag(tagInfo.tag), tagInfo.icon)
    }
    return map
  }, [allAvailableTags])

  const journalTags: Tag[] = useMemo(() => {
    return (entry?.tags || []).map((tagName) => ({
      id: tagName,
      name: tagName,
      color: tagColorMap.get(foldTag(tagName)) ?? pendingTagColors.get(foldTag(tagName)) ?? '',
      icon: tagIconMap.get(foldTag(tagName)) ?? null
    }))
  }, [entry?.tags, tagColorMap, tagIconMap, pendingTagColors])

  const availableTags: Tag[] = useMemo(() => {
    return allAvailableTags.map((tagInfo) => ({
      id: tagInfo.tag,
      name: tagInfo.tag,
      color: tagInfo.color
    }))
  }, [allAvailableTags])

  const recentTags = useMemo(() => {
    return availableTags.slice(0, 4)
  }, [availableTags])

  const {
    properties: rawProperties,
    newlyAddedPropertyId,
    handlePropertyChange,
    handleAddProperty,
    handleDeleteProperty,
    handlePropertyNameChange,
    handlePropertyOrderChange
  } = usePropertySection({
    entityId: entry?.id ?? null,
    includeExplicitType: true,
    canEdit: () => !fieldsReadOnly,
    onBlocked: () =>
      toast.error(
        notesT(
          isLocked
            ? isExcluded
              ? 'errors:note.excluded'
              : 'errors:vaultLock.noteReadOnly'
            : 'editor.databaseReadOnly'
        )
      )
  })

  const [propertiesCollapsed, togglePropertiesCollapsed, setPropertiesCollapsed] =
    usePropertiesCollapsed(entry?.id ?? '')

  const handleAddPropertyWithExpand = useCallback(
    (newProp: NewProperty) => {
      setPropertiesCollapsed(false)
      handleAddProperty(newProp)
    },
    [handleAddProperty, setPropertiesCollapsed]
  )

  const properties = useMemo(() => rawProperties.filter((p) => p.name !== 'date'), [rawProperties])

  // A journal property's recent history, off its row. Stable, so the memoized
  // InfoSection does not re-render on every keystroke in the entry.
  const renderPropertyHistory = useCallback(
    (property: Property, hovered: boolean) => (
      <PropertyHistoryButton
        property={property.name}
        propertyType={property.type}
        visible={hovered}
      />
    ),
    []
  )

  // Navigation
  const navigateToMonth = useCallback(
    (year: number, month: number) => {
      setDrill({ type: 'month', year, month })
    },
    [setDrill]
  )

  const navigateToYear = useCallback(
    (year: number) => {
      setDrill({ type: 'year', year })
    },
    [setDrill]
  )

  const navigateToDay = useCallback(
    (date: string, heading: string | null = null) => {
      setSelectedDateState(date)
      setDrill({ type: 'day' })
      openTab({
        type: 'journal',
        title: t('title'),
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: { date, headingText: heading ?? undefined }
      })
    },
    [openTab, setDrill, t]
  )

  const navigateBack = useCallback(() => {
    if (currentViewState.type === 'month') {
      navigateToYear(currentViewState.year)
    } else if (currentViewState.type === 'year') {
      navigateToDay(selectedDate)
    }
  }, [currentViewState, selectedDate, navigateToYear, navigateToDay])

  const handleTodayClick = useCallback(() => navigateToDay(today), [today, navigateToDay])

  const handlePreviousDay = useCallback(() => {
    const prevDay = addDays(selectedDateObj, -1)
    navigateToDay(formatDateToISO(prevDay))
  }, [selectedDateObj, navigateToDay])

  const handleNextDay = useCallback(() => {
    const nextDay = addDays(selectedDateObj, 1)
    navigateToDay(formatDateToISO(nextDay))
  }, [selectedDateObj, navigateToDay])

  // Year jumps land only on years that have an entry on this day (newest first).
  const { entries: sameDayEntries } = useSameDayEntries(selectedDate)
  const previousYearDate = sameDayEntries.find((e) => e.date < selectedDate)?.date ?? null
  const nextYearDate = sameDayEntries.findLast((e) => e.date > selectedDate)?.date ?? null

  const handlePreviousYearSameDay = useCallback(() => {
    if (previousYearDate) navigateToDay(previousYearDate)
  }, [previousYearDate, navigateToDay])

  const handleNextYearSameDay = useCallback(() => {
    if (nextYearDate) navigateToDay(nextYearDate)
  }, [nextYearDate, navigateToDay])

  const handlePreviousMonth = useCallback(() => {
    if (currentViewState.type === 'month') {
      const newMonth = currentViewState.month === 0 ? 11 : currentViewState.month - 1
      const newYear =
        currentViewState.month === 0 ? currentViewState.year - 1 : currentViewState.year
      setDrill({ type: 'month', year: newYear, month: newMonth })
    }
  }, [currentViewState, setDrill])

  const handleNextMonth = useCallback(() => {
    if (currentViewState.type === 'month') {
      const newMonth = currentViewState.month === 11 ? 0 : currentViewState.month + 1
      const newYear =
        currentViewState.month === 11 ? currentViewState.year + 1 : currentViewState.year
      setDrill({ type: 'month', year: newYear, month: newMonth })
    }
  }, [currentViewState, setDrill])

  const handlePreviousYear = useCallback(() => {
    if (currentViewState.type === 'year') {
      setDrill({ type: 'year', year: currentViewState.year - 1 })
    }
  }, [currentViewState, setDrill])

  const handleNextYear = useCallback(() => {
    if (currentViewState.type === 'year') {
      setDrill({ type: 'year', year: currentViewState.year + 1 })
    }
  }, [currentViewState, setDrill])

  const handleNavigationPrevious = useCallback(() => {
    switch (currentViewState.type) {
      case 'day':
        handlePreviousDay()
        break
      case 'month':
        handlePreviousMonth()
        break
      case 'year':
        handlePreviousYear()
        break
    }
  }, [currentViewState.type, handlePreviousDay, handlePreviousMonth, handlePreviousYear])

  const handleNavigationNext = useCallback(() => {
    switch (currentViewState.type) {
      case 'day':
        handleNextDay()
        break
      case 'month':
        handleNextMonth()
        break
      case 'year':
        handleNextYear()
        break
    }
  }, [currentViewState.type, handleNextDay, handleNextMonth, handleNextYear])

  // Editor Handlers
  const handleMarkdownChange = useCallback(
    (markdown: string) => updateContent(markdown),
    [updateContent]
  )
  const review = useCriticMarkupReview({
    markdown: editorState.content,
    onMarkdownChange: handleMarkdownChange
  })
  const hasReviewContent = review.marks.length > 0 || !!review.activeDraft
  // An agent edit to this day's entry is reviewed here, in place of the editor.
  // Only the day view shows a body to review it in.
  const isDayView = currentViewState.type === 'day'
  const agentReviewTarget = useMemo(
    () => (isDayView ? ({ kind: 'journal', date: selectedDate } as const) : null),
    [isDayView, selectedDate]
  )
  const agentReview = useAgentBodyReview(agentReviewTarget)

  // Folding: the same level view as a note, for the day on screen (see components/note/fold/).
  const fold = useNoteFold(
    isDayView && !isLocked && !agentReview ? entryId : null,
    entry?.wordCount ?? 0
  )

  // Mind map, wired as on the note page: composed onto the review's
  // editor-ready callback so it reads the live block tree of the editor that
  // stays mounted (hidden) behind it.
  const mindMap = useMindMap({
    noteId: entryId ?? '',
    noteTitle: journalNoteTitle,
    onEditorReady: review.handleEditorReady
  })
  const {
    refresh: refreshMindMap,
    handleEditorReady: mindMapEditorReady,
    close: closeMindMap
  } = mindMap
  const isMindMapOpen = isDayView && mindMap.isOpen
  // The attachments dialog reads original filenames off the live block tree.
  const attachmentsEditorRef = useRef<unknown>(null)
  const handleEditorReady = useCallback(
    (editor: unknown) => {
      attachmentsEditorRef.current = editor
      mindMapEditorReady(editor)
    },
    [mindMapEditorReady]
  )
  const getAttachmentOriginalNames = useCallback(
    () => collectOriginalNames(attachmentsEditorRef.current),
    []
  )
  // A restored tab reopens the map before the body has loaded; the heading set
  // arriving is the signal that the block tree behind the map is real.
  useEffect(() => {
    refreshMindMap()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- dependency is an intentional re-run trigger (token/identity), not read by the effect
  }, [headings, refreshMindMap])
  const {
    shiftStyle: railShiftStyle,
    railHidden,
    setContentEl: setRailContentEl
  } = useReviewRailShift(journalScrollEl, {
    railEnabled: hasReviewContent,
    fullWidth: isFullWidth
  })
  // Full width keeps the reserved grid column; otherwise the rail hangs off the
  // centered content column and the group is shifted as a unit.
  const showGridRail = hasReviewContent && isFullWidth
  const showCanvasRail = hasReviewContent && !isFullWidth && !railHidden
  const handleContentChange = useCallback((_newBlocks: Block[]) => {}, [])
  const handleLinkClick = useCallback((href: string) => openLink(href), [])

  /**
   * Scrolls to a heading by TEXT, which is all `[[#Heading]]` carries — a block
   * id is minted per document and means nothing to the link that named it.
   * Matching is trimmed and case-folded, and the first heading that matches
   * wins: the link records no level and no ordinal. Same rule as the note page.
   */
  const scrollToHeadingText = useCallback(
    (headingText: string, smooth: boolean): boolean => {
      const wanted = normalizeHeading(headingText)
      const match = headings.find((heading) => normalizeHeading(heading.text) === wanted)
      if (!match) return false
      return scrollToHeadingBlock(editorContainerRef.current, match.id, { smooth })
    },
    [headings]
  )

  const requestedHeadingId = useEffectEvent(() => {
    const wanted = normalizeHeading(headingRequest ?? '')
    return headings.find((heading) => normalizeHeading(heading.text) === wanted)?.id ?? null
  })
  useEffect(() => {
    if (!headingRequest || isDataPending) return undefined
    return scrollToHeadingWhenReady({
      getContainer: () => editorContainerRef.current,
      getHeadingId: requestedHeadingId,
      smooth: false,
      timeoutMs: RESTORE_MAX_MS,
      onSettled: () => setHeadingRequest(undefined)
    })
  }, [headingRequest, isDataPending, setHeadingRequest])

  const showDialog = dialog.show
  useEffect(() => {
    /* oxlint-disable react-you-might-not-need-an-effect/no-event-handler -- the request arrives via tab state from the toast; the effect takes it once the day loaded */
    if (!versionsRequested || isDataPending) return
    if (drill.type !== 'day') setDrill(DEFAULT_JOURNAL_DRILL)
    if (entry) showDialog('versionHistory')
    /* oxlint-enable react-you-might-not-need-an-effect/no-event-handler */
    setVersionsRequested(false)
  }, [
    versionsRequested,
    isDataPending,
    drill.type,
    setDrill,
    entry,
    showDialog,
    setVersionsRequested
  ])

  const handleInternalLinkClick = useCallback(
    async (linkedNoteIdOrTitle: string, open?: WikiLinkOpenTarget) => {
      const target = linkedNoteIdOrTitle?.trim()
      if (!target) return

      // `[[#Heading]]` addresses the entry it is written in: no tab, no lookup,
      // just a jump inside content already on screen.
      const sameEntry = splitWikiTarget(target)
      if (sameEntry.heading && !sameEntry.note) {
        scrollToHeadingText(sameEntry.heading, !prefersReducedMotion)
        return
      }

      // An explicit gesture (middle-click, the link menu) picks where it opens.
      const openLinked = (tab: Parameters<typeof openTab>[0]): void => {
        if (open === 'side') openToTheSide(tab)
        else if (open) openInNewTab(tab, { background: open === 'backgroundTab' })
        else openTab(tab)
      }

      try {
        const resolution = await resolveWikiLink(target)
        switch (resolution.type) {
          case 'file':
            openLinked({
              type: 'file',
              title: resolution.title,
              icon: resolution.icon,
              path: `/file/${resolution.id}`,
              entityId: resolution.id,
              isPinned: false,
              isModified: false,
              isPreview: false,
              isDeleted: false
            })
            break
          case 'note':
            // The heading rides along; the note page does the positioning.
            openLinked({
              type: 'note',
              title: resolution.title,
              icon: 'file-text',
              path: `/notes/${resolution.id}`,
              entityId: resolution.id,
              isPinned: false,
              isModified: false,
              isPreview: false,
              isDeleted: false,
              ...(resolution.heading && { viewState: { headingText: resolution.heading } })
            })
            break
          case 'canvas':
            // No editor to land inside, so no heading to carry (#1983).
            openLinked({
              type: 'canvas',
              title: resolution.title,
              icon: 'pen-tool',
              path: `/canvas/${resolution.id}`,
              entityId: resolution.id,
              isPinned: false,
              isModified: false,
              isPreview: false,
              isDeleted: false
            })
            break
          case 'journal':
            // Another day of this journal: plain clicks stay on this page.
            if (open) openLinked(journalDayTab(resolution.id, resolution.heading))
            else navigateToDay(resolution.id, resolution.heading)
            break
          case 'create':
            // Same confirm dialog as the note editor (#1716) instead of the
            // old dead-end "not found" toast.
            setPendingWikiLinkCreate(resolution.title)
            break
          case 'not-found':
            toast.error(t('toast.fileNotFound', { target }))
            break
        }
      } catch (err) {
        log.error('Failed to resolve wiki link:', err)
        toast.error(t('toast.openLinkedItemFailed'))
      }
    },
    [
      openTab,
      openInNewTab,
      openToTheSide,
      t,
      scrollToHeadingText,
      prefersReducedMotion,
      navigateToDay
    ]
  )

  // The confirmed half of the wiki-link create dialog: create in the default
  // folder, then open the new note the way the resolved-note branch does.
  const handleWikiLinkCreateConfirm = useCallback(
    async (title: string) => {
      try {
        const result = await createNote.mutateAsync({ title })
        if (!result.success || !result.note) {
          toast.error(t('toast.createLinkedFailed'))
          return
        }
        openTab({
          type: 'note',
          title: result.note.title,
          icon: 'file-text',
          path: `/notes/${result.note.id}`,
          entityId: result.note.id,
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false
        })
      } catch (err) {
        log.error('Failed to create linked note:', err)
        toast.error(t('toast.createLinkedFailed'))
      }
    },
    [createNote, openTab, t]
  )

  // The drawer sits under the map's overlay, so the map gives the entry back first.
  const handleOpenTask = useCallback(
    (taskId: string) => {
      closeMindMap()
      openTaskDetail(taskId)
    },
    [closeMindMap, openTaskDetail]
  )

  // Mind map navigation. Outline clicks go through it too: with the map closed
  // it scrolls the heading into view scoped to this pane's editor container,
  // which is what the outline did before.
  const dayBodyRef = useRef<HTMLDivElement>(null)
  const mindMapFocusRef = useRef<((blockId: string) => boolean) | null>(null)
  const handleMindMapFocusChange = useCallback(
    (focusBlock: ((blockId: string) => boolean) | null) => {
      mindMapFocusRef.current = focusBlock
    },
    []
  )
  const getEditorContainer = useCallback(() => editorContainerRef.current, [])
  const getDayBody = useCallback(() => dayBodyRef.current, [])
  const openLinkedNote = useCallback(
    (wikiTarget: string) => void handleInternalLinkClick(wikiTarget),
    [handleInternalLinkClick]
  )
  const mindMapNavigation = useMindMapNavigation({
    close: mindMap.close,
    expandBranch: mindMap.expandBranch,
    getContainer: getEditorContainer,
    getTopElement: getDayBody,
    smooth: !prefersReducedMotion,
    openNote: openLinkedNote,
    openTask: handleOpenTask,
    focusBlock: (blockId: string) => mindMapFocusRef.current?.(blockId) === true
  })

  const { commands: journalCommands, runMenuAction } = useJournalCommands({
    viewType: currentViewState.type,
    isToday,
    entryId,
    isLocked,
    hasOwnLock,
    isFullWidth,
    isLocalGraphOpen,
    setIsLocalGraphOpen,
    dialog,
    openTemplateInsertRef,
    openFind: findInPage.open,
    goPrevious: handleNavigationPrevious,
    goNext: handleNavigationNext,
    goToday: handleTodayClick,
    goPreviousYear: previousYearDate ? handlePreviousYearSameDay : null,
    goNextYear: nextYearDate ? handleNextYearSameDay : null,
    toggleAllYears,
    allYearsView: journalSettings.allYearsView,
    isBookmarked,
    toggleBookmark: handleBookmarkToggle,
    toggleFullWidth: toggleJournalWidth,
    mindMap
  })
  const runJournal = (id: keyof typeof journalCommands): void =>
    void journalCommands[id].run({ source: 'ui' })

  const handleDeleteConfirm = useCallback(async () => {
    if (isDeleting) return
    setIsDeleting(true)
    try {
      const deleted = await deleteEntry()
      if (!deleted.success) {
        toast.error(deleted.error ?? t('toast.deleteFailed'))
        return
      }
      dialog.close()
      setIsLocalGraphOpen(false)
      // The editor still holds the deleted body; a fresh one starts the day
      // empty instead of saving the old text back on the next keystroke.
      setEditorRevision((count) => count + 1)
    } finally {
      setIsDeleting(false)
    }
    // oxlint-disable-next-line react/memo-dependencies -- dependency list is intentional; compiler trace misreads indirect closure
  }, [isDeleting, deleteEntry, t, dialog])

  const handleHeadingsChange = useCallback((newHeadings: HeadingInfo[]) => {
    setHeadings(
      newHeadings.map((h) => ({
        id: h.id,
        level: h.level,
        text: h.text,
        position: h.position
      }))
    )
  }, [])

  // Tag Handlers - use refs to avoid dependency on entry (which changes on every keystroke)
  const handleAddTag = useCallback(
    (tagId: string) => {
      const tagToAdd = availableTags.find((tg) => tg.id === tagId)
      const currentTags = entryTags
      if (tagToAdd && !currentTags.includes(tagToAdd.name)) {
        updateTags([...currentTags, tagToAdd.name])
      }
    },
    [availableTags, entryTags, updateTags]
  )

  const handleCreateTag = useCallback(
    (name: string, color: string) => {
      setPendingTagColors((prev) => new Map(prev).set(foldTag(name), color))
      const currentTags = entryTags
      if (!currentTags.includes(name)) {
        updateTags([...currentTags, name])
      }
    },
    [entryTags, updateTags]
  )

  const handleRemoveTag = useCallback(
    (tagId: string) => {
      const currentTags = entryTags
      updateTags(currentTags.filter((tg) => tg !== tagId))
    },
    [entryTags, updateTags]
  )

  const handleInlineTagsChange = useInlineTagEdits(
    useCallback(
      (edit: InlineTagEdit) => {
        const holds = (tag: string): boolean =>
          entryTags.some((held) => foldTag(held) === foldTag(tag))
        const add = edit.add.filter((tag) => !holds(tag))
        const remove = edit.remove.filter(holds)
        if (add.length > 0 || remove.length > 0) updateInlineTags({ add, remove })
      },
      [entryTags, updateInlineTags]
    )
  )

  // Backlinks transform
  const backlinks: Backlink[] = useMemo(() => {
    return rawBacklinks.map((bl) => {
      const folderPath = bl.sourcePath
        .split('/')
        .slice(0, -1)
        .join('/')
        .replace(/^notes\//, '')
      // oxlint-disable-next-line react/purity -- wall-clock read is intentional; recomputed only when memo inputs change
      return toBacklink(bl, folderPath, new Date())
    })
  }, [rawBacklinks])

  const handleBacklinkClick = useCallback(
    (backlinkNoteId: string) => {
      const backlink = backlinks.find((bl) => bl.noteId === backlinkNoteId)
      const noteTitle = backlink?.noteTitle || 'Note'

      if (backlinkNoteId.startsWith('j')) {
        const dateStr = backlinkNoteId.slice(1)
        navigateToDay(dateStr)
      } else {
        openTab({
          type: 'note',
          title: noteTitle,
          icon: 'file-text',
          path: `/notes/${backlinkNoteId}`,
          entityId: backlinkNoteId,
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false
        })
      }
    },
    [openTab, backlinks, navigateToDay]
  )

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const activeElement = document.activeElement
        if (isContentEditableElement(activeElement)) {
          e.preventDefault()
          activeElement.blur()
          return
        }

        if (currentViewState.type === 'month' || currentViewState.type === 'year') {
          e.preventDefault()
          navigateBack()
          return
        }
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (currentViewState.type !== 'day') return
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
        if (isKeyboardEditingElementFocused()) return

        e.preventDefault()
        if (e.key === 'ArrowLeft') {
          handlePreviousDay()
        } else {
          handleNextDay()
        }
        return
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [currentViewState, handleNextDay, handlePreviousDay, navigateBack])

  const handleErrorRecover = useCallback(() => {
    setEditorRevision((count) => count + 1)
  }, [])

  return (
    <JournalErrorBoundary
      date={selectedDate}
      onRecover={handleErrorRecover}
      onError={(error, errorInfo) => {
        log.error('Error caught by boundary:', error, errorInfo)
      }}
    >
      <div className={cn('flex h-full w-full overflow-hidden bg-background', className)}>
        {/* Main Content Area */}
        <main
          className={cn('flex-1 min-w-0 h-full relative flex flex-col')}
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- CSS custom property is not in CSSProperties; standard React inline-style cast
          style={{ '--note-chrome-height': '2.25rem' } as CSSProperties}
        >
          <FindBar
            isOpen={findInPage.isOpen}
            query={findInPage.query}
            matchCount={findInPage.matchCount}
            currentIndex={findInPage.currentIndex}
            inputRef={findInPage.inputRef}
            onQueryChange={findInPage.setQuery}
            onNext={findInPage.next}
            onPrev={findInPage.prev}
            onClose={findInPage.close}
          />

          <div
            data-scrolled={isChromeScrolled || undefined}
            className="note-chrome absolute top-0 inset-x-0 z-30 flex items-center justify-between h-9 py-2 ps-6 pe-3 text-xs/4 [font-synthesis:none]"
          >
            <JournalBreadcrumb
              viewState={currentViewState}
              isToday={isToday}
              today={today}
              onPreviousDay={handlePreviousDay}
              onNextDay={handleNextDay}
              previousYearDate={previousYearDate}
              nextYearDate={nextYearDate}
              onPreviousYear={() => runJournal('journal.previousYear')}
              onNextYear={() => runJournal('journal.nextYear')}
              onMonthClick={navigateToMonth}
              onYearClick={navigateToYear}
              onTodayClick={handleTodayClick}
            />
            <div className="flex items-center gap-0.5">
              {fold.control && <FoldLevelControl {...fold.control} />}
              <JournalHeaderActions
                viewState={currentViewState}
                isBookmarked={isBookmarked}
                isFullWidth={isFullWidth}
                hasEntry={!!entry}
                journalDate={selectedDate}
                isMindMapAvailable={mindMap.isAvailable}
                isMindMapOpen={isMindMapOpen}
                isLocalGraphOpen={isLocalGraphOpen}
                lockAction={lockAction}
                onPrevious={() => runJournal('journal.previous')}
                onNext={() => runJournal('journal.next')}
                onToggleFullWidth={() => runJournal('journal.toggleFullWidth')}
                onBookmarkToggle={() => runJournal('journal.toggleBookmark')}
                onToggleMindMap={() => runJournal('journal.toggleMindMap')}
                onVersionHistory={() => runJournal('journal.versionHistory')}
                onExport={() => runJournal('journal.export')}
                onOpenSettings={() => openSettingsModal('journal')}
                onMenuAction={runMenuAction}
              />
            </div>
          </div>

          <div
            ref={setJournalScrollRef}
            onScroll={handleChromeScroll}
            className="flex-1 overflow-y-auto overflow-x-visible"
          >
            <div
              ref={setMarqueeZoneEl}
              className="marquee-zone relative min-h-full w-full flex flex-col"
            >
              <div
                className={cn(
                  'mx-auto w-full min-h-full flex flex-col pt-15 pb-10 lg:pb-16 transition-[max-width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
                  isFullWidth ? 'px-24 max-[920px]:px-8' : 'px-8 lg:px-12'
                )}
                style={{ maxWidth: isFullWidth ? '100%' : '64rem' }}
              >
                {/* No entrance animation: a day/view switch paints immediately */}
                <div
                  key={`${currentViewState.type}-${selectedDate}`}
                  className="flex flex-col flex-1 mx-auto w-full transition-[max-width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                >
                  {entryError && (
                    <div className="mb-4 px-4 py-3 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-sm">
                      <span className="font-medium">{t('toast.errorPrefix')}</span> {entryError}
                    </div>
                  )}

                  {currentViewState.type === 'day' && (
                    <div
                      ref={setRailContentEl}
                      // Hidden, never unmounted, while the mind map is open: the
                      // editor keeps its CRDT binding and undo history.
                      inert={isMindMapOpen || undefined}
                      aria-hidden={isMindMapOpen || undefined}
                      className={cn(
                        'w-full',
                        showGridRail
                          ? 'grid items-start gap-x-12 [grid-template-columns:minmax(0,1fr)_20rem] max-[920px]:grid-cols-1'
                          : 'mx-auto flex flex-col flex-1',
                        showCanvasRail && 'review-canvas',
                        isMindMapOpen && 'invisible pointer-events-none'
                      )}
                      style={{
                        maxWidth: isFullWidth ? '100%' : (journalContentWidth ?? '640px'),
                        ...railShiftStyle
                      }}
                    >
                      <div ref={dayBodyRef} className="min-w-0 flex flex-col flex-1">
                        <div
                          className="group/metadata flex flex-col gap-2.5 pb-[15px]"
                          data-marquee-ignore
                        >
                          {isLocked && <LockedNoteNotice excluded={isExcluded} />}
                          {entryId && <NoteFilesDownloadNotice key={entryId} noteId={entryId} />}
                          <JournalDateDisplay viewState={currentViewState} dateParts={dateParts} />
                          <NoteNamesLine
                            noteId={entryId}
                            title={selectedDate}
                            aliases={entry?.aliases ?? []}
                            disabled={fieldsReadOnly}
                          />
                          <TagsRow
                            tags={journalTags}
                            availableTags={availableTags}
                            recentTags={recentTags}
                            onAddTag={handleAddTag}
                            onCreateTag={handleCreateTag}
                            onRemoveTag={handleRemoveTag}
                            className="mb-0"
                            hideWhenEmpty
                            disabled={fieldsReadOnly}
                          />
                          {properties.length > 0 && (
                            <InfoSection
                              properties={properties}
                              newlyAddedPropertyId={newlyAddedPropertyId}
                              isExpanded={!propertiesCollapsed}
                              variant="embedded"
                              onToggleExpand={togglePropertiesCollapsed}
                              onPropertyChange={handlePropertyChange}
                              onPropertyNameChange={handlePropertyNameChange}
                              onPropertyOrderChange={handlePropertyOrderChange}
                              onAddProperty={handleAddPropertyWithExpand}
                              onDeleteProperty={handleDeleteProperty}
                              disabled={fieldsReadOnly}
                              renderPropertyAction={renderPropertyHistory}
                            />
                          )}

                          {/* Ghost affordance: add tag/property — fades in on hover/focus,
                              placed below the metadata so it never sits above the date */}
                          <GhostAffordanceRow
                            availableTags={availableTags}
                            recentTags={recentTags}
                            currentTagIds={journalTags.map((tg) => tg.id)}
                            onAddTag={handleAddTag}
                            onCreateTag={handleCreateTag}
                            onAddProperty={handleAddPropertyWithExpand}
                            existingNames={properties.map((p) => p.name)}
                            hideAddTag={journalTags.length > 0}
                            onAddName={
                              entryId && !entry?.aliases?.length
                                ? () => requestNoteNameInput(entryId)
                                : undefined
                            }
                            disabled={fieldsReadOnly}
                          />
                        </div>

                        <div
                          ref={editorContainerRef}
                          role="presentation"
                          className="editor-click-area flex-1 pb-[30vh] relative overflow-visible"
                          style={{ wordBreak: 'break-word', overflowWrap: 'break-word' }}
                        >
                          {showEditorLoading ? (
                            <div className="flex items-center justify-center h-[300px]">
                              <Loader2 className="size-6 animate-spin text-muted-foreground" />
                            </div>
                          ) : (
                            <>
                              {agentReview ? (
                                <AgentReviewSurface review={agentReview} noteId={entry?.id} />
                              ) : null}
                              {/* Hidden, never unmounted, while an agent edit is under
                              review: the editor keeps its Y.Doc binding and undo
                              history until the review is settled. */}
                              {/* A bound editor shows its own notice. */}
                              {databaseReadOnly && !entryId && (
                                <DatabaseReadOnlyNotice className="mb-2" />
                              )}
                              <FoldSurface fold={fold}>
                                <div
                                  className={cn(agentReview && 'hidden')}
                                  inert={Boolean(agentReview) || undefined}
                                >
                                  <ContentArea
                                    key={editorState.key}
                                    noteId={entry?.id}
                                    journalDate={selectedDate}
                                    // The editor shown while the day loads is replaced once it
                                    // has: what it took would be dropped, or saved and then
                                    // overwritten by the next save from the new one.
                                    editable={!fieldsReadOnly && editorLoadState === 'loaded'}
                                    initialContent={review.editorInitialContent}
                                    contentType="markdown"
                                    externalContentRevision={externalUpdateCount}
                                    placeholder={
                                      selectedDate > today
                                        ? t('editor.placeholder.future')
                                        : isToday
                                          ? t('editor.placeholder.today')
                                          : t('editor.placeholder.past')
                                    }
                                    stickyToolbar={editorSettings.toolbarMode === 'sticky'}
                                    onStickyToolbarChange={(sticky) =>
                                      void updateEditorSettings({
                                        toolbarMode: sticky ? 'sticky' : 'floating'
                                      })
                                    }
                                    spellCheck={editorSettings.spellCheck}
                                    onContentChange={handleContentChange}
                                    onMarkdownChange={handleMarkdownChange}
                                    onHeadingsChange={handleHeadingsChange}
                                    onLinkClick={handleLinkClick}
                                    onInternalLinkClick={(...args) =>
                                      void handleInternalLinkClick(...args)
                                    }
                                    noteTags={chipTags}
                                    onInlineTagsChange={handleInlineTagsChange}
                                    tagColorMap={tagColorMap}
                                    tagIconMap={tagIconMap}
                                    focusAtEndRef={focusAtEndRef}
                                    openTemplateInsertRef={openTemplateInsertRef}
                                    marqueeZoneEl={marqueeZoneEl}
                                    review={{
                                      plainMarkdown: review.plainMarkdown,
                                      marks: review.marks,
                                      hoveredMarkId: review.hoveredMarkId,
                                      onEditorReady: handleEditorReady,
                                      onAddComment: review.openCommentComposer,
                                      getMarkdownSourceOffsetForEditorOffset:
                                        review.getMarkdownSourceOffsetForEditorOffset,
                                      getEditorOffsetForMarkdownSourceOffset:
                                        review.getEditorOffsetForMarkdownSourceOffset,
                                      onPersistCurrentMarkdown: review.persistCurrentMarkdown,
                                      onPlainMarkdownChange: review.handlePlainMarkdownChange,
                                      onLivePlainMarkdownChange: review.followLivePlainMarkdown,
                                      onHoveredMarkChange: review.setHoveredMarkId,
                                      onMarkPositionsChange: review.setMarkPositions,
                                      onReplaceMarksFromYjs: review.replaceMarksFromYjs,
                                      onMarksDocBound: review.setMarksDocBound
                                    }}
                                  />
                                </div>
                              </FoldSurface>
                            </>
                          )}
                          {agentReview ? null : (
                            <ReviewBadgeLayer
                              review={review}
                              targetId={entry?.id}
                              containerRef={editorContainerRef}
                              active={railHidden}
                            />
                          )}
                        </div>

                        {!isJournalSettingsLoading &&
                          (journalSettings.showOnThisDay || journalSettings.allYearsView) && (
                            <JournalPastYears
                              date={selectedDate}
                              today={today}
                              allYears={journalSettings.allYearsView}
                              onToggleAllYears={() => runJournal('journal.toggleAllYears')}
                              onOpenDay={navigateToDay}
                            />
                          )}

                        {/* Excluded from marquee/focus-at-end so graph drags and
                            clicks are not hijacked by the editor's marquee zone. */}
                        {isLocalGraphOpen && entryId && (
                          <div className="mt-6" data-marquee-ignore>
                            <LocalGraphPanel
                              noteId={entryId}
                              onClose={() => setIsLocalGraphOpen(false)}
                              onOpenFullGraph={() => {
                                openTab({
                                  type: 'graph',
                                  title: 'Graph',
                                  icon: 'graph',
                                  path: '/graph',
                                  isPinned: false,
                                  isModified: false,
                                  isPreview: false,
                                  isDeleted: false
                                })
                              }}
                            />
                          </div>
                        )}

                        {(backlinks.length > 0 || outgoingLinks.length > 0) && (
                          <div className="mt-6 flex flex-col gap-6" data-marquee-ignore>
                            <BacklinksSection
                              backlinks={backlinks}
                              isLoading={backlinksLoading}
                              initialCount={5}
                              onBacklinkClick={handleBacklinkClick}
                            />
                            <OutgoingLinksSection
                              links={outgoingLinks}
                              onLinkClick={(title) => void handleInternalLinkClick(title)}
                            />
                          </div>
                        )}
                      </div>
                      {(showGridRail || showCanvasRail) && (
                        <div
                          data-journal-review-rail
                          data-marquee-ignore
                          className={
                            showGridRail
                              ? 'max-[920px]:hidden min-w-0 self-start'
                              : 'review-canvas-rail'
                          }
                        >
                          <ReviewRail review={review} targetId={entry?.id} />
                        </div>
                      )}
                    </div>
                  )}

                  {currentViewState.type === 'month' && (
                    <div className="flex flex-col flex-1" data-marquee-ignore>
                      <JournalDateDisplay
                        viewState={currentViewState}
                        dateParts={null}
                        className="mb-6"
                      />
                      <JournalMonthView
                        year={currentViewState.year}
                        month={currentViewState.month}
                        entries={monthEntries}
                        heatmapData={heatmapData}
                        onDayClick={navigateToDay}
                        className="flex-1"
                      />
                    </div>
                  )}

                  {currentViewState.type === 'year' && (
                    <div className="flex flex-col flex-1" data-marquee-ignore>
                      <JournalDateDisplay
                        viewState={currentViewState}
                        dateParts={null}
                        className="mb-6"
                      />
                      <JournalYearView
                        year={currentViewState.year}
                        monthStats={monthStats}
                        onMonthClick={(month) => navigateToMonth(currentViewState.year, month)}
                        className="flex-1"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Stats Footer - sticky at bottom of scroll area */}
            {!isJournalSettingsLoading &&
              journalSettings.showStatsFooter &&
              currentViewState.type === 'day' &&
              documentStats && (
                <JournalStatsFooter
                  wordCount={documentStats.wordCount}
                  characterCount={documentStats.characterCount}
                  createdAt={documentStats.createdAt}
                  modifiedAt={documentStats.modifiedAt}
                />
              )}
          </div>

          {isMindMapOpen && mindMap.map && (
            <div
              data-journal-mind-map-overlay
              className="absolute inset-x-0 bottom-0 top-[var(--note-chrome-height)] z-20"
            >
              <MindMapView
                map={mindMap.map}
                noteId={entryId ?? ''}
                noteTitle={journalNoteTitle}
                onActivateNode={mindMapNavigation.activateNode}
                initialFocusBlockId={activeHeadingId ?? null}
                onFocusChange={handleMindMapFocusChange}
              />
            </div>
          )}

          {currentViewState.type === 'day' && (
            <OutlineInfoPanel
              headings={headings}
              onHeadingClick={mindMapNavigation.navigateFromOutline}
              activeHeadingId={activeHeadingId ?? undefined}
              stats={documentStats}
              noteId={entryId}
            />
          )}
        </main>

        {/* Dialogs */}
        <WikiLinkCreateDialog
          targetTitle={pendingWikiLinkCreate}
          onClose={() => setPendingWikiLinkCreate(null)}
          onConfirm={(title) => void handleWikiLinkCreateConfirm(title)}
        />
        {entry && (
          <ExportDialog {...dialog.bind('export')} noteId={entry.id} noteTitle={journalNoteTitle} />
        )}
        {entryId && (
          <NoteAttachmentsDialog
            {...dialog.bind('attachments')}
            noteId={entryId}
            getOriginalNames={getAttachmentOriginalNames}
          />
        )}
        <SaveNoteAsTemplateDialog
          noteId={entryId}
          isOpen={dialog.is('saveAsTemplate')}
          onClose={dialog.close}
        />
        <AlertDialog {...dialog.bind('delete')}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('deleteConfirm.title')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('deleteConfirm.description', { title: journalNoteTitle })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDeleting}>
                {notesT('page.deleteConfirm.cancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault()
                  void handleDeleteConfirm()
                }}
                disabled={isDeleting}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {isDeleting
                  ? notesT('page.deleteConfirm.deleting')
                  : notesT('page.deleteConfirm.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {entry && (
          <VersionHistory
            {...dialog.bind('versionHistory')}
            noteId={entry.id}
            noteTitle={journalNoteTitle}
            onRestore={() => {
              void (async () => {
                await forceReload()
                setEditorRevision((count) => count + 1)
              })()
            }}
          />
        )}
      </div>
    </JournalErrorBoundary>
  )
}

export default JournalPage
