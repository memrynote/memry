import { calendarConnectionGuideRoutes } from '@/lib/calendar-connection-guide-routes'
import { canvasGuideRoutes } from '@/lib/canvas-guide-routes'
import { changeThemeAndColorModeGuideRoute } from '@/lib/change-theme-and-color-mode-guide-route'
import { cloudAiProviderGuideRoute } from '@/lib/cloud-ai-provider-guide-route'
import { customPromptGuideRoute } from '@/lib/custom-prompt-guide-route'
import { editSelectedTextWithAiRoute } from '@/lib/edit-selected-text-with-ai-route'
import { encryptionGuideRoute } from '@/lib/encryption-guide-route'
import { externalMcpGuideRoute } from '@/lib/external-mcp-guide-route'
import { linkNewDeviceGuideRoute } from '@/lib/link-new-device-guide-route'
import { inboxFilingGuideRoutes } from '@/lib/inbox-filing-guide-routes'
import { iphoneActionButtonGuideRoute } from '@/lib/iphone-action-button-guide-route'
import { journalGuideRoutes } from '@/lib/journal-guide-routes'
import { keyboardShortcutsGuideRoute } from '@/lib/keyboard-shortcuts-guide-route'
import { lazyPage, type PageComponent } from '@/lib/lazy-page'
import { voiceMemoGuideRoutes } from '@/lib/voice-memo-guide-routes'
import { lensDocumentGuideRoute } from '@/lib/lens-document-guide-route'
import { noteReminderGuideRoute } from '@/lib/note-reminder-guide-route'
import { noteFileGuideRoutes } from '@/lib/note-file-guide-routes'
import { recoverAccessGuideRoute } from '@/lib/recover-access-guide-route'
import { recoveryPhraseGuideRoute } from '@/lib/recovery-phrase-guide-route'
import { noteSyncGuideRoute } from '@/lib/note-sync-guide-route'
import { searchGuideRoutes } from '@/lib/search-guide-routes'
import { agentFeatureRoutes } from '@/lib/agent-feature-routes'
import { workspaceGuideRoutes } from '@/lib/workspace-guide-routes'
import { syncVaultGuideRoute } from '@/lib/sync-vault-guide-route'
import { vaultDownloadGuideRoute } from '@/lib/vault-download-guide-route'
import { Home } from '@/pages/Home'
// Prerender links boot styles before the browser positions deep links to guide sections.
import '@/v2/pages/guides/guide.css'

/**
 * The route table, and the reason it exists as data rather than as JSX inside App.
 *
 * Every page used to be a static import, so one entry chunk carried all 45 routes'
 * markup and copy — the competitor comparison data alone is ~100KB — and a phone
 * opening the homepage parsed and evaluated the lot before it could paint. Pages are
 * loaded on demand here instead.
 *
 * The catch is that the site is prerendered and then hydrated: if the route's module
 * has not arrived by the time hydration starts, React treats the boundary as suspended
 * and throws away the server HTML it was about to adopt — the prerendered page would
 * blank out and come back. `preloadRoute` is how main.tsx avoids that: it resolves the
 * current path's chunk first, and only then hydrates. So the table has to be
 * introspectable, which is why routes are values here and JSX in App.
 */
/** Home is the entry point for most visits and stays in the entry chunk. */
const HomePage = Object.assign(Home, { preload: () => Promise.resolve() }) as PageComponent

const AlternativePages = {
  obsidian: lazyPage(() => import('@/pages/AlternativePage'), 'ObsidianAlternativePage'),
  notion: lazyPage(() => import('@/pages/AlternativePage'), 'NotionAlternativePage'),
  noteplan: lazyPage(() => import('@/pages/AlternativePage'), 'NotePlanAlternativePage'),
  capacities: lazyPage(() => import('@/pages/AlternativePage'), 'CapacitiesAlternativePage'),
  evernote: lazyPage(() => import('@/pages/AlternativePage'), 'EvernoteAlternativePage'),
  logseq: lazyPage(() => import('@/pages/AlternativePage'), 'LogseqAlternativePage'),
  anytype: lazyPage(() => import('@/pages/AlternativePage'), 'AnytypeAlternativePage'),
  appleNotes: lazyPage(() => import('@/pages/AlternativePage'), 'AppleNotesAlternativePage'),
  bear: lazyPage(() => import('@/pages/AlternativePage'), 'BearAlternativePage'),
  roam: lazyPage(() => import('@/pages/AlternativePage'), 'RoamAlternativePage'),
  onenote: lazyPage(() => import('@/pages/AlternativePage'), 'OneNoteAlternativePage'),
  upnote: lazyPage(() => import('@/pages/AlternativePage'), 'UpNoteAlternativePage'),
  joplin: lazyPage(() => import('@/pages/AlternativePage'), 'JoplinAlternativePage'),
  googleKeep: lazyPage(() => import('@/pages/AlternativePage'), 'GoogleKeepAlternativePage'),
  tana: lazyPage(() => import('@/pages/AlternativePage'), 'TanaAlternativePage'),
  heptabase: lazyPage(() => import('@/pages/AlternativePage'), 'HeptabaseAlternativePage'),
  standardNotes: lazyPage(() => import('@/pages/AlternativePage'), 'StandardNotesAlternativePage'),
  notesnook: lazyPage(() => import('@/pages/AlternativePage'), 'NotesnookAlternativePage'),
  dayOne: lazyPage(() => import('@/pages/AlternativePage'), 'DayOneAlternativePage')
}

const BlogPages = {
  index: lazyPage(() => import('@/pages/BlogIndex'), 'BlogIndexPage'),
  journalLongevity: lazyPage(() => import('@/pages/BlogPost'), 'JournalLongevityPostPage'),
  e2eEncryption: lazyPage(() => import('@/pages/BlogPost'), 'E2EEncryptionPostPage'),
  localFirstOffline: lazyPage(() => import('@/pages/BlogPost'), 'LocalFirstOfflinePostPage'),
  terminalPkm: lazyPage(() => import('@/pages/BlogPost'), 'TerminalPkmPostPage'),
  markdownMigration: lazyPage(() => import('@/pages/BlogPost'), 'MarkdownMigrationPostPage'),
  bestE2EENotes: lazyPage(() => import('@/pages/BlogPost'), 'BestE2EENotesPostPage'),
  privateNotionAlternatives: lazyPage(
    () => import('@/pages/BlogPost'),
    'PrivateNotionAlternativesPostPage'
  ),
  privateJournalingApps: lazyPage(
    () => import('@/pages/BlogPost'),
    'PrivateJournalingAppsPostPage'
  ),
  bestJournalingApps: lazyPage(() => import('@/pages/BlogPost'), 'BestJournalingAppsPostPage'),
  openSourceNoteApps: lazyPage(() => import('@/pages/BlogPost'), 'OpenSourceNoteAppsPostPage')
}

/** Routes whose element is just a page component, in the order App renders them. */
export const PAGE_ROUTES: readonly { path: string; Component: PageComponent }[] = [
  { path: '/', Component: HomePage },
  { path: '/features', Component: lazyPage(() => import('@/pages/Features'), 'FeaturesPage') },
  {
    path: '/features/edit-notes-offline-and-sync-later',
    Component: lazyPage(
      () => import('@/pages/EditNotesOfflineAndSyncLater'),
      'EditNotesOfflineAndSyncLaterPage'
    )
  },
  ...searchGuideRoutes,
  {
    path: '/features/import-from-roam-research',
    Component: lazyPage(
      () => import('@/pages/ImportFromRoamResearch'),
      'ImportFromRoamResearchPage'
    )
  },
  {
    path: '/features/insert-blocks-with-slash-commands',
    Component: lazyPage(() => import('@/pages/SlashCommands'), 'SlashCommandsPage')
  },
  {
    path: '/features/format-text-with-markdown-shortcuts',
    Component: lazyPage(() => import('@/pages/MarkdownShortcuts'), 'MarkdownShortcutsPage')
  },
  {
    path: '/features/add-a-code-block',
    Component: lazyPage(() => import('@/pages/CodeBlock'), 'CodeBlockPage')
  },
  {
    path: '/features/build-a-diagram',
    Component: lazyPage(() => import('@/pages/BuildDiagram'), 'BuildDiagramPage')
  },
  {
    path: '/features/draw-on-a-whiteboard-inside-a-note',
    Component: lazyPage(() => import('@/pages/NoteWhiteboard'), 'NoteWhiteboardPage')
  },
  {
    path: '/features/embed-a-view-in-a-note',
    Component: lazyPage(() => import('@/pages/EmbedViewInNote'), 'EmbedViewInNotePage')
  },
  {
    path: '/features/chart-a-property-over-time',
    Component: lazyPage(
      () => import('@/pages/ChartAPropertyOverTime'),
      'ChartAPropertyOverTimePage'
    )
  },
  {
    path: '/features/import-from-bear',
    Component: lazyPage(() => import('@/pages/ImportFromBear'), 'ImportFromBearPage')
  },
  {
    path: '/features/turn-csv-rows-into-notes',
    Component: lazyPage(() => import('@/pages/TurnCsvRowsIntoNotes'), 'TurnCsvRowsIntoNotesPage')
  },
  {
    path: '/features/create-a-note',
    Component: lazyPage(() => import('@/pages/CreateNote'), 'CreateNotePage')
  },
  {
    path: '/features/import-from-notion',
    Component: lazyPage(() => import('@/pages/ImportFromNotion'), 'ImportFromNotionPage')
  },
  {
    path: '/features/create-a-note-template',
    Component: lazyPage(() => import('@/pages/CreateANoteTemplate'), 'CreateANoteTemplatePage')
  },
  {
    path: '/features/use-variables-in-templates',
    Component: lazyPage(
      () => import('@/pages/UseVariablesInTemplates'),
      'UseVariablesInTemplatesPage'
    )
  },
  {
    path: '/features/set-a-default-template-for-a-folder',
    Component: lazyPage(
      () => import('@/pages/SetADefaultTemplateForAFolder'),
      'SetADefaultTemplateForAFolderPage'
    )
  },
  {
    path: '/features/turn-an-existing-note-into-a-template',
    Component: lazyPage(
      () => import('@/pages/TurnAnExistingNoteIntoATemplate'),
      'TurnAnExistingNoteIntoATemplatePage'
    )
  },
  {
    path: '/features/create-and-edit-a-table',
    Component: lazyPage(() => import('@/pages/CreateAndEditTable'), 'CreateAndEditTablePage')
  },
  {
    path: '/features/highlight-important-text-with-callouts',
    Component: lazyPage(() => import('@/pages/Callouts'), 'CalloutsPage')
  },
  {
    path: '/features/create-a-toggle-list',
    Component: lazyPage(() => import('@/pages/CreateToggleList'), 'CreateToggleListPage')
  },
  {
    path: '/features/arrange-blocks-in-columns',
    Component: lazyPage(
      () => import('@/pages/ArrangeBlocksInColumns'),
      'ArrangeBlocksInColumnsPage'
    )
  },
  {
    path: '/features/write-equations-in-latex',
    Component: lazyPage(() => import('@/pages/WriteEquationsInLatex'), 'WriteEquationsInLatexPage')
  },
  {
    path: '/features/move-blocks-within-a-note',
    Component: lazyPage(() => import('@/pages/MoveBlocksWithinANote'), 'MoveBlocksWithinANotePage')
  },
  {
    path: '/features/check-spelling-and-manage-dictionary-entries',
    Component: lazyPage(
      () => import('@/pages/CheckSpellingAndManageDictionaryEntries'),
      'CheckSpellingAndManageDictionaryEntriesPage'
    )
  },
  {
    path: '/features/preview-a-web-link',
    Component: lazyPage(() => import('@/pages/PreviewWebLink'), 'PreviewWebLinkPage')
  },
  {
    path: '/features/add-comments-to-a-note',
    Component: lazyPage(() => import('@/pages/AddCommentsToNote'), 'AddCommentsToNotePage')
  },
  {
    path: '/features/import-from-apple-notes',
    Component: lazyPage(() => import('@/pages/ImportFromAppleNotes'), 'ImportFromAppleNotesPage')
  },
  {
    path: '/features/import-from-evernote',
    Component: lazyPage(() => import('@/pages/ImportFromEvernote'), 'ImportFromEvernotePage')
  },
  {
    path: '/features/attach-files-to-a-note',
    Component: lazyPage(() => import('@/pages/AttachFilesToNote'), 'AttachFilesToNotePage')
  },
  {
    path: '/features/read-a-pdf-inside-a-note',
    Component: lazyPage(() => import('@/pages/ReadPdfInsideNote'), 'ReadPdfInsideNotePage')
  },
  {
    path: '/features/add-and-play-audio-in-a-note',
    Component: lazyPage(
      () => import('@/pages/AddAndPlayAudioInANote'),
      'AddAndPlayAudioInANotePage'
    )
  },
  {
    path: '/features/add-a-cover-image',
    Component: lazyPage(() => import('@/pages/AddACoverImage'), 'AddACoverImagePage')
  },
  {
    path: '/features/use-a-custom-icon',
    Component: lazyPage(() => import('@/pages/UseACustomIcon'), 'UseACustomIconPage')
  },
  {
    path: '/features/find-text-in-the-current-note',
    Component: lazyPage(
      () => import('@/pages/FindTextInTheCurrentNote'),
      'FindTextInTheCurrentNotePage'
    )
  },
  {
    path: '/features/read-a-note-at-different-levels-of-detail',
    Component: lazyPage(
      () => import('@/pages/ReadANoteAtDifferentLevelsOfDetail'),
      'ReadANoteAtDifferentLevelsOfDetailPage'
    )
  },
  {
    path: '/features/view-a-note-as-a-mind-map',
    Component: lazyPage(() => import('@/pages/ViewANoteAsAMindMap'), 'ViewANoteAsAMindMapPage')
  },
  {
    path: '/features/reuse-a-live-block-with-a-portal',
    Component: lazyPage(
      () => import('@/pages/ReuseALiveBlockWithAPortal'),
      'ReuseALiveBlockWithAPortalPage'
    )
  },
  {
    path: '/features/lock-a-note-against-edits',
    Component: lazyPage(() => import('@/pages/LockANoteAgainstEdits'), 'LockANoteAgainstEditsPage')
  },
  ...noteFileGuideRoutes,
  {
    path: '/features/import-from-google-keep',
    Component: lazyPage(() => import('@/pages/ImportFromGoogleKeep'), 'ImportFromGoogleKeepPage')
  },
  {
    path: '/features/import-from-html',
    Component: lazyPage(() => import('@/pages/ImportFromHtml'), 'ImportFromHtmlPage')
  },
  {
    path: '/features/give-a-note-an-alias',
    Component: lazyPage(() => import('@/pages/GiveANoteAnAlias'), 'GiveANoteAnAliasPage')
  },
  {
    path: '/features/find-notes-that-link-to-this-note',
    Component: lazyPage(
      () => import('@/pages/FindNotesThatLinkToThisNote'),
      'FindNotesThatLinkToThisNotePage'
    )
  },
  {
    path: '/features/find-unlinked-mentions',
    Component: lazyPage(() => import('@/pages/FindUnlinkedMentions'), 'FindUnlinkedMentionsPage')
  },
  {
    path: '/features/explore-your-notes-in-graph-view',
    Component: lazyPage(
      () => import('@/pages/ExploreYourNotesInGraphView'),
      'ExploreYourNotesInGraphViewPage'
    )
  },
  {
    path: '/features/organize-notes-with-tags',
    Component: lazyPage(() => import('@/pages/OrganizeNotesWithTags'), 'OrganizeNotesWithTagsPage')
  },
  {
    path: '/features/add-properties-to-a-note',
    Component: lazyPage(() => import('@/pages/AddPropertiesToANote'), 'AddPropertiesToANotePage')
  },
  {
    path: '/features/create-a-folder-view',
    Component: lazyPage(() => import('@/pages/CreateFolderView'), 'CreateFolderViewPage')
  },
  {
    path: '/features/create-a-local-markdown-vault',
    Component: lazyPage(
      () => import('@/pages/CreateLocalMarkdownVault'),
      'CreateLocalMarkdownVaultPage'
    )
  },
  {
    path: '/features/import-from-markdown',
    Component: lazyPage(() => import('@/pages/ImportFromMarkdown'), 'ImportFromMarkdownPage')
  },
  {
    path: '/features/import-from-onenote',
    Component: lazyPage(() => import('@/pages/ImportFromOneNote'), 'ImportFromOneNotePage')
  },
  {
    path: '/features/open-an-existing-folder-as-a-vault',
    Component: lazyPage(
      () => import('@/pages/OpenAnExistingFolderAsAVault'),
      'OpenAnExistingFolderAsAVaultPage'
    )
  },
  ...workspaceGuideRoutes,
  keyboardShortcutsGuideRoute,
  changeThemeAndColorModeGuideRoute,
  {
    path: '/features/group-notes-by-property',
    Component: lazyPage(() => import('@/pages/GroupNotesByProperty'), 'GroupNotesByPropertyPage')
  },
  {
    path: '/features/filter-notes-and-save-a-view',
    Component: lazyPage(
      () => import('@/pages/FilterNotesAndSaveAView'),
      'FilterNotesAndSaveAViewPage'
    )
  },
  {
    path: '/features/browse-notes-in-a-gallery',
    Component: lazyPage(() => import('@/pages/BrowseNotesInAGallery'), 'BrowseNotesInAGalleryPage')
  },
  {
    path: '/features/visualize-a-folder-as-a-chart',
    Component: lazyPage(
      () => import('@/pages/VisualizeAFolderAsAChart'),
      'VisualizeAFolderAsAChartPage'
    )
  },
  {
    path: '/features/edit-multiple-notes-at-once',
    Component: lazyPage(
      () => import('@/pages/EditMultipleNotesAtOnce'),
      'EditMultipleNotesAtOncePage'
    )
  },
  {
    path: '/features/define-fields-for-a-tag',
    Component: lazyPage(() => import('@/pages/DefineFieldsForATag'), 'DefineFieldsForATagPage')
  },
  {
    path: '/features/suggest-tag-field-values-with-ai',
    Component: lazyPage(
      () => import('@/pages/SuggestTagFieldValuesWithAi'),
      'SuggestTagFieldValuesWithAiPage'
    )
  },
  customPromptGuideRoute,
  {
    path: '/features/find-and-repair-broken-links',
    Component: lazyPage(
      () => import('@/pages/FindAndRepairBrokenLinks'),
      'FindAndRepairBrokenLinksPage'
    )
  },
  {
    path: '/testimonials',
    Component: lazyPage(() => import('@/pages/Testimonials'), 'TestimonialsPage')
  },
  {
    path: '/features/import-from-noteplan',
    Component: lazyPage(() => import('@/pages/ImportFromNotePlan'), 'ImportFromNotePlanPage')
  },
  {
    path: '/features/notes',
    Component: lazyPage(() => import('@/pages/Notes'), 'NotesFeaturePage')
  },
  {
    path: '/features/inbox',
    Component: lazyPage(() => import('@/pages/Inbox'), 'InboxFeaturePage')
  },
  {
    path: '/features/archive-a-capture',
    Component: lazyPage(() => import('@/pages/ArchiveACapture'), 'ArchiveACapturePage')
  },
  {
    path: '/features/capture-an-idea-in-the-inbox',
    Component: lazyPage(() => import('@/pages/CaptureIdeaInInbox'), 'CaptureIdeaInInboxPage')
  },
  ...voiceMemoGuideRoutes,
  {
    path: '/features/clip-a-web-page-from-your-browser',
    Component: lazyPage(() => import('@/pages/ClipWebPage'), 'ClipWebPageGuide')
  },
  {
    path: '/features/save-a-social-post',
    Component: lazyPage(() => import('@/pages/SaveASocialPost'), 'SaveASocialPostPage')
  },
  {
    path: '/features/take-a-quick-note-over-another-app',
    Component: lazyPage(
      () => import('@/pages/TakeAQuickNoteOverAnotherApp'),
      'TakeAQuickNoteOverAnotherAppPage'
    )
  },
  {
    path: '/features/save-a-readable-copy-of-an-article',
    Component: lazyPage(
      () => import('@/pages/SaveAReadableCopyOfAnArticle'),
      'SaveAReadableCopyOfAnArticlePage'
    )
  },
  {
    path: '/features/sync-articles-from-readwise-reader',
    Component: lazyPage(
      () => import('@/pages/SyncArticlesFromReadwiseReader'),
      'SyncArticlesFromReadwiseReaderPage'
    )
  },
  ...inboxFilingGuideRoutes,
  {
    path: '/features/import-from-raindrop',
    Component: lazyPage(() => import('@/pages/ImportFromRaindrop'), 'ImportFromRaindropPage')
  },
  {
    path: '/features/filter-and-search-the-inbox',
    Component: lazyPage(
      () => import('@/pages/FilterAndSearchTheInbox'),
      'FilterAndSearchTheInboxPage'
    )
  },
  {
    path: '/features/snooze-a-capture',
    Component: lazyPage(() => import('@/pages/SnoozeACapture'), 'SnoozeACapturePage')
  },
  {
    path: '/features/schedule-an-inbox-review-reminder',
    Component: lazyPage(
      () => import('@/pages/ScheduleInboxReviewReminder'),
      'ScheduleInboxReviewReminderPage'
    )
  },
  {
    path: '/features/read-your-monthly-journal-heatmap',
    Component: lazyPage(
      () => import('@/pages/ReadYourMonthlyJournalHeatmap'),
      'ReadYourMonthlyJournalHeatmapPage'
    )
  },
  {
    path: '/features/journal',
    Component: lazyPage(() => import('@/pages/Journal'), 'JournalFeaturePage')
  },
  {
    path: '/features/choose-journal-templates-by-weekday',
    Component: lazyPage(
      () => import('@/pages/ChooseJournalTemplatesByWeekday'),
      'ChooseJournalTemplatesByWeekdayPage'
    )
  },
  {
    path: '/features/write-a-daily-journal-entry',
    Component: lazyPage(
      () => import('@/pages/WriteADailyJournalEntry'),
      'WriteADailyJournalEntryPage'
    )
  },
  {
    path: '/features/track-habits-with-journal-properties',
    Component: lazyPage(
      () => import('@/pages/TrackHabitsWithJournalProperties'),
      'TrackHabitsWithJournalPropertiesPage'
    )
  },
  {
    path: '/features/revisit-entries-from-previous-years',
    Component: lazyPage(
      () => import('@/pages/RevisitEntriesFromPreviousYears'),
      'RevisitEntriesFromPreviousYearsPage'
    )
  },
  ...journalGuideRoutes,
  {
    path: '/features/import-from-apple-journal',
    Component: lazyPage(
      () => import('@/pages/ImportFromAppleJournal'),
      'ImportFromAppleJournalPage'
    )
  },
  {
    path: '/features/tasks',
    Component: lazyPage(() => import('@/pages/Tasks'), 'TasksFeaturePage')
  },
  {
    path: '/features/create-a-task-with-quick-add',
    Component: lazyPage(
      () => import('@/pages/CreateTaskWithQuickAdd'),
      'CreateTaskWithQuickAddPage'
    )
  },
  {
    path: '/features/switch-between-list-and-kanban-views',
    Component: lazyPage(
      () => import('@/pages/SwitchBetweenListAndKanbanViews'),
      'SwitchBetweenListAndKanbanViewsPage'
    )
  },
  {
    path: '/features/review-changes-to-a-task',
    Component: lazyPage(() => import('@/pages/ReviewChangesToATask'), 'ReviewChangesToATaskPage')
  },
  noteReminderGuideRoute,
  noteSyncGuideRoute,
  cloudAiProviderGuideRoute,
  lensDocumentGuideRoute,
  {
    path: '/features/set-a-start-date-for-a-task',
    Component: lazyPage(() => import('@/pages/SetAStartDateForATask'), 'SetAStartDateForATaskPage')
  },
  {
    path: '/features/set-task-dates-with-natural-language',
    Component: lazyPage(
      () => import('@/pages/SetTaskDatesWithNaturalLanguage'),
      'SetTaskDatesWithNaturalLanguagePage'
    )
  },
  ...canvasGuideRoutes,
  {
    path: '/features/link-a-task-to-a-canvas',
    Component: lazyPage(() => import('@/pages/LinkATaskToACanvas'), 'LinkATaskToACanvasPage')
  },
  {
    path: '/features/link-a-task-to-a-note',
    Component: lazyPage(() => import('@/pages/LinkTaskToNote'), 'LinkTaskToNotePage')
  },
  {
    path: '/features/create-a-task-inside-a-note',
    Component: lazyPage(
      () => import('@/pages/CreateATaskInsideANote'),
      'CreateATaskInsideANotePage'
    )
  },
  {
    path: '/features/break-a-task-into-subtasks',
    Component: lazyPage(
      () => import('@/pages/BreakATaskIntoSubtasks'),
      'BreakATaskIntoSubtasksPage'
    )
  },
  {
    path: '/features/build-and-save-a-task-filter',
    Component: lazyPage(
      () => import('@/pages/BuildAndSaveATaskFilter'),
      'BuildAndSaveATaskFilterPage'
    )
  },
  {
    path: '/features/choose-a-default-project',
    Component: lazyPage(() => import('@/pages/ChooseADefaultProject'), 'ChooseADefaultProjectPage')
  },
  {
    path: '/features/group-and-sort-tasks',
    Component: lazyPage(() => import('@/pages/GroupAndSortTasks'), 'GroupAndSortTasksPage')
  },
  {
    path: '/features/set-up-a-recurring-task',
    Component: lazyPage(() => import('@/pages/SetUpARecurringTask'), 'SetUpARecurringTaskPage')
  },
  {
    path: '/features/update-multiple-tasks-at-once',
    Component: lazyPage(
      () => import('@/pages/UpdateMultipleTasksAtOnce'),
      'UpdateMultipleTasksAtOncePage'
    )
  },
  {
    path: '/features/customize-project-statuses',
    Component: lazyPage(
      () => import('@/pages/CustomizeProjectStatuses'),
      'CustomizeProjectStatusesPage'
    )
  },
  {
    path: '/features/review-a-project-in-the-project-hub',
    Component: lazyPage(
      () => import('@/pages/ReviewAProjectInTheProjectHub'),
      'ReviewAProjectInTheProjectHubPage'
    )
  },
  {
    path: '/features/calendar',
    Component: lazyPage(() => import('@/pages/Calendar'), 'CalendarFeaturePage')
  },
  ...calendarConnectionGuideRoutes,
  syncVaultGuideRoute,
  linkNewDeviceGuideRoute,
  iphoneActionButtonGuideRoute,
  {
    path: '/features/plan-your-day-in-the-day-panel',
    Component: lazyPage(
      () => import('@/pages/PlanYourDayInTheDayPanel'),
      'PlanYourDayInTheDayPanelPage'
    )
  },
  {
    path: '/features/switch-calendar-views',
    Component: lazyPage(() => import('@/pages/SwitchCalendarViews'), 'SwitchCalendarViewsPage')
  },
  {
    path: '/features/create-a-calendar-event',
    Component: lazyPage(() => import('@/pages/CreateACalendarEvent'), 'CreateACalendarEventPage')
  },
  {
    path: '/features/reschedule-a-calendar-event',
    Component: lazyPage(
      () => import('@/pages/RescheduleACalendarEvent'),
      'RescheduleACalendarEventPage'
    )
  },
  {
    path: '/features/schedule-a-task-on-the-calendar',
    Component: lazyPage(
      () => import('@/pages/ScheduleATaskOnTheCalendar'),
      'ScheduleATaskOnTheCalendarPage'
    )
  },
  {
    path: '/features/show-dated-notes-on-the-calendar',
    Component: lazyPage(
      () => import('@/pages/ShowDatedNotesOnTheCalendar'),
      'ShowDatedNotesOnTheCalendarPage'
    )
  },
  {
    path: '/features/create-a-project',
    Component: lazyPage(() => import('@/pages/CreateAProject'), 'CreateAProjectPage')
  },
  ...agentFeatureRoutes,
  externalMcpGuideRoute,
  editSelectedTextWithAiRoute,
  {
    path: '/features/web-clipper',
    Component: lazyPage(() => import('@/pages/WebClipper'), 'WebClipperFeaturePage')
  },
  { path: '/download', Component: lazyPage(() => import('@/pages/Download'), 'DownloadPage') },
  {
    path: '/download/thanks',
    Component: lazyPage(() => import('@/pages/DownloadStarted'), 'DownloadStartedPage')
  },
  { path: '/cli', Component: lazyPage(() => import('@/pages/Cli'), 'CliPage') },
  { path: '/use-cases', Component: lazyPage(() => import('@/pages/UseCases'), 'UseCasesPage') },
  { path: '/about', Component: lazyPage(() => import('@/pages/About'), 'AboutPage') },
  encryptionGuideRoute,
  recoveryPhraseGuideRoute,
  recoverAccessGuideRoute,
  { path: '/security', Component: lazyPage(() => import('@/pages/Security'), 'SecurityPage') },
  {
    path: '/encrypted-notes-app',
    Component: lazyPage(() => import('@/pages/EncryptedNotesApp'), 'EncryptedNotesAppPage')
  },
  { path: '/compare', Component: lazyPage(() => import('@/pages/ComparePage'), 'ComparePage') },
  { path: '/obsidian-alternative', Component: AlternativePages.obsidian },
  { path: '/notion-alternative', Component: AlternativePages.notion },
  { path: '/noteplan-alternative', Component: AlternativePages.noteplan },
  { path: '/capacities-alternative', Component: AlternativePages.capacities },
  { path: '/evernote-alternative', Component: AlternativePages.evernote },
  { path: '/logseq-alternative', Component: AlternativePages.logseq },
  { path: '/anytype-alternative', Component: AlternativePages.anytype },
  { path: '/apple-notes-alternative', Component: AlternativePages.appleNotes },
  { path: '/bear-alternative', Component: AlternativePages.bear },
  { path: '/roam-research-alternative', Component: AlternativePages.roam },
  { path: '/onenote-alternative', Component: AlternativePages.onenote },
  { path: '/upnote-alternative', Component: AlternativePages.upnote },
  { path: '/joplin-alternative', Component: AlternativePages.joplin },
  { path: '/google-keep-alternative', Component: AlternativePages.googleKeep },
  { path: '/tana-alternative', Component: AlternativePages.tana },
  { path: '/heptabase-alternative', Component: AlternativePages.heptabase },
  { path: '/standard-notes-alternative', Component: AlternativePages.standardNotes },
  { path: '/notesnook-alternative', Component: AlternativePages.notesnook },
  { path: '/day-one-alternative', Component: AlternativePages.dayOne },
  { path: '/pricing', Component: lazyPage(() => import('@/pages/Pricing'), 'PricingPage') },
  { path: '/faq', Component: lazyPage(() => import('@/pages/Faq'), 'FaqPage') },
  { path: '/checkout', Component: lazyPage(() => import('@/pages/Checkout'), 'CheckoutPage') },
  { path: '/changelog', Component: lazyPage(() => import('@/pages/Changelog'), 'ChangelogPage') },
  { path: '/roadmap', Component: lazyPage(() => import('@/pages/Roadmap'), 'RoadmapPage') },
  { path: '/terms', Component: lazyPage(() => import('@/pages/Terms'), 'TermsPage') },
  vaultDownloadGuideRoute,
  { path: '/privacy', Component: lazyPage(() => import('@/pages/Privacy'), 'PrivacyPage') },
  { path: '/refund', Component: lazyPage(() => import('@/pages/Refund'), 'RefundPage') },
  {
    path: '/features/add-a-widget-on-iphone-or-ipad',
    Component: lazyPage(() => import('@/pages/AddAWidget'), 'AddAWidgetPage')
  },
  { path: '/ios-beta', Component: lazyPage(() => import('@/pages/IosBeta'), 'IosBetaPage') },
  { path: '/tablet', Component: lazyPage(() => import('@/pages/Tablet'), 'TabletPage') },
  {
    path: '/features/capture-editable-text-with-lens',
    Component: lazyPage(
      () => import('@/pages/CaptureEditableTextWithLens'),
      'CaptureEditableTextWithLensPage'
    )
  },
  { path: '/blog', Component: BlogPages.index },
  {
    path: '/blog/how-to-keep-a-plain-text-daily-journal-that-outlives-any-app',
    Component: BlogPages.journalLongevity
  },
  {
    path: '/blog/what-end-to-end-encrypted-notes-actually-means',
    Component: BlogPages.e2eEncryption
  },
  {
    path: '/blog/local-first-vs-cloud-first-note-taking-apps',
    Component: BlogPages.localFirstOffline
  },
  {
    path: '/blog/running-a-pkm-from-the-terminal',
    Component: BlogPages.terminalPkm
  },
  {
    path: '/blog/migrating-from-evernote-notion-to-markdown',
    Component: BlogPages.markdownMigration
  },
  {
    path: '/blog/best-end-to-end-encrypted-notes-apps',
    Component: BlogPages.bestE2EENotes
  },
  {
    path: '/blog/private-notion-alternatives-that-work-offline',
    Component: BlogPages.privateNotionAlternatives
  },
  {
    path: '/blog/most-private-journaling-apps',
    Component: BlogPages.privateJournalingApps
  },
  {
    path: '/blog/best-journaling-apps',
    Component: BlogPages.bestJournalingApps
  },
  {
    path: '/blog/open-source-note-taking-apps',
    Component: BlogPages.openSourceNoteApps
  },
  { path: '/login', Component: lazyPage(() => import('@/pages/Login'), 'LoginPage') },
  {
    path: '/auth/oauth/callback',
    Component: lazyPage(() => import('@/pages/AuthCallback'), 'AuthCallbackPage')
  }
]

export const NotFoundPage = lazyPage(() => import('@/pages/NotFound'), 'NotFound')

/** The /account subtree renders nothing until RequireAuth has a session, so it can
 *  suspend during hydration without anything visible changing. */
export const AccountLayoutPage = lazyPage(
  () => import('@/components/account/AccountLayout'),
  'AccountLayout'
)
export const ProfileSectionPage = lazyPage(
  () => import('@/pages/account/ProfileSection'),
  'ProfileSection'
)
export const BillingSectionPage = lazyPage(
  () => import('@/pages/account/BillingSection'),
  'BillingSection'
)
export const SyncSectionPage = lazyPage(() => import('@/pages/account/SyncSection'), 'SyncSection')

/**
 * Resolve the chunk the current URL will render, so hydration can wait for it.
 * Unknown paths fall through to NotFound, which is what the router will pick too.
 */
export function preloadRoute(pathname: string): Promise<unknown> {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const match = PAGE_ROUTES.find((route) => route.path === normalized)
  if (match) return match.Component.preload()
  if (normalized === '/account' || normalized.startsWith('/account/')) {
    return AccountLayoutPage.preload()
  }
  // /alternatives, /auth and /download/desktop are redirects; they render no page of their own.
  if (
    normalized === '/alternatives' ||
    normalized === '/auth' ||
    normalized === '/download/desktop'
  ) {
    return Promise.resolve()
  }
  return NotFoundPage.preload()
}
