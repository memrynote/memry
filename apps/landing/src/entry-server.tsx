import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { StaticRouter } from 'react-router'
import { MotionConfig } from 'motion/react'
import { HelmetProvider, HelmetData, type HelmetServerState } from 'react-helmet-async'
import { AuthProvider } from '@/contexts/auth-context'
import { SiteShell } from '@/components/layout/SiteShell'
import { Home } from '@/pages/Home'
import { TestimonialsPage } from '@/pages/Testimonials'
import { FeaturesPage } from '@/pages/Features'
import { EditNotesOfflineAndSyncLaterPage } from '@/pages/EditNotesOfflineAndSyncLater'
import { ImportFromRoamResearchPage } from '@/pages/ImportFromRoamResearch'
import { SlashCommandsPage } from '@/pages/SlashCommands'
import { MarkdownShortcutsPage } from '@/pages/MarkdownShortcuts'
import { CodeBlockPage } from '@/pages/CodeBlock'
import { BuildDiagramPage } from '@/pages/BuildDiagram'
import { NoteWhiteboardPage } from '@/pages/NoteWhiteboard'
import { EmbedViewInNotePage } from '@/pages/EmbedViewInNote'
import { ChartAPropertyOverTimePage } from '@/pages/ChartAPropertyOverTime'
import { CreateNotePage } from '@/pages/CreateNote'
import { TurnCsvRowsIntoNotesPage } from '@/pages/TurnCsvRowsIntoNotes'
import { TurnOptionalFeaturesOnOrOffPage } from '@/pages/TurnOptionalFeaturesOnOrOff'
import { ImportFromNotionPage } from '@/pages/ImportFromNotion'
import { ImportFromBearPage } from '@/pages/ImportFromBear'
import { SearchInsidePdfsAndImagesPage } from '@/pages/SearchInsidePdfsAndImages'
import { SearchTheFullTextOfYourVaultPage } from '@/pages/SearchTheFullTextOfYourVault'
import { ConnectACloudAiProviderPage } from '@/pages/ConnectACloudAiProvider'
import { NarrowSearchResultsWithFiltersPage } from '@/pages/NarrowSearchResultsWithFilters'
import { DownloadAdditionalOcrLanguagesPage } from '@/pages/DownloadAdditionalOcrLanguages'
import { SearchByMeaningPage } from '@/pages/SearchByMeaning'
import { DiscoverRelatedNotesPage } from '@/pages/DiscoverRelatedNotes'
import { UseAnAgentFromYourTerminalPage } from '@/pages/UseAnAgentFromYourTerminal'
import { CreateANoteTemplatePage } from '@/pages/CreateANoteTemplate'
import { UseVariablesInTemplatesPage } from '@/pages/UseVariablesInTemplates'
import { SetADefaultTemplateForAFolderPage } from '@/pages/SetADefaultTemplateForAFolder'
import { TurnAnExistingNoteIntoATemplatePage } from '@/pages/TurnAnExistingNoteIntoATemplate'
import { CreateAndEditTablePage } from '@/pages/CreateAndEditTable'
import { CalloutsPage } from '@/pages/Callouts'
import { CreateToggleListPage } from '@/pages/CreateToggleList'
import { ArrangeBlocksInColumnsPage } from '@/pages/ArrangeBlocksInColumns'
import { WriteEquationsInLatexPage } from '@/pages/WriteEquationsInLatex'
import { MoveBlocksWithinANotePage } from '@/pages/MoveBlocksWithinANote'
import { CheckSpellingAndManageDictionaryEntriesPage } from '@/pages/CheckSpellingAndManageDictionaryEntries'
import { EditSelectedTextWithAiPage } from '@/pages/EditSelectedTextWithAi'
import { PreviewWebLinkPage } from '@/pages/PreviewWebLink'
import { AddCommentsToNotePage } from '@/pages/AddCommentsToNote'
import { ImportFromAppleNotesPage } from '@/pages/ImportFromAppleNotes'
import { AttachFilesToNotePage } from '@/pages/AttachFilesToNote'
import { ImportFromEvernotePage } from '@/pages/ImportFromEvernote'
import { ReadPdfInsideNotePage } from '@/pages/ReadPdfInsideNote'
import { ScanAPaperDocumentWithLensPage } from '@/pages/ScanAPaperDocumentWithLens'
import { AddAndPlayAudioInANotePage } from '@/pages/AddAndPlayAudioInANote'
import { AddACoverImagePage } from '@/pages/AddACoverImage'
import { UseACustomIconPage } from '@/pages/UseACustomIcon'
import { FindTextInTheCurrentNotePage } from '@/pages/FindTextInTheCurrentNote'
import { ReadANoteAtDifferentLevelsOfDetailPage } from '@/pages/ReadANoteAtDifferentLevelsOfDetail'
import { ViewANoteAsAMindMapPage } from '@/pages/ViewANoteAsAMindMap'
import { ReuseALiveBlockWithAPortalPage } from '@/pages/ReuseALiveBlockWithAPortal'
import { LockANoteAgainstEditsPage } from '@/pages/LockANoteAgainstEdits'
import { RestoreAnEarlierVersionOfANotePage } from '@/pages/RestoreAnEarlierVersionOfANote'
import { CheckWhetherANoteHasSyncedPage } from '@/pages/CheckWhetherANoteHasSynced'
import { ExportANoteAsMarkdownWithTheCliPage } from '@/pages/ExportANoteAsMarkdownWithTheCli'
import { ExportANoteToPdfPage } from '@/pages/ExportANoteToPdf'
import { ImportFromGoogleKeepPage } from '@/pages/ImportFromGoogleKeep'
import { ImportFromHtmlPage } from '@/pages/ImportFromHtml'
import { OrganizeNotesInNestedFoldersPage } from '@/pages/OrganizeNotesInNestedFolders'
import { LinkTwoNotesPage } from '@/pages/LinkTwoNotes'
import { LinkToASpecificHeadingPage } from '@/pages/LinkToASpecificHeading'
import { GiveANoteAnAliasPage } from '@/pages/GiveANoteAnAlias'
import { FindNotesThatLinkToThisNotePage } from '@/pages/FindNotesThatLinkToThisNote'
import { FindUnlinkedMentionsPage } from '@/pages/FindUnlinkedMentions'
import { ExploreYourNotesInGraphViewPage } from '@/pages/ExploreYourNotesInGraphView'
import { FindAndRepairBrokenLinksPage } from '@/pages/FindAndRepairBrokenLinks'
import { AddPropertiesToANotePage } from '@/pages/AddPropertiesToANote'
import { CreateFolderViewPage } from '@/pages/CreateFolderView'
import { CreateLocalMarkdownVaultPage } from '@/pages/CreateLocalMarkdownVault'
import { BookmarkFrequentlyUsedItemsPage } from '@/pages/BookmarkFrequentlyUsedItems'
import { ManageAndPinTabsPage } from '@/pages/ManageAndPinTabs'
import { NavigateWithKeyboardHintsPage } from '@/pages/NavigateWithKeyboardHints'
import { WorkInSplitPanesPage } from '@/pages/WorkInSplitPanes'
import { ChangeTheThemeAndColorModePage } from '@/pages/ChangeTheThemeAndColorMode'
import { RunACommandFromThePalettePage } from '@/pages/RunACommandFromThePalette'
import { CustomizeKeyboardShortcutsPage } from '@/pages/CustomizeKeyboardShortcuts'
import { CustomizeYourHomeDashboardPage } from '@/pages/CustomizeYourHomeDashboard'
import { ImportFromMarkdownPage } from '@/pages/ImportFromMarkdown'
import { ImportFromOneNotePage } from '@/pages/ImportFromOneNote'
import { OpenAnExistingFolderAsAVaultPage } from '@/pages/OpenAnExistingFolderAsAVault'
import { GroupNotesByPropertyPage } from '@/pages/GroupNotesByProperty'
import { FilterNotesAndSaveAViewPage } from '@/pages/FilterNotesAndSaveAView'
import { BrowseNotesInAGalleryPage } from '@/pages/BrowseNotesInAGallery'
import { VisualizeAFolderAsAChartPage } from '@/pages/VisualizeAFolderAsAChart'
import { EditMultipleNotesAtOncePage } from '@/pages/EditMultipleNotesAtOnce'
import { DefineFieldsForATagPage } from '@/pages/DefineFieldsForATag'
import { SuggestTagFieldValuesWithAiPage } from '@/pages/SuggestTagFieldValuesWithAi'
import { RunACustomPromptOnSelectedTextPage } from '@/pages/RunACustomPromptOnSelectedText'
import { OrganizeNotesWithTagsPage } from '@/pages/OrganizeNotesWithTags'
import { NotesFeaturePage } from '@/pages/Notes'
import { InboxFeaturePage } from '@/pages/Inbox'
import { SetUpAnIphoneActionButtonShortcutPage } from '@/pages/SetUpAnIphoneActionButtonShortcut'
import { ArchiveACapturePage } from '@/pages/ArchiveACapture'
import { CaptureEditableTextWithLensPage } from '@/pages/CaptureEditableTextWithLens'
import { CaptureIdeaInInboxPage } from '@/pages/CaptureIdeaInInbox'
import { RecordAVoiceMemoPage } from '@/pages/RecordAVoiceMemo'
import { TranscribeVoiceMemosOnYourDevicePage } from '@/pages/TranscribeVoiceMemosOnYourDevice'
import { ClipWebPageGuide } from '@/pages/ClipWebPage'
import { ImportHighlightsFromReadwisePage } from '@/pages/ImportHighlightsFromReadwise'
import { SaveASocialPostPage } from '@/pages/SaveASocialPost'
import { TakeAQuickNoteOverAnotherAppPage } from '@/pages/TakeAQuickNoteOverAnotherApp'
import { SaveAReadableCopyOfAnArticlePage } from '@/pages/SaveAReadableCopyOfAnArticle'
import { SyncArticlesFromReadwiseReaderPage } from '@/pages/SyncArticlesFromReadwiseReader'
import { ProcessInboxItemPage } from '@/pages/ProcessInboxItem'
import { ChooseAFolderWithLocalAiSuggestionsPage } from '@/pages/ChooseAFolderWithLocalAiSuggestions'
import { ProcessMultipleCapturesTogetherPage } from '@/pages/ProcessMultipleCapturesTogether'
import { FilterAndSearchTheInboxPage } from '@/pages/FilterAndSearchTheInbox'
import { SnoozeACapturePage } from '@/pages/SnoozeACapture'
import { ScheduleInboxReviewReminderPage } from '@/pages/ScheduleInboxReviewReminder'
import { ReadYourMonthlyJournalHeatmapPage } from '@/pages/ReadYourMonthlyJournalHeatmap'
import { ImportFromNotePlanPage } from '@/pages/ImportFromNotePlan'
import { JournalFeaturePage } from '@/pages/Journal'
import { ChooseJournalTemplatesByWeekdayPage } from '@/pages/ChooseJournalTemplatesByWeekday'
import { WriteADailyJournalEntryPage } from '@/pages/WriteADailyJournalEntry'
import { TrackHabitsWithJournalPropertiesPage } from '@/pages/TrackHabitsWithJournalProperties'
import { RevisitEntriesFromPreviousYearsPage } from '@/pages/RevisitEntriesFromPreviousYears'
import { MoveABlockToAnotherJournalDayPage } from '@/pages/MoveABlockToAnotherJournalDay'
import { ImportFromRaindropPage } from '@/pages/ImportFromRaindrop'
import { AddDailyReadwiseHighlightsToYourJournalPage } from '@/pages/AddDailyReadwiseHighlightsToYourJournal'
import { ImportFromAppleJournalPage } from '@/pages/ImportFromAppleJournal'
import { SwitchBetweenListAndKanbanViewsPage } from '@/pages/SwitchBetweenListAndKanbanViews'
import { ImportTasksFromTodoistPage } from '@/pages/ImportTasksFromTodoist'
import { TasksFeaturePage } from '@/pages/Tasks'
import { CreateTaskWithQuickAddPage } from '@/pages/CreateTaskWithQuickAdd'
import { ReviewChangesToATaskPage } from '@/pages/ReviewChangesToATask'
import { SetAReminderOnANotePage } from '@/pages/SetAReminderOnANote'
import { SetAStartDateForATaskPage } from '@/pages/SetAStartDateForATask'
import { SetTaskDatesWithNaturalLanguagePage } from '@/pages/SetTaskDatesWithNaturalLanguage'
import { CreateACanvasPage } from '@/pages/CreateACanvas'
import { AddVaultItemsToACanvasPage } from '@/pages/AddVaultItemsToACanvas'
import { ConnectCardsOnACanvasPage } from '@/pages/ConnectCardsOnACanvas'
import { GroupCardsBySimilarityPage } from '@/pages/GroupCardsBySimilarity'
import { LinkAShapeToAVaultItemPage } from '@/pages/LinkAShapeToAVaultItem'
import { OrganizeCardsIntoSectionsPage } from '@/pages/OrganizeCardsIntoSections'
import { ArrangeCardsByPropertyPage } from '@/pages/ArrangeCardsByProperty'
import { OrganizeCanvasesInFoldersPage } from '@/pages/OrganizeCanvasesInFolders'
import { TurnAMindMapIntoACanvasPage } from '@/pages/TurnAMindMapIntoACanvas'
import { UseTheShapeLibraryPage } from '@/pages/UseTheShapeLibrary'
import { LinkATaskToACanvasPage } from '@/pages/LinkATaskToACanvas'
import { LinkTaskToNotePage } from '@/pages/LinkTaskToNote'
import { ConvertObsidianCheckboxesToTasksPage } from '@/pages/ConvertObsidianCheckboxesToTasks'
import { CreateATaskInsideANotePage } from '@/pages/CreateATaskInsideANote'
import { BreakATaskIntoSubtasksPage } from '@/pages/BreakATaskIntoSubtasks'
import { BuildAndSaveATaskFilterPage } from '@/pages/BuildAndSaveATaskFilter'
import { GroupAndSortTasksPage } from '@/pages/GroupAndSortTasks'
import { ImportTasksFromTickTickPage } from '@/pages/ImportTasksFromTickTick'
import { ChooseADefaultProjectPage } from '@/pages/ChooseADefaultProject'
import { ChooseVaultsToDownloadPage } from '@/pages/ChooseVaultsToDownload'
import { SetUpARecurringTaskPage } from '@/pages/SetUpARecurringTask'
import { UpdateMultipleTasksAtOncePage } from '@/pages/UpdateMultipleTasksAtOnce'
import { CustomizeProjectStatusesPage } from '@/pages/CustomizeProjectStatuses'
import { ReviewAProjectInTheProjectHubPage } from '@/pages/ReviewAProjectInTheProjectHub'
import { CalendarFeaturePage } from '@/pages/Calendar'
import { SyncAVaultAcrossDevicesPage } from '@/pages/SyncAVaultAcrossDevices'
import { ConnectACaldavAccountPage } from '@/pages/ConnectACaldavAccount'
import { LinkANewDeviceWithAQRCodePage } from '@/pages/LinkANewDeviceWithAQRCode'
import { ConnectGoogleCalendarPage } from '@/pages/ConnectGoogleCalendar'
import { SubscribeToAnIcsCalendarPage } from '@/pages/SubscribeToAnIcsCalendar'
import { PlanYourDayInTheDayPanelPage } from '@/pages/PlanYourDayInTheDayPanel'
import { SwitchCalendarViewsPage } from '@/pages/SwitchCalendarViews'
import { CreateACalendarEventPage } from '@/pages/CreateACalendarEvent'
import { RescheduleACalendarEventPage } from '@/pages/RescheduleACalendarEvent'
import { ScheduleATaskOnTheCalendarPage } from '@/pages/ScheduleATaskOnTheCalendar'
import { ShowCalendarsFromYourMacPage } from '@/pages/ShowCalendarsFromYourMac'
import { AddAWidgetPage } from '@/pages/AddAWidget'
import { ShowDatedNotesOnTheCalendarPage } from '@/pages/ShowDatedNotesOnTheCalendar'
import { CreateAProjectPage } from '@/pages/CreateAProject'
import { AIAgentFeaturePage } from '@/pages/AIAgent'
import { StartAnAgentChatPage } from '@/pages/StartAnAgentChat'
import { ConnectAnExternalClientOverMcpPage } from '@/pages/ConnectAnExternalClientOverMcp'
import { RunALocalAiModelWithOllamaPage } from '@/pages/RunALocalAiModelWithOllama'
import { WebClipperFeaturePage } from '@/pages/WebClipper'
import { DownloadPage } from '@/pages/Download'
import { DownloadStartedPage } from '@/pages/DownloadStarted'
import { CliPage } from '@/pages/Cli'
import { UseMemryNoteFromTheCommandLinePage } from '@/pages/UseMemryNoteFromTheCommandLine'
import { UseCasesPage } from '@/pages/UseCases'
import { AboutPage } from '@/pages/About'
import { BackUpYourRecoveryPhrasePage } from '@/pages/BackUpYourRecoveryPhrase'
import { RecoverAccessWithYourRecoveryPhrasePage } from '@/pages/RecoverAccessWithYourRecoveryPhrase'
import { SecurityPage } from '@/pages/Security'
import { UnderstandWhatEncryptionProtectsPage } from '@/pages/UnderstandWhatEncryptionProtects'
import { EncryptedNotesAppPage } from '@/pages/EncryptedNotesApp'
import { PricingPage } from '@/pages/Pricing'
import { FaqPage } from '@/pages/Faq'
import { ChangelogPage } from '@/pages/Changelog'
import { RoadmapPage } from '@/pages/Roadmap'
import { TermsPage } from '@/pages/Terms'
import { PrivacyPage } from '@/pages/Privacy'
import { RefundPage } from '@/pages/Refund'
import { IosBetaPage } from '@/pages/IosBeta'
import { TabletPage } from '@/pages/Tablet'
import { CheckoutPage } from '@/pages/Checkout'
import { LoginPage } from '@/pages/Login'
import { AuthCallbackPage } from '@/pages/AuthCallback'
import { RequireAuth } from '@/components/account/RequireAuth'
import { AccountLayout } from '@/components/account/AccountLayout'
import {
  ObsidianAlternativePage,
  NotionAlternativePage,
  NotePlanAlternativePage,
  CapacitiesAlternativePage,
  EvernoteAlternativePage,
  LogseqAlternativePage,
  AnytypeAlternativePage,
  AppleNotesAlternativePage,
  BearAlternativePage,
  RoamAlternativePage,
  OneNoteAlternativePage,
  UpNoteAlternativePage,
  JoplinAlternativePage,
  GoogleKeepAlternativePage,
  TanaAlternativePage,
  HeptabaseAlternativePage,
  StandardNotesAlternativePage,
  NotesnookAlternativePage,
  DayOneAlternativePage
} from '@/pages/AlternativePage'
import { ComparePage } from '@/pages/ComparePage'
import { BlogIndexPage } from '@/pages/BlogIndex'
import {
  JournalLongevityPostPage,
  E2EEncryptionPostPage,
  LocalFirstOfflinePostPage,
  TerminalPkmPostPage,
  MarkdownMigrationPostPage,
  BestE2EENotesPostPage,
  PrivateNotionAlternativesPostPage,
  PrivateJournalingAppsPostPage,
  BestJournalingAppsPostPage,
  OpenSourceNoteAppsPostPage
} from '@/pages/BlogPost'
import { NotFound } from '@/pages/NotFound'

// Account routes are gated by RequireAuth, which renders null until the client is
// ready, so prerendering emits an empty shell (no session/localStorage access during
// SSR). main.tsx re-renders via createRoot (not hydrate), so this shell is replaced
// on mount; it exists only so direct loads/refreshes get a file instead of a 404.
const accountShell = () => (
  <RequireAuth>
    <AccountLayout />
  </RequireAuth>
)

const ROUTE_MAP: Record<string, () => ReactNode> = {
  '/': () => <Home />,
  '/testimonials': () => <TestimonialsPage />,
  '/features': () => <FeaturesPage />,
  '/features/edit-notes-offline-and-sync-later': () => <EditNotesOfflineAndSyncLaterPage />,
  '/features/search-inside-pdfs-and-images': () => <SearchInsidePdfsAndImagesPage />,
  '/features/import-from-roam-research': () => <ImportFromRoamResearchPage />,
  '/features/search-the-full-text-of-your-vault': () => <SearchTheFullTextOfYourVaultPage />,
  '/features/narrow-search-results-with-filters': () => <NarrowSearchResultsWithFiltersPage />,
  '/features/download-additional-ocr-languages': () => <DownloadAdditionalOcrLanguagesPage />,
  '/features/search-by-meaning': () => <SearchByMeaningPage />,
  '/features/discover-related-notes': () => <DiscoverRelatedNotesPage />,
  '/features/use-an-agent-from-your-terminal': () => <UseAnAgentFromYourTerminalPage />,
  '/features/connect-a-cloud-ai-provider': () => <ConnectACloudAiProviderPage />,
  '/features/insert-blocks-with-slash-commands': () => <SlashCommandsPage />,
  '/features/format-text-with-markdown-shortcuts': () => <MarkdownShortcutsPage />,
  '/features/add-a-code-block': () => <CodeBlockPage />,
  '/features/build-a-diagram': () => <BuildDiagramPage />,
  '/features/draw-on-a-whiteboard-inside-a-note': () => <NoteWhiteboardPage />,
  '/features/embed-a-view-in-a-note': () => <EmbedViewInNotePage />,
  '/features/chart-a-property-over-time': () => <ChartAPropertyOverTimePage />,
  '/features/convert-obsidian-checkboxes-to-tasks': () => <ConvertObsidianCheckboxesToTasksPage />,
  '/features/create-a-note': () => <CreateNotePage />,
  '/features/import-from-notion': () => <ImportFromNotionPage />,
  '/features/import-from-bear': () => <ImportFromBearPage />,
  '/features/turn-csv-rows-into-notes': () => <TurnCsvRowsIntoNotesPage />,
  '/features/create-a-note-template': () => <CreateANoteTemplatePage />,
  '/features/use-variables-in-templates': () => <UseVariablesInTemplatesPage />,
  '/features/set-a-default-template-for-a-folder': () => <SetADefaultTemplateForAFolderPage />,
  '/features/turn-an-existing-note-into-a-template': () => <TurnAnExistingNoteIntoATemplatePage />,
  '/features/create-and-edit-a-table': () => <CreateAndEditTablePage />,
  '/features/highlight-important-text-with-callouts': () => <CalloutsPage />,
  '/features/create-a-toggle-list': () => <CreateToggleListPage />,
  '/features/arrange-blocks-in-columns': () => <ArrangeBlocksInColumnsPage />,
  '/features/write-equations-in-latex': () => <WriteEquationsInLatexPage />,
  '/features/move-blocks-within-a-note': () => <MoveBlocksWithinANotePage />,
  '/features/check-spelling-and-manage-dictionary-entries': () => (
    <CheckSpellingAndManageDictionaryEntriesPage />
  ),
  '/features/edit-selected-text-with-ai': () => <EditSelectedTextWithAiPage />,
  '/features/preview-a-web-link': () => <PreviewWebLinkPage />,
  '/features/add-comments-to-a-note': () => <AddCommentsToNotePage />,
  '/features/import-from-apple-notes': () => <ImportFromAppleNotesPage />,
  '/features/attach-files-to-a-note': () => <AttachFilesToNotePage />,
  '/features/import-from-evernote': () => <ImportFromEvernotePage />,
  '/features/read-a-pdf-inside-a-note': () => <ReadPdfInsideNotePage />,
  '/features/scan-a-paper-document-with-lens': () => <ScanAPaperDocumentWithLensPage />,
  '/features/add-and-play-audio-in-a-note': () => <AddAndPlayAudioInANotePage />,
  '/features/add-a-cover-image': () => <AddACoverImagePage />,
  '/features/use-a-custom-icon': () => <UseACustomIconPage />,
  '/features/find-text-in-the-current-note': () => <FindTextInTheCurrentNotePage />,
  '/features/read-a-note-at-different-levels-of-detail': () => (
    <ReadANoteAtDifferentLevelsOfDetailPage />
  ),
  '/features/view-a-note-as-a-mind-map': () => <ViewANoteAsAMindMapPage />,
  '/features/reuse-a-live-block-with-a-portal': () => <ReuseALiveBlockWithAPortalPage />,
  '/features/lock-a-note-against-edits': () => <LockANoteAgainstEditsPage />,
  '/features/restore-an-earlier-version-of-a-note': () => <RestoreAnEarlierVersionOfANotePage />,
  '/features/check-whether-a-note-has-synced': () => <CheckWhetherANoteHasSyncedPage />,
  '/features/export-a-note-as-markdown-with-the-cli': () => <ExportANoteAsMarkdownWithTheCliPage />,
  '/features/export-a-note-to-pdf': () => <ExportANoteToPdfPage />,
  '/features/import-from-google-keep': () => <ImportFromGoogleKeepPage />,
  '/features/import-from-html': () => <ImportFromHtmlPage />,
  '/features/organize-notes-in-nested-folders': () => <OrganizeNotesInNestedFoldersPage />,
  '/features/link-two-notes': () => <LinkTwoNotesPage />,
  '/features/link-to-a-specific-heading': () => <LinkToASpecificHeadingPage />,
  '/features/give-a-note-an-alias': () => <GiveANoteAnAliasPage />,
  '/features/find-notes-that-link-to-this-note': () => <FindNotesThatLinkToThisNotePage />,
  '/features/find-unlinked-mentions': () => <FindUnlinkedMentionsPage />,
  '/features/explore-your-notes-in-graph-view': () => <ExploreYourNotesInGraphViewPage />,
  '/features/find-and-repair-broken-links': () => <FindAndRepairBrokenLinksPage />,
  '/features/organize-notes-with-tags': () => <OrganizeNotesWithTagsPage />,
  '/features/add-properties-to-a-note': () => <AddPropertiesToANotePage />,
  '/features/create-a-folder-view': () => <CreateFolderViewPage />,
  '/features/create-a-local-markdown-vault': () => <CreateLocalMarkdownVaultPage />,
  '/features/customize-your-home-dashboard': () => <CustomizeYourHomeDashboardPage />,
  '/features/turn-optional-features-on-or-off': () => <TurnOptionalFeaturesOnOrOffPage />,
  '/features/bookmark-frequently-used-items': () => <BookmarkFrequentlyUsedItemsPage />,
  '/features/manage-and-pin-tabs': () => <ManageAndPinTabsPage />,
  '/features/navigate-with-keyboard-hints': () => <NavigateWithKeyboardHintsPage />,
  '/features/work-in-split-panes': () => <WorkInSplitPanesPage />,
  '/features/change-the-theme-and-color-mode': () => <ChangeTheThemeAndColorModePage />,
  '/features/run-a-command-from-the-palette': () => <RunACommandFromThePalettePage />,
  '/features/customize-keyboard-shortcuts': () => <CustomizeKeyboardShortcutsPage />,
  '/features/import-from-markdown': () => <ImportFromMarkdownPage />,
  '/features/import-from-onenote': () => <ImportFromOneNotePage />,
  '/features/open-an-existing-folder-as-a-vault': () => <OpenAnExistingFolderAsAVaultPage />,
  '/features/group-notes-by-property': () => <GroupNotesByPropertyPage />,
  '/features/filter-notes-and-save-a-view': () => <FilterNotesAndSaveAViewPage />,
  '/features/browse-notes-in-a-gallery': () => <BrowseNotesInAGalleryPage />,
  '/features/visualize-a-folder-as-a-chart': () => <VisualizeAFolderAsAChartPage />,
  '/features/edit-multiple-notes-at-once': () => <EditMultipleNotesAtOncePage />,
  '/features/define-fields-for-a-tag': () => <DefineFieldsForATagPage />,
  '/features/suggest-tag-field-values-with-ai': () => <SuggestTagFieldValuesWithAiPage />,
  '/features/run-a-custom-prompt-on-selected-text': () => <RunACustomPromptOnSelectedTextPage />,
  '/features/notes': () => <NotesFeaturePage />,
  '/features/inbox': () => <InboxFeaturePage />,
  '/features/set-up-an-iphone-action-button-shortcut': () => (
    <SetUpAnIphoneActionButtonShortcutPage />
  ),
  '/features/archive-a-capture': () => <ArchiveACapturePage />,
  '/features/capture-an-idea-in-the-inbox': () => <CaptureIdeaInInboxPage />,
  '/features/capture-editable-text-with-lens': () => <CaptureEditableTextWithLensPage />,
  '/features/record-a-voice-memo': () => <RecordAVoiceMemoPage />,
  '/features/transcribe-voice-memos-on-your-device': () => <TranscribeVoiceMemosOnYourDevicePage />,
  '/features/clip-a-web-page-from-your-browser': () => <ClipWebPageGuide />,
  '/features/import-highlights-from-readwise': () => <ImportHighlightsFromReadwisePage />,
  '/features/save-a-social-post': () => <SaveASocialPostPage />,
  '/features/take-a-quick-note-over-another-app': () => <TakeAQuickNoteOverAnotherAppPage />,
  '/features/save-a-readable-copy-of-an-article': () => <SaveAReadableCopyOfAnArticlePage />,
  '/features/sync-articles-from-readwise-reader': () => <SyncArticlesFromReadwiseReaderPage />,
  '/features/process-an-inbox-item': () => <ProcessInboxItemPage />,
  '/features/import-from-raindrop': () => <ImportFromRaindropPage />,
  '/features/choose-a-folder-with-local-ai-suggestions': () => (
    <ChooseAFolderWithLocalAiSuggestionsPage />
  ),
  '/features/process-multiple-captures-together': () => <ProcessMultipleCapturesTogetherPage />,
  '/features/filter-and-search-the-inbox': () => <FilterAndSearchTheInboxPage />,
  '/features/snooze-a-capture': () => <SnoozeACapturePage />,
  '/features/schedule-an-inbox-review-reminder': () => <ScheduleInboxReviewReminderPage />,
  '/features/read-your-monthly-journal-heatmap': () => <ReadYourMonthlyJournalHeatmapPage />,
  '/features/import-from-noteplan': () => <ImportFromNotePlanPage />,
  '/features/journal': () => <JournalFeaturePage />,
  '/features/choose-journal-templates-by-weekday': () => <ChooseJournalTemplatesByWeekdayPage />,
  '/features/write-a-daily-journal-entry': () => <WriteADailyJournalEntryPage />,
  '/features/track-habits-with-journal-properties': () => <TrackHabitsWithJournalPropertiesPage />,
  '/features/revisit-entries-from-previous-years': () => <RevisitEntriesFromPreviousYearsPage />,
  '/features/move-a-block-to-another-journal-day': () => <MoveABlockToAnotherJournalDayPage />,
  '/features/add-daily-readwise-highlights-to-your-journal': () => (
    <AddDailyReadwiseHighlightsToYourJournalPage />
  ),
  '/features/import-from-apple-journal': () => <ImportFromAppleJournalPage />,
  '/features/switch-between-list-and-kanban-views': () => <SwitchBetweenListAndKanbanViewsPage />,
  '/features/import-tasks-from-todoist': () => <ImportTasksFromTodoistPage />,
  '/features/tasks': () => <TasksFeaturePage />,
  '/features/create-a-task-with-quick-add': () => <CreateTaskWithQuickAddPage />,
  '/features/review-changes-to-a-task': () => <ReviewChangesToATaskPage />,
  '/features/set-a-reminder-on-a-note': () => <SetAReminderOnANotePage />,
  '/features/set-a-start-date-for-a-task': () => <SetAStartDateForATaskPage />,
  '/features/set-task-dates-with-natural-language': () => <SetTaskDatesWithNaturalLanguagePage />,
  '/features/create-a-canvas': () => <CreateACanvasPage />,
  '/features/add-vault-items-to-a-canvas': () => <AddVaultItemsToACanvasPage />,
  '/features/connect-cards-on-a-canvas': () => <ConnectCardsOnACanvasPage />,
  '/features/group-cards-by-similarity': () => <GroupCardsBySimilarityPage />,
  '/features/link-a-shape-to-a-vault-item': () => <LinkAShapeToAVaultItemPage />,
  '/features/organize-cards-into-sections': () => <OrganizeCardsIntoSectionsPage />,
  '/features/arrange-cards-by-property': () => <ArrangeCardsByPropertyPage />,
  '/features/organize-canvases-in-folders': () => <OrganizeCanvasesInFoldersPage />,
  '/features/turn-a-mind-map-into-a-canvas': () => <TurnAMindMapIntoACanvasPage />,
  '/features/use-the-shape-library': () => <UseTheShapeLibraryPage />,
  '/features/link-a-task-to-a-canvas': () => <LinkATaskToACanvasPage />,
  '/features/link-a-task-to-a-note': () => <LinkTaskToNotePage />,
  '/features/create-a-task-inside-a-note': () => <CreateATaskInsideANotePage />,
  '/features/break-a-task-into-subtasks': () => <BreakATaskIntoSubtasksPage />,
  '/features/build-and-save-a-task-filter': () => <BuildAndSaveATaskFilterPage />,
  '/features/group-and-sort-tasks': () => <GroupAndSortTasksPage />,
  '/features/import-tasks-from-ticktick': () => <ImportTasksFromTickTickPage />,
  '/features/choose-a-default-project': () => <ChooseADefaultProjectPage />,
  '/features/choose-which-vaults-to-download-on-a-new-device': () => <ChooseVaultsToDownloadPage />,
  '/features/set-up-a-recurring-task': () => <SetUpARecurringTaskPage />,
  '/features/update-multiple-tasks-at-once': () => <UpdateMultipleTasksAtOncePage />,
  '/features/customize-project-statuses': () => <CustomizeProjectStatusesPage />,
  '/features/review-a-project-in-the-project-hub': () => <ReviewAProjectInTheProjectHubPage />,
  '/features/calendar': () => <CalendarFeaturePage />,
  '/features/connect-a-caldav-account': () => <ConnectACaldavAccountPage />,
  '/features/sync-a-vault-across-devices': () => <SyncAVaultAcrossDevicesPage />,
  '/features/link-a-new-device-with-a-qr-code': () => <LinkANewDeviceWithAQRCodePage />,
  '/features/connect-google-calendar': () => <ConnectGoogleCalendarPage />,
  '/features/subscribe-to-an-ics-calendar': () => <SubscribeToAnIcsCalendarPage />,
  '/features/plan-your-day-in-the-day-panel': () => <PlanYourDayInTheDayPanelPage />,
  '/features/switch-calendar-views': () => <SwitchCalendarViewsPage />,
  '/features/create-a-calendar-event': () => <CreateACalendarEventPage />,
  '/features/reschedule-a-calendar-event': () => <RescheduleACalendarEventPage />,
  '/features/schedule-a-task-on-the-calendar': () => <ScheduleATaskOnTheCalendarPage />,
  '/features/show-calendars-from-your-mac': () => <ShowCalendarsFromYourMacPage />,
  '/features/add-a-widget-on-iphone-or-ipad': () => <AddAWidgetPage />,
  '/features/show-dated-notes-on-the-calendar': () => <ShowDatedNotesOnTheCalendarPage />,
  '/features/create-a-project': () => <CreateAProjectPage />,
  '/features/ai-agent': () => <AIAgentFeaturePage />,
  '/features/start-an-agent-chat': () => <StartAnAgentChatPage />,
  '/features/connect-an-external-client-over-mcp': () => <ConnectAnExternalClientOverMcpPage />,
  '/features/run-a-local-ai-model-with-ollama': () => <RunALocalAiModelWithOllamaPage />,
  '/features/web-clipper': () => <WebClipperFeaturePage />,
  '/download': () => <DownloadPage />,
  '/download/thanks': () => <DownloadStartedPage />,
  '/cli': () => <CliPage />,
  '/features/use-memrynote-from-the-command-line': () => <UseMemryNoteFromTheCommandLinePage />,
  '/use-cases': () => <UseCasesPage />,
  '/about': () => <AboutPage />,
  '/features/understand-what-encryption-protects': () => <UnderstandWhatEncryptionProtectsPage />,
  '/features/back-up-your-recovery-phrase': () => <BackUpYourRecoveryPhrasePage />,
  '/features/recover-access-with-your-recovery-phrase': () => (
    <RecoverAccessWithYourRecoveryPhrasePage />
  ),
  '/security': () => <SecurityPage />,
  '/encrypted-notes-app': () => <EncryptedNotesAppPage />,
  '/compare': () => <ComparePage />,
  '/obsidian-alternative': () => <ObsidianAlternativePage />,
  '/notion-alternative': () => <NotionAlternativePage />,
  '/noteplan-alternative': () => <NotePlanAlternativePage />,
  '/capacities-alternative': () => <CapacitiesAlternativePage />,
  '/evernote-alternative': () => <EvernoteAlternativePage />,
  '/logseq-alternative': () => <LogseqAlternativePage />,
  '/anytype-alternative': () => <AnytypeAlternativePage />,
  '/apple-notes-alternative': () => <AppleNotesAlternativePage />,
  '/bear-alternative': () => <BearAlternativePage />,
  '/roam-research-alternative': () => <RoamAlternativePage />,
  '/onenote-alternative': () => <OneNoteAlternativePage />,
  '/upnote-alternative': () => <UpNoteAlternativePage />,
  '/joplin-alternative': () => <JoplinAlternativePage />,
  '/google-keep-alternative': () => <GoogleKeepAlternativePage />,
  '/tana-alternative': () => <TanaAlternativePage />,
  '/heptabase-alternative': () => <HeptabaseAlternativePage />,
  '/standard-notes-alternative': () => <StandardNotesAlternativePage />,
  '/notesnook-alternative': () => <NotesnookAlternativePage />,
  '/day-one-alternative': () => <DayOneAlternativePage />,
  '/pricing': () => <PricingPage />,
  '/faq': () => <FaqPage />,
  '/changelog': () => <ChangelogPage />,
  '/roadmap': () => <RoadmapPage />,
  '/terms': () => <TermsPage />,
  '/privacy': () => <PrivacyPage />,
  '/refund': () => <RefundPage />,
  '/ios-beta': () => <IosBetaPage />,
  '/tablet': () => <TabletPage />,
  '/blog': () => <BlogIndexPage />,
  '/blog/how-to-keep-a-plain-text-daily-journal-that-outlives-any-app': () => (
    <JournalLongevityPostPage />
  ),
  '/blog/what-end-to-end-encrypted-notes-actually-means': () => <E2EEncryptionPostPage />,
  '/blog/local-first-vs-cloud-first-note-taking-apps': () => <LocalFirstOfflinePostPage />,
  '/blog/running-a-pkm-from-the-terminal': () => <TerminalPkmPostPage />,
  '/blog/migrating-from-evernote-notion-to-markdown': () => <MarkdownMigrationPostPage />,
  '/blog/best-end-to-end-encrypted-notes-apps': () => <BestE2EENotesPostPage />,
  '/blog/private-notion-alternatives-that-work-offline': () => (
    <PrivateNotionAlternativesPostPage />
  ),
  '/blog/most-private-journaling-apps': () => <PrivateJournalingAppsPostPage />,
  '/blog/best-journaling-apps': () => <BestJournalingAppsPostPage />,
  '/blog/open-source-note-taking-apps': () => <OpenSourceNoteAppsPostPage />,
  // Client-only app routes: no SEO value, but they must be prerendered as static
  // shells so direct loads (e.g. the desktop "Upgrade" deep link to /checkout#token,
  // the Google OAuth redirect to /auth/oauth/callback) resolve instead of 404ing.
  '/checkout': () => <CheckoutPage />,
  '/login': () => <LoginPage />,
  // Legacy /auth links redirect to /login on the client; shell keeps direct loads from 404ing.
  '/auth': () => <LoginPage />,
  '/auth/oauth/callback': () => <AuthCallbackPage />,
  '/account': accountShell,
  '/account/profile': accountShell,
  '/account/billing': accountShell,
  '/account/sync': accountShell,
  // Prerendered to dist/404.html; Vercel serves it as the not-found fallback (HTTP 404).
  '/404': () => <NotFound />
}

export function render(url: string): { html: string; helmet: HelmetServerState | null } {
  const helmetData = new HelmetData({})
  const Page = ROUTE_MAP[url]

  const html = renderToString(
    <HelmetProvider context={helmetData.context}>
      <StaticRouter location={url}>
        <AuthProvider>
          {/* Same reducedMotion mode as App: motion writes a component's initial style
              into the markup, so a different config here would render different HTML
              than the client hydrates with. */}
          <MotionConfig reducedMotion="user">
            <SiteShell>{Page ? <Page /> : null}</SiteShell>
          </MotionConfig>
        </AuthProvider>
      </StaticRouter>
    </HelmetProvider>
  )

  return { html, helmet: helmetData.context.helmet }
}

export const ROUTES = Object.keys(ROUTE_MAP)
