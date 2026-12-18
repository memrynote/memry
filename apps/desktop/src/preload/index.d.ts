import type { ElectronAPI } from '@electron-toolkit/preload'
import type { DownloadNoteFilesResult } from '@memry/contracts/ipc-attachments'
import type { InitOAuthResult, RetryOAuthResult } from '@memry/contracts/ipc-auth'
import type { GeneratedRpcApi } from '@memry/rpc'
import type * as InboxRpc from '@memry/rpc/inbox'
import type * as NotesRpc from '@memry/rpc/notes'
import type * as TasksRpc from '@memry/rpc/tasks'
import type {
  AppNavigationCommandEvent,
  AppMenuCommandEvent,
  StartCheckoutInput
} from '@memry/contracts/ipc-channels'
import type { AgentMcpStatus } from '@memry/contracts/agent-mcp-channels'
import type { HomePageCoverSource, HomePageSetCoverResult } from '@memry/contracts/home-page-api'
import type { HomePageCoverSync } from '@memry/contracts/sync-payloads'
import type { CoverFraming } from '@memry/shared/cover-image'
import type {
  ImpactQuery,
  ImpactResult,
  TagSchemaCommand,
  TagSchemaCommandResult,
  TagSchemaSnapshot,
  TagsProgressEvent
} from '@memry/contracts/tag-schema-api'
import type {
  FieldFillStatus,
  FillFieldsInput,
  FillFieldsResult
} from '@memry/contracts/tag-fill-api'
import type {
  GraphLayout,
  SaveGraphLayoutRequest,
  GraphViewsSettings,
  GraphViewsSettingsPatch
} from '@memry/contracts/graph-api'
import type { SidebarSortMode, SidebarSortSurface } from '@memry/contracts/sidebar-sort'
import type { TaskFilterGroup } from '@memry/contracts/saved-filters-api'
import type {
  AgentEvent,
  AgentBackendId,
  AgentBackendModelList,
  AgentBackendModelListRequest,
  AgentLocalModelList,
  AgentLocalProviderProbeResult,
  AgentLocalProviderSettings,
  AgentLocalProviderSettingsUpdate,
  AgentPreferences,
  AgentPreferencesUpdate,
  AgentToolGrants,
  AlwaysAllowScope,
  ApproveToolRequest,
  BackendStatusesResponse,
  PreviewDiffRequest,
  PreviewDiffResponse,
  SendTurnRequest,
  SendTurnResponse,
  Conversation,
  Message
} from '@memry/contracts/ipc-agent'
import type { AppUpdateState } from '@memry/contracts/ipc-updater'
import type { GlobalCaptureResult, StickyShortcutResult } from '@memry/contracts/settings-schemas'
import type {
  AppleNotesFoldersInput,
  AppleNotesFoldersResult,
  AppleNotesCheckUnlockInput,
  AppleNotesCheckUnlockResult,
  ImportStartInput,
  ImportStartResponse,
  ImportCancelInput,
  ImportPickFilesInput,
  ImportPickFilesResult,
  ImportProgressEvent,
  ImportPreviewInput,
  ImportPreviewResponse,
  ImporterMeta,
  OneNoteAuthStatusResult,
  OneNoteNotebooksResult,
  ReadwiseConnectInput,
  ReadwiseBookCommandInput,
  ReadwiseDeletedBook,
  ReadwiseRestoreBookInput,
  ReadwiseSetOptionsInput,
  ReadwiseTakeOverInput,
  ReadwiseStatusResult
} from '@memry/contracts/import-channels'
import type { Locale, LocaleApi } from '@memry/contracts/locale-api'
import type { OnboardingAgentStatus, OnboardingSources } from '@memry/contracts/onboarding-api'
import type {
  SyncStatusChangedEvent,
  ItemSyncedEvent,
  LinkingRequestEvent,
  LinkingApprovedEvent,
  LinkingFinalizedEvent,
  UploadProgressEvent,
  AttachmentMaterializedEvent,
  AttachmentUploadFailedEvent,
  DownloadProgressEvent,
  InitialSyncProgressEvent,
  QueueClearedEvent,
  SessionExpiredEvent,
  OtpDetectedEvent,
  OAuthCallbackEvent,
  OAuthErrorEvent,
  ClockSkewWarningEvent,
  DeviceRevokedEvent,
  SecurityWarningEvent,
  CertificatePinFailedEvent,
  VaultRecoveryNeededEvent
} from '../shared/contracts/ipc-sync'
import type {
  CrdtHealth,
  CrdtOpenDocResult,
  CrdtSyncStep1Result,
  CrdtDocWaitEvent,
  CrdtWriteBackFailedEvent
} from '@memry/contracts/ipc-crdt'
import type {
  RepairDeviceKeysResult,
  ResolveVaultBindingResult,
  SyncControlSurface,
  SyncErrorCategory,
  TriggerSyncResult,
  VaultBindingChoice,
  VaultBindingState,
  LargeNotesResult,
  NoteSyncState,
  UnsentNotesResult
} from '@memry/contracts/ipc-sync-ops'
import type {
  FolderViewClientAPI as ContractFolderViewClientAPI,
  ConfigUpdatedEvent as FolderViewConfigUpdatedEvent
} from '@memry/contracts/folder-view-api'
import type { ResolvedRelationRef } from '@memry/contracts/properties-api'
import type { GetLinkedHereResponse, SearchObjectsResponse } from '@memry/contracts/tag-objects-api'
import type { GetPropertyRowsOutput, SameDayEntry } from '@memry/contracts/journal-api'
import type {
  CustomIcon,
  CustomIconAddInput,
  CustomIconAddFromUrlInput,
  CustomIconRenameInput
} from '@memry/contracts/custom-icons-api'
import type {
  VaultLockExternalEditRestoredEvent,
  VaultLockSetInput,
  VaultLockState
} from '@memry/contracts/vault-locks-api'
import type {
  StickyDraft,
  StickyOpenTargetInput,
  StickySaveDraftInput,
  StickySendInput,
  StickySendResult,
  StickyUndoResult,
  StickyWindowSession
} from '@memry/contracts/sticky-api'
import type { FoldAgentStatus, FoldLastRun, FoldLayers } from '@memry/contracts/note-fold'
import type { OcrLanguagesSetInput, OcrLanguagesState } from '@memry/contracts/ocr-languages-api'
import type { SyncedSettings } from '../shared/contracts/settings-sync'
import type {
  NoteFileType,
  SearchResponse,
  QuickSearchResponse,
  SearchStats,
  SearchReason,
  IndexRebuildProgress
} from '@memry/contracts/search-api'
import type { RecentlyOpenedItem, RecordRecentlyOpenedInput } from '@memry/contracts/recents-api'
import type {
  PortalGetUsageInput,
  PortalGetUsageResult,
  PortalSearchInput,
  PortalSearchResult,
  PortalStampAnchorInput,
  PortalStampAnchorResult,
  PortalUsageChangedEvent
} from '@memry/contracts/portals-api'
import type {
  ListVaultActivityInput,
  ListVaultActivityResult,
  VaultActivityRetentionDays
} from '@memry/contracts/vault-activity-api'

// Vault types (mirrored from contracts for preload compatibility)
export interface VaultInfo {
  path: string
  name: string
  noteCount: number
  taskCount: number
  lastOpened: string
  isDefault: boolean
  vaultUuid?: string
  isMissing?: boolean
  accentColor?: string
  icon?: string
}

export type NoteFrontmatter = NotesRpc.Note['frontmatter']
export type Note = NotesRpc.Note

export type PropertyType =
  | 'text'
  | 'number'
  | 'checkbox'
  | 'date'
  | 'select'
  | 'multiselect'
  | 'status'
  | 'url'
  | 'rating'
  | 'relation'

export interface PropertyValue {
  name: string
  value: unknown
  type: PropertyType
}

export type PropertyDefinition = NotesRpc.PropertyDefinition
export type CreatePropertyDefinitionInput = NotesRpc.CreatePropertyDefinitionInput
export type UpdatePropertyDefinitionInput = NotesRpc.UpdatePropertyDefinitionInput

export interface SetPropertiesResponse {
  success: boolean
  error?: string
  /** On success: the record as stored. */
  properties?: Record<string, unknown>
  /** On success: the names the set deleted because the call left them out. */
  removed?: string[]
}

export type CreatePropertyDefinitionResponse = NotesRpc.CreatePropertyDefinitionResponse

export type AttachmentResult = NotesRpc.AttachmentResult
export type AttachmentInfo = NotesRpc.AttachmentInfo
export type DeleteAttachmentResponse = NotesRpc.DeleteAttachmentResponse

// Template types (Phase 15)
export type TemplatePropertyType =
  | 'text'
  | 'number'
  | 'checkbox'
  | 'date'
  | 'select'
  | 'multiselect'
  | 'url'
  | 'rating'
  | 'project'

export interface TemplateProperty {
  name: string
  type: TemplatePropertyType
  value: unknown
  options?: string[]
}

export interface Template {
  id: string
  name: string
  description?: string
  icon?: string | null
  isBuiltIn: boolean
  tags: string[]
  properties: TemplateProperty[]
  content: string
  createdAt: string
  modifiedAt: string
}

export interface TemplateListItem {
  id: string
  name: string
  description?: string
  icon?: string | null
  isBuiltIn: boolean
}

export interface TemplateCreateInput {
  name: string
  description?: string
  icon?: string | null
  tags?: string[]
  properties?: TemplateProperty[]
  content?: string
}

export interface TemplateUpdateInput {
  id: string
  name?: string
  description?: string
  icon?: string | null
  tags?: string[]
  properties?: TemplateProperty[]
  content?: string
}

export interface TemplateCreateResponse {
  success: boolean
  template: Template | null
  error?: string
  errorCode?: 'template-name-taken'
}

export interface TemplateListResponse {
  templates: TemplateListItem[]
}

export type FolderConfig = NotesRpc.FolderConfig
export type FolderInfo = NotesRpc.FolderInfo

export type ExportNoteInput = NotesRpc.ExportNoteInput
export type ExportNoteResponse = NotesRpc.ExportNoteResponse

export type SnapshotReason = NotesRpc.SnapshotListItem['reason']
export type SnapshotListItem = NotesRpc.SnapshotListItem
export type SnapshotDetail = NotesRpc.SnapshotDetail
export type RestoreVersionResponse = NotesRpc.RestoreVersionResponse

export interface TemplateCreatedEvent {
  template: Template
}

export interface TemplateUpdatedEvent {
  id: string
  template: Template
}

export interface TemplateDeletedEvent {
  id: string
}

export type NoteListItem = NotesRpc.NoteListItem
export type FileMetadata = NotesRpc.FileMetadata
export type WikiLinkResolution = NotesRpc.WikiLinkResolution
export type WikiLinkPreview = NotesRpc.WikiLinkPreview
export type NoteCreateInput = NotesRpc.NoteCreateInput
export type NoteUpdateInput = NotesRpc.NoteUpdateInput
export type NoteListOptions = NotesRpc.NoteListOptions
export type NoteCreateResponse = NotesRpc.NoteCreateResponse
export type NoteUpdateResponse = NotesRpc.NoteUpdateResponse
export type NoteListResponse = NotesRpc.NoteListResponse
export type NoteLink = NotesRpc.NoteLink
export type BacklinkContext = NotesRpc.BacklinkContext
export type Backlink = NotesRpc.Backlink
export type NoteLinksResponse = NotesRpc.NoteLinksResponse
export type NoteCreatedEvent = NotesRpc.NoteCreatedEvent
export type NoteUpdatedEvent = NotesRpc.NoteUpdatedEvent
export type NoteDeletedEvent = NotesRpc.NoteDeletedEvent
export type NoteRenamedEvent = NotesRpc.NoteRenamedEvent
export type NoteMovedEvent = NotesRpc.NoteMovedEvent
export type NoteExternalChangeEvent = NotesRpc.NoteExternalChangeEvent
export type FolderConfigUpdatedEvent = NotesRpc.FolderConfigUpdatedEvent

export interface IndexRecoveredEvent {
  /** Mirrors main's `IndexHealth`. 'missing' is the ordinary first-open case. */
  reason: 'corrupt' | 'missing' | 'healthy' | 'migration_failed' | 'fts_corrupt'
  filesIndexed: number
  duration: number
}

export type RepeatConfig = TasksRpc.RepeatConfig

export type Task = TasksRpc.Task
export type TaskListItem = TasksRpc.TaskListItem
export type Project = TasksRpc.Project
export type ProjectWithStats = TasksRpc.ProjectWithStats
export type ProjectWithStatuses = TasksRpc.ProjectWithStatuses
export type Status = TasksRpc.Status
export type TaskCreateInput = TasksRpc.TaskCreateInput
export type TaskUpdateInput = TasksRpc.TaskUpdateInput
export type TaskListOptions = TasksRpc.TaskListOptions
export type TaskCreateResponse = TasksRpc.TaskCreateResponse
export type TaskListResponse = TasksRpc.TaskListResponse
export type ProjectCreateInput = TasksRpc.ProjectCreateInput
export type ProjectUpdateInput = TasksRpc.ProjectUpdateInput
export type ProjectListResponse = TasksRpc.ProjectListResponse
export type StatusCreateInput = TasksRpc.StatusCreateInput
export type TaskStats = TasksRpc.TaskStats
export type TaskMoveInput = TasksRpc.TaskMoveInput
export type TaskCreatedEvent = TasksRpc.TaskCreatedEvent
export type TaskUpdatedEvent = TasksRpc.TaskUpdatedEvent
export type TaskDeletedEvent = TasksRpc.TaskDeletedEvent
export type TaskCompletedEvent = TasksRpc.TaskCompletedEvent
export type TaskMovedEvent = TasksRpc.TaskMovedEvent
export type ProjectCreatedEvent = TasksRpc.ProjectCreatedEvent
export type ProjectUpdatedEvent = TasksRpc.ProjectUpdatedEvent
export type ProjectDeletedEvent = TasksRpc.ProjectDeletedEvent

// Saved Filter types
export interface DueDateFilter {
  type:
    | 'any'
    | 'none'
    | 'overdue'
    | 'today'
    | 'tomorrow'
    | 'this-week'
    | 'next-week'
    | 'this-month'
    | 'custom'
  customStart?: string | null
  customEnd?: string | null
}

export interface TaskFiltersConfig {
  search: string
  projectIds: string[]
  priorities: Array<'urgent' | 'high' | 'medium' | 'low' | 'none'>
  tags: string[]
  dueDate: DueDateFilter
  statusIds: string[]
  completion: 'active' | 'completed' | 'all' | 'archived'
  repeatType: 'all' | 'repeating' | 'one-time'
  hasTime: 'all' | 'with-time' | 'without-time'
  /** Folders (subfolders included) whose notes' tasks match; absent on older rows. */
  folderPaths?: string[]
  /** Notes whose tasks match; absent on older rows. */
  noteIds?: string[]
}

export interface TaskSortConfig {
  field:
    | 'dueDate'
    | 'priority'
    | 'status'
    | 'createdAt'
    | 'title'
    | 'project'
    | 'completedAt'
    | 'folder'
    | 'note'
  direction: 'asc' | 'desc'
}

export interface SavedFilterConfig {
  filters: TaskFiltersConfig
  sort?: TaskSortConfig
  starred?: boolean
}

export interface SavedFilter {
  id: string
  name: string
  config: SavedFilterConfig
  /** Advanced rules beside `config`; null when the filter has none. */
  expression: TaskFilterGroup | null
  position: number
  createdAt: string
}

export interface SavedFilterCreateInput {
  name: string
  config: SavedFilterConfig
  expression?: TaskFilterGroup | null
}

export interface SavedFilterUpdateInput {
  id: string
  name?: string
  /** Merged key by key into the stored config. */
  config?: SavedFilterConfig
  starred?: boolean
  expression?: TaskFilterGroup | null
  position?: number
}

export interface SavedFilterListResponse {
  savedFilters: SavedFilter[]
}

export interface SavedFilterCreateResponse {
  success: boolean
  savedFilter: SavedFilter | null
  error?: string
}

export interface SavedFilterUpdatedEvent {
  id: string
  savedFilter: SavedFilter
}

export interface SavedFilterCreatedEvent {
  savedFilter: SavedFilter
}

export interface SavedFilterDeletedEvent {
  id: string
}

// Journal types (mirrored from contracts for preload compatibility)
export type ActivityLevel = 0 | 1 | 2 | 3 | 4

export interface JournalEntry {
  id: string
  date: string
  content: string
  wordCount: number
  characterCount: number
  tags: string[]
  aliases?: string[]
  properties?: Record<string, unknown>
  createdAt: string
  modifiedAt: string
}

export interface HeatmapEntry {
  date: string
  characterCount: number
  level: ActivityLevel
}

export interface MonthEntryPreview {
  date: string
  preview: string
  wordCount: number
  characterCount: number
  activityLevel: ActivityLevel
  tags: string[]
}

export type { SameDayEntry }

export interface MonthStats {
  year: number
  month: number
  entryCount: number
  totalWordCount: number
  totalCharacterCount: number
  averageLevel: number
}

export interface DayTask {
  id: string
  title: string
  completed: boolean
  priority?: 'low' | 'medium' | 'high' | 'urgent'
  isOverdue?: boolean
}

export interface ScheduleEvent {
  id: string
  time: string
  title: string
  type: 'meeting' | 'focus' | 'event'
  attendeeCount?: number
}

export interface DayContext {
  date: string
  tasks: DayTask[]
  events: ScheduleEvent[]
  overdueCount: number
}

export interface JournalStreak {
  currentStreak: number
  longestStreak: number
  lastEntryDate: string | null
}

export interface JournalTagCount {
  tag: string
  count: number
}

export interface JournalEntryCreatedEvent {
  date: string
  entry: JournalEntry
}

export interface JournalEntryUpdatedEvent {
  date: string
  entry: JournalEntry
}

export interface JournalEntryDeletedEvent {
  date: string
}

export interface JournalExternalChangeEvent {
  date: string
  type: 'modified' | 'deleted'
}

export interface VaultStatus {
  isOpen: boolean
  path: string | null
  isIndexing: boolean
  indexProgress: number
  /** Files already visited by the in-flight background index build. Absent outside a build. */
  indexBuilt?: number
  /** Total files the in-flight background index build will visit. Absent outside a build. */
  indexTotal?: number
  error: string | null
}

export interface VaultConfig {
  excludePatterns: string[]
  defaultNoteFolder: string
  journalFolder: string
  journalDateFormat: string
  attachmentsFolder: string
  journalShowInSidebar?: boolean
}

export interface SelectVaultResponse {
  success: boolean
  vault: VaultInfo | null
  error?: string
  errorCode?: 'already-exists' | 'invalid-name'
}

export interface SandboxInfo {
  path: string
  exists: boolean
}

export interface GetVaultsResponse {
  vaults: VaultInfo[]
  currentVault: string | null
  sandbox: SandboxInfo
}

export interface AccountVaultInfo {
  vaultUuid: string
  name: string | null
  itemCount: number
  createdAt: number | null
  localPath: string | null
  suggestedPath: string
}

// Vault client API interface
export interface VaultClientAPI {
  select(path?: string): Promise<SelectVaultResponse>
  create(parentPath: string, name: string): Promise<SelectVaultResponse>
  getDefaultParent(): Promise<string>
  getAll(): Promise<GetVaultsResponse>
  getStatus(): Promise<VaultStatus>
  /** The vault this window was created for, read synchronously. Null when it opened on the picker. */
  getStartupPath(): string | null
  getConfig(): Promise<VaultConfig>
  updateConfig(config: Partial<VaultConfig>): Promise<VaultConfig>
  close(): Promise<void>
  switch(vaultPath: string): Promise<SelectVaultResponse>
  remove(vaultPath: string): Promise<void>
  reindex(): Promise<void>
  reveal(): Promise<void>
  listAccount(): Promise<AccountVaultInfo[]>
  downloadRemote(vaultUuid: string, parentPath?: string): Promise<SelectVaultResponse>
  deleteFromAccount(vaultUuid: string): Promise<void>
  resolveEmbeds(input: { refs: string[]; notePath?: string }): Promise<Record<string, string>>
  setIcon(path: string, icon: string | null): Promise<void>
  prepareSandbox(reset?: boolean): Promise<{ path: string }>
}

// Notes client API interface
export type NotesClientAPI = NotesRpc.NotesClientAPI

// Unified Properties API (works with notes and journal entries)
export interface PropertiesClientAPI {
  /**
   * Get properties for any entity (note or journal entry) by ID.
   */
  get(entityId: string): Promise<PropertyValue[]>
  /**
   * Set properties for any entity (note or journal entry) by ID.
   */
  set(entityId: string, properties: Record<string, unknown>): Promise<SetPropertiesResponse>
  merge(entityId: string, values: Record<string, unknown>): Promise<SetPropertiesResponse>
  /**
   * Rename a property for a specific entity (note-only scope).
   * Does not propagate to other entities - only affects this entity's frontmatter.
   */
  rename(
    entityId: string,
    oldName: string,
    newName: string
  ): Promise<{ success: true } | { success: false; error: string }>
  /**
   * Resolve relation property URIs (memry://<kind>/<id>) to display data.
   * Preserves the input array's order and length; never throws.
   */
  resolveRefs(uris: string[]): Promise<ResolvedRelationRef[]>
}

// Tasks client API interface
export type TasksClientAPI = TasksRpc.TasksClientAPI

// Saved Filters client API interface
export interface SavedFiltersClientAPI {
  list(): Promise<SavedFilterListResponse>
  create(input: SavedFilterCreateInput): Promise<SavedFilterCreateResponse>
  update(input: SavedFilterUpdateInput): Promise<SavedFilterCreateResponse>
  delete(id: string): Promise<{ success: boolean; error?: string }>
  reorder(ids: string[], positions: number[]): Promise<{ success: boolean; error?: string }>
}

// Templates client API interface
export interface TemplatesClientAPI {
  list(): Promise<TemplateListResponse>
  get(id: string): Promise<Template | null>
  create(input: TemplateCreateInput): Promise<TemplateCreateResponse>
  update(input: TemplateUpdateInput): Promise<TemplateCreateResponse>
  delete(id: string): Promise<{ success: boolean; error?: string }>
  duplicate(id: string, newName: string): Promise<TemplateCreateResponse>
}

// Journal client API interface
export interface JournalClientAPI {
  // Entry CRUD
  getEntry(date: string): Promise<JournalEntry | null>
  createEntry(input: {
    date: string
    content?: string
    tags?: string[]
    properties?: Record<string, unknown>
  }): Promise<JournalEntry>
  updateEntry(input: {
    date: string
    content?: string
    tags?: string[]
    inlineTags?: { add?: string[]; remove?: string[] }
    properties?: Record<string, unknown>
  }): Promise<JournalEntry>
  deleteEntry(date: string): Promise<{ success: boolean }>

  // Calendar & Views
  getHeatmap(year: number): Promise<HeatmapEntry[]>
  getMonthEntries(year: number, month: number): Promise<MonthEntryPreview[]>
  getYearStats(year: number): Promise<MonthStats[]>
  getSameDayEntries(date: string): Promise<SameDayEntry[]>

  // Context
  getDayContext(date: string): Promise<DayContext>

  // Tags
  getAllTags(): Promise<JournalTagCount[]>

  // Streak
  getStreak(): Promise<JournalStreak>

  // Charts
  getPropertyRows(from: string, to: string): Promise<GetPropertyRowsOutput>
}

// Home Page types
export interface WidgetInstance {
  id: string
  type: string
  x: number
  y: number
  w: number
  h: number
  config: Record<string, unknown>
}

export interface HomePage {
  id: string
  name: string
  icon?: string
  position: number
  widgets: WidgetInstance[]
  cover?: HomePageCoverSync
}

export interface VaultLocksClientAPI {
  list(): Promise<VaultLockState>
  set(input: VaultLockSetInput): Promise<VaultLockState>
}

export interface StickyClientAPI {
  listDrafts(): Promise<StickyDraft[]>
  saveDraft(input: StickySaveDraftInput): Promise<StickyDraft>
  deleteDraft(id: string): Promise<{ success: boolean }>
  send(input: StickySendInput): Promise<StickySendResult>
  undoSend(undoToken: string): Promise<StickyUndoResult>
  openTarget(input: StickyOpenTargetInput): Promise<void>
  getSession(): Promise<StickyWindowSession>
  tuck(): Promise<void>
  unfold(draftId: string | null): Promise<void>
  peek(open: boolean): Promise<void>
  resize(height: number): Promise<void>
  onDraftsChanged(callback: () => void): () => void
  onOpenTargetRequested(callback: (target: StickyOpenTargetInput) => void): () => void
}

export interface OnboardingClientAPI {
  detectAgents: () => Promise<OnboardingAgentStatus[]>
  detectSources: () => Promise<OnboardingSources>
  isMemryVault: (path: string) => Promise<boolean>
}

export interface NoteFoldClientAPI {
  get(noteId: string): Promise<FoldLayers>
  /** No noteId retries the last failed note; null when there is nothing to retry. */
  retry(noteId?: string): Promise<FoldLayers | null>
  getLastRun(): Promise<FoldLastRun>
  getAgentStatus(): Promise<FoldAgentStatus>
  onUpdated(callback: (event: { noteId: string }) => void): () => void
}

export interface OcrLanguagesClientAPI {
  get(): Promise<OcrLanguagesState>
  set(input: OcrLanguagesSetInput): Promise<OcrLanguagesState>
  retry(): Promise<OcrLanguagesState>
}

export interface CustomIconsClientAPI {
  list(): Promise<CustomIcon[]>
  add(input: CustomIconAddInput): Promise<CustomIcon>
  addFromUrl(input: CustomIconAddFromUrlInput): Promise<CustomIcon>
  rename(input: CustomIconRenameInput): Promise<CustomIcon>
  delete(id: string): Promise<{ success: boolean }>
}

export interface HomePagesClientAPI {
  list(): Promise<HomePage[]>
  get(id: string): Promise<HomePage | null>
  create(input: {
    name: string
    icon?: string
    position?: number
    widgets?: WidgetInstance[]
  }): Promise<HomePage>
  update(input: {
    id: string
    name?: string
    icon?: string
    position?: number
    widgets?: WidgetInstance[]
  }): Promise<HomePage>
  delete(id: string): Promise<{ success: boolean }>
  reorder(ids: string[]): Promise<{ success: boolean }>
  setCover(id: string, source: HomePageCoverSource): Promise<HomePageSetCoverResult>
  setCoverFraming(id: string, changes: Partial<CoverFraming>): Promise<HomePage>
  removeCover(id: string): Promise<HomePage>
  materializeCover(id: string): Promise<{ success: boolean }>
}

// Bookmark types
export interface Bookmark {
  id: string
  itemType: string
  itemId: string
  position: number
  createdAt: string
}

export interface BookmarkItemMeta {
  path?: string
  emoji?: string
  iconColor?: string
  tags?: string[]
}

export interface BookmarkWithItem extends Bookmark {
  itemTitle: string | null
  itemExists: boolean
  itemMeta?: BookmarkItemMeta
}

export interface BookmarkListOptions {
  itemType?: string
  sortBy?: 'position' | 'createdAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
}

export interface BookmarkCreateResponse {
  success: boolean
  bookmark: Bookmark | null
  error?: string
}

export interface BookmarkToggleResponse {
  success: boolean
  isBookmarked: boolean
  bookmark: Bookmark | null
  error?: string
}

export interface BookmarkListResponse {
  bookmarks: BookmarkWithItem[]
  total: number
  hasMore: boolean
}

export interface BookmarkDeleteResponse {
  success: boolean
  error?: string
}

/**
 * Bookmark events have two producers with different payload shapes:
 * the local IPC handlers (main/ipc/bookmarks-handlers.ts) send the resolved
 * row, while the sync handler (main/sync/item-handlers/bookmark-handler.ts)
 * has no resolved row for an inbound change and sends only `{ id }`.
 * Consumers must tolerate both.
 */
export interface BookmarkCreatedEvent {
  bookmark?: Bookmark
  id?: string
}

export interface BookmarkUpdatedEvent {
  id: string
}

export interface BookmarkDeletedEvent {
  id: string
  itemType?: string
  itemId?: string
}

export interface BookmarksReorderedEvent {
  bookmarkIds: string[]
}

// Bookmarks client API interface
export interface BookmarksClientAPI {
  create(input: { itemType: string; itemId: string }): Promise<BookmarkCreateResponse>
  delete(id: string): Promise<BookmarkDeleteResponse>
  get(id: string): Promise<Bookmark | null>
  list(options?: BookmarkListOptions): Promise<BookmarkListResponse>
  isBookmarked(input: { itemType: string; itemId: string }): Promise<boolean>
  toggle(input: { itemType: string; itemId: string }): Promise<BookmarkToggleResponse>
  reorder(bookmarkIds: string[]): Promise<{ success: boolean; error?: string }>
  listByType(itemType: string): Promise<BookmarkListResponse>
  getByItem(input: { itemType: string; itemId: string }): Promise<Bookmark | null>
  bulkDelete(
    bookmarkIds: string[]
  ): Promise<{ success: boolean; deletedCount: number; error?: string }>
  bulkCreate(
    items: Array<{ itemType: string; itemId: string }>
  ): Promise<{ success: boolean; createdCount: number; error?: string }>
}

// Tags types (for sidebar drill-down)
export interface TagNoteItem {
  id: string
  path: string
  title: string
  created: string
  modified: string
  tags: string[]
  wordCount: number
  isPinned: boolean
  pinnedAt: string | null
  emoji?: string | null
  iconColor?: string | null
}

export interface GetNotesByTagResponse {
  tag: string
  color: string
  count: number
  pinnedNotes: TagNoteItem[]
  unpinnedNotes: TagNoteItem[]
}

export interface TagOperationResponse {
  success: boolean
  error?: string
}

export interface RenameTagResponse extends TagOperationResponse {
  affectedNotes?: number
}

export interface DeleteTagResponse extends TagOperationResponse {
  affectedNotes?: number
}

export interface MergeTagResponse extends TagOperationResponse {
  affectedItems?: number
}

export interface TagWithCount {
  name: string
  count: number
  color?: string
  icon?: string | null
  categoryId?: string | null
  sortOrder?: number
}

export interface GetAllWithCountsResponse {
  tags: TagWithCount[]
}

export interface TagRenamedEvent {
  oldName: string
  newName: string
  affectedNotes: number
}

export interface TagColorUpdatedEvent {
  tag: string
  color: string
}

export interface TagDeletedEvent {
  tag: string
  affectedNotes: number
}

export interface TagNotesChangedEvent {
  tag: string
  noteId: string
  action: 'pinned' | 'unpinned' | 'removed' | 'added'
}

// Tag category types
export interface TagCategoryRow {
  id: string
  name: string
  sortOrder: number
  tagCount: number
}

export interface TagAssignment {
  tag: string
  categoryId: string | null
  sortOrder: number
}

export interface CategoryOperationResponse {
  success: boolean
  error?: string
}

export interface ListCategoriesResponse extends CategoryOperationResponse {
  categories?: TagCategoryRow[]
}

export interface CreateCategoryResponse extends CategoryOperationResponse {
  category?: TagCategoryRow
}

// Tags client API interface
export interface TagsClientAPI {
  getNotesByTag(input: {
    tag: string
    sortBy?: 'modified' | 'created' | 'title'
    sortOrder?: 'asc' | 'desc'
    includeDescendants?: boolean
  }): Promise<GetNotesByTagResponse>
  pinNoteToTag(input: { noteId: string; tag: string }): Promise<TagOperationResponse>
  unpinNoteFromTag(input: { noteId: string; tag: string }): Promise<TagOperationResponse>
  renameTag(input: { oldName: string; newName: string; runId?: string }): Promise<RenameTagResponse>
  updateTagColor(input: { tag: string; color: string }): Promise<TagOperationResponse>
  updateTagIcon(input: { tag: string; icon: string | null }): Promise<TagOperationResponse>
  deleteTag(tag: string): Promise<DeleteTagResponse>
  removeTagFromNote(input: { noteId: string; tag: string }): Promise<TagOperationResponse>
  getAllWithCounts(): Promise<GetAllWithCountsResponse>
  mergeTag(input: { source: string; target: string }): Promise<MergeTagResponse>
  listCategories(): Promise<ListCategoriesResponse>
  createCategory(input: { name: string }): Promise<CreateCategoryResponse>
  renameCategory(input: { id: string; name: string }): Promise<CategoryOperationResponse>
  deleteCategory(input: { id: string }): Promise<CategoryOperationResponse>
  reorder(input: {
    tags?: TagAssignment[]
    categories?: { id: string; sortOrder: number }[]
  }): Promise<CategoryOperationResponse>
  getSchemaSnapshot(): Promise<TagSchemaSnapshot>
  editSchema(command: TagSchemaCommand): Promise<TagSchemaCommandResult>
  previewImpact(query: ImpactQuery): Promise<ImpactResult>
  getFillStatus(): Promise<FieldFillStatus>
  fillFields(input: FillFieldsInput): Promise<FillFieldsResult>
  searchObjects(input: {
    query: string
    tag?: string
    limit?: number
  }): Promise<SearchObjectsResponse>
  getLinkedHere(input: { noteId: string; limitPerGroup?: number }): Promise<GetLinkedHereResponse>
}

export type InboxItemType = InboxRpc.InboxItemType
export type InboxProcessingStatus = InboxRpc.InboxProcessingStatus
export type InboxFilingAction = InboxRpc.InboxFilingAction
export type InboxJobType = InboxRpc.InboxJobType
export type InboxJobStatus = InboxRpc.InboxJobStatus
export type InboxItem = InboxRpc.InboxItem
export type InboxItemListItem = InboxRpc.InboxItemListItem
export type InboxListResponse = InboxRpc.InboxListResponse
export type InboxDuplicateMatch = InboxRpc.InboxDuplicateMatch
export type InboxCaptureResponse = InboxRpc.InboxCaptureResponse
export type InboxFileResponse = InboxRpc.InboxFileResponse
export type InboxBulkResponse = InboxRpc.InboxBulkResponse
export type InboxFilingHistoryEntry = InboxRpc.InboxFilingHistoryEntry
export type InboxFilingHistoryResponse = InboxRpc.InboxFilingHistoryResponse
export type InboxFilingSuggestion = InboxRpc.InboxFilingSuggestion
export type InboxSuggestionsResponse = InboxRpc.InboxSuggestionsResponse
export type InboxAgeDistribution = InboxRpc.InboxAgeDistribution
export type InboxStats = InboxRpc.InboxStats
export type InboxCapturePattern = InboxRpc.InboxCapturePattern
export type InboxJob = InboxRpc.InboxJob
export type InboxJobsResponse = InboxRpc.InboxJobsResponse
export type InboxCapturedEvent = InboxRpc.InboxCapturedEvent
export type InboxUpdatedEvent = InboxRpc.InboxUpdatedEvent
export type InboxArchivedEvent = InboxRpc.InboxArchivedEvent
export type InboxFiledEvent = InboxRpc.InboxFiledEvent
export type InboxSnoozedEvent = InboxRpc.InboxSnoozedEvent
export type InboxSnoozeDueEvent = InboxRpc.InboxSnoozeDueEvent
export type InboxTranscriptionCompleteEvent = InboxRpc.InboxTranscriptionCompleteEvent
export type InboxMetadataCompleteEvent = InboxRpc.InboxMetadataCompleteEvent
export type InboxProcessingErrorEvent = InboxRpc.InboxProcessingErrorEvent
export type LinkPreviewData = InboxRpc.LinkPreviewData

export type InboxClientAPI = InboxRpc.InboxClientAPI

export interface SearchClientAPI {
  query(params: {
    text: string
    types?: Array<'note' | 'journal' | 'task' | 'inbox'>
    tags?: string[]
    dateRange?: { from: string; to: string } | null
    projectId?: string | null
    folderPath?: string | null
    limit?: number
    offset?: number
    noteFileTypes?: NoteFileType[]
  }): Promise<SearchResponse>
  quick(text: string, noteFileTypes?: NoteFileType[]): Promise<QuickSearchResponse>
  getStats(): Promise<SearchStats>
  rebuildIndex(): Promise<{ started: true }>
  getReasons(): Promise<SearchReason[]>
  addReason(params: {
    itemId: string
    itemType: 'note' | 'journal' | 'task' | 'inbox'
    itemTitle: string
    searchQuery: string
  }): Promise<SearchReason>
  clearReasons(): Promise<{ cleared: true }>
  getAllTags(): Promise<string[]>
}

// Recents API (device-local "recently opened" trail)
export interface RecentsClientAPI {
  record(input: RecordRecentlyOpenedInput): Promise<{ recorded: boolean }>
  list(limit?: number): Promise<RecentlyOpenedItem[]>
}

// Portals API (live windows onto another note or block)
export interface PortalsClientAPI {
  getUsage(input: PortalGetUsageInput): Promise<PortalGetUsageResult>
  stampAnchor(input: PortalStampAnchorInput): Promise<PortalStampAnchorResult>
  search(input: PortalSearchInput): Promise<PortalSearchResult>
  onUsageChanged(callback: (event: PortalUsageChangedEvent) => void): () => void
}

// Vault activity API (device-local log of files added, removed, skipped, failed)
export interface VaultActivityClientAPI {
  list(input?: ListVaultActivityInput): Promise<ListVaultActivityResult>
  clear(): Promise<{ cleared: true }>
  setRetention(
    days: VaultActivityRetentionDays
  ): Promise<{ retentionDays: VaultActivityRetentionDays }>
  reveal(): Promise<{ revealed: boolean }>
}

// Graph API
export interface GraphClientAPI {
  getData(): Promise<{
    nodes: Array<{
      id: string
      type: 'note' | 'task' | 'journal' | 'project'
      label: string
      tags: string[]
      wordCount: number
      connectionCount: number
      emoji: string | null
      iconColor?: string | null
      color: string
      isOrphan: boolean
      isUnresolved: boolean
    }>
    edges: Array<{
      id: string
      source: string
      target: string
      type: 'wikilink' | 'task-note' | 'project-task' | 'tag-cooccurrence' | 'relation'
      weight: number
    }>
  }>
  getLocal(params: { noteId: string; depth?: number }): Promise<{
    nodes: Array<{
      id: string
      type: 'note' | 'task' | 'journal' | 'project'
      label: string
      tags: string[]
      wordCount: number
      connectionCount: number
      emoji: string | null
      iconColor?: string | null
      color: string
      isOrphan: boolean
      isUnresolved: boolean
    }>
    edges: Array<{
      id: string
      source: string
      target: string
      type: 'wikilink' | 'task-note' | 'project-task' | 'tag-cooccurrence' | 'relation'
      weight: number
    }>
  }>
  getLayout(viewKey: string): Promise<GraphLayout | null>
  saveLayout(params: SaveGraphLayoutRequest): Promise<void>
  clearLayout(viewKey: string): Promise<void>
}

// Quick Capture types
export interface QuickCaptureClientAPI {
  /** Close the quick capture window */
  close(): void
  /** Get current clipboard text content */
  getClipboard(): Promise<string>
  /** Resize the quick capture window height */
  resize(height: number): void
  /** Open the main settings modal to a section */
  openSettings(section?: string): void
}

// Native context menu types
export interface ContextMenuItem {
  id: string
  label: string
  accelerator?: string
  disabled?: boolean
  type?: 'normal' | 'separator'
}

// Settings types
export interface JournalSettings {
  defaultTemplate: string | null
  /**
   * Per-weekday template overrides keyed by JS `getDay()` ("0" = Sunday).
   * A day with no entry — or a `null` entry — falls back to `defaultTemplate`.
   */
  weekdayTemplates: Record<string, string | null>
  /** Whether to show the Schedule section in the journal sidebar */
  showSchedule: boolean
  /** Whether to show the Tasks section in the journal sidebar */
  showTasks: boolean
  /** Whether to show the AI Connections panel in the journal sidebar */
  showAIConnections: boolean
  /** Whether to show the stats footer at the bottom of journal entries */
  showStatsFooter: boolean
  /** Show the same day from past years under a journal entry */
  showOnThisDay: boolean
  /** Show every year of the day in full under the entry (the Forever Journal) */
  allYearsView: boolean
}

export interface AISettings {
  enabled: boolean
}

export interface AIModelStatus {
  name: string
  dimension: number
  loaded: boolean
  loading: boolean
  error: string | null
  embeddingCount?: number
}

export interface VoiceTranscriptionSettings {
  provider: 'local' | 'openai'
  memoNameMode: 'transcript' | 'timestamp' | 'none'
}

export interface VoiceModelStatus {
  name: string
  downloaded: boolean
  loaded: boolean
  loading: boolean
  error: string | null
}

export interface VoiceRecordingReadiness {
  ready: boolean
  provider: 'local' | 'openai'
  reason?: 'missing-model' | 'missing-api-key'
  message?: string
}

export interface VoiceTranscriptionOpenAIKeyStatus {
  hasApiKey: boolean
}

export interface SettingsChangedEvent {
  key: string
  value: unknown
}

export interface EmbeddingProgressEvent {
  current: number
  total: number
  phase: 'downloading' | 'loading' | 'ready' | 'error' | 'scanning' | 'embedding' | 'complete'
  status?: string
  progress?: number
}

export interface VoiceModelProgressEvent {
  current?: number
  total?: number
  progress?: number
  phase: 'downloading' | 'loading' | 'ready' | 'error'
  status?: string
}

// Reminder types
export type ReminderTargetType = 'note' | 'journal' | 'highlight' | 'task' | 'note_date'
export type ReminderStatus = 'pending' | 'triggered' | 'dismissed' | 'snoozed'

export interface Reminder {
  id: string
  targetType: ReminderTargetType
  targetId: string
  remindAt: string
  anchorId: string | null
  highlightText: string | null
  highlightStart: number | null
  highlightEnd: number | null
  title: string | null
  note: string | null
  status: ReminderStatus
  triggeredAt: string | null
  dismissedAt: string | null
  snoozedUntil: string | null
  createdAt: string
  modifiedAt: string
}

export interface ReminderWithTarget extends Reminder {
  targetTitle: string | null
  targetExists: boolean
  highlightExists?: boolean
  projectId?: string | null
  targetDueDate?: string | null
  targetDueTime?: string | null
  projectName?: string | null
}

export interface CreateReminderInput {
  targetType: ReminderTargetType
  targetId: string
  remindAt: string
  title?: string
  note?: string
  highlightText?: string
  highlightStart?: number
  highlightEnd?: number
}

export interface UpdateReminderInput {
  id: string
  remindAt?: string
  title?: string | null
  note?: string | null
}

export interface SnoozeReminderInput {
  id: string
  snoozeUntil: string
}

export interface ListRemindersInput {
  targetType?: ReminderTargetType
  targetId?: string
  status?: ReminderStatus | ReminderStatus[]
  fromDate?: string
  toDate?: string
  limit?: number
  offset?: number
}

export interface ReminderListResponse {
  reminders: ReminderWithTarget[]
  total: number
  hasMore: boolean
}

export interface ReminderCreateResponse {
  success: boolean
  reminder: Reminder | null
  error?: string
}

export interface ReminderUpdateResponse {
  success: boolean
  reminder: Reminder | null
  error?: string
}

export interface ReminderDeleteResponse {
  success: boolean
  error?: string
}

export interface ReminderDismissResponse {
  success: boolean
  reminder: Reminder | null
  error?: string
}

export interface ReminderSnoozeResponse {
  success: boolean
  reminder: Reminder | null
  error?: string
}

export interface BulkDismissResponse {
  success: boolean
  dismissedCount: number
  error?: string
}

// Reminder event types
//
// Two producers, two payload shapes: the local IPC path (main/lib/reminders.ts)
// sends the resolved row, while the sync handler
// (main/sync/item-handlers/reminder-handler.ts) has no resolved row for an
// inbound change and sends only `{ id }`. Consumers must tolerate both.
export interface ReminderCreatedEvent {
  reminder?: Reminder
  id?: string
}

export interface ReminderUpdatedEvent {
  reminder?: Reminder
  id?: string
}

export interface ReminderDeletedEvent {
  id: string
  targetType?: string
  targetId?: string
}

export interface ReminderDueEvent {
  reminders: ReminderWithTarget[]
  count: number
}

export interface ReminderDismissedEvent {
  reminder: Reminder
}

export interface ReminderSnoozedEvent {
  reminder: Reminder
}

export interface ReminderClickedEvent {
  reminder: ReminderWithTarget
}

// Reminders client API interface
export interface RemindersClientAPI {
  create(input: CreateReminderInput): Promise<ReminderCreateResponse>
  update(input: UpdateReminderInput): Promise<ReminderUpdateResponse>
  delete(id: string): Promise<ReminderDeleteResponse>
  get(id: string): Promise<ReminderWithTarget | null>
  list(options?: ListRemindersInput): Promise<ReminderListResponse>
  getUpcoming(days?: number): Promise<ReminderListResponse>
  getDue(): Promise<ReminderWithTarget[]>
  getForTarget(input: { targetType: ReminderTargetType; targetId: string }): Promise<Reminder[]>
  countPending(): Promise<number>
  dismiss(id: string): Promise<ReminderDismissResponse>
  snooze(input: SnoozeReminderInput): Promise<ReminderSnoozeResponse>
  bulkDismiss(input: { reminderIds: string[] }): Promise<BulkDismissResponse>
}

// Folder View client API interface — re-exported from
// @memry/contracts/folder-view-api so this declaration cannot drift from the
// real contract. `folderExists` is a preload-only existence check (T115) not
// modeled in the contract type itself.
export type FolderViewClientAPI = ContractFolderViewClientAPI & {
  /** Check if a folder exists (T115) */
  folderExists(folderPath: string): Promise<boolean>
}

// Tab Settings types
export interface TabSettings {
  /** Restore tabs from last session on app start */
  restoreSessionOnStart: boolean
  /** When to show close button: always, on hover, or only on active tab */
  tabCloseButton: 'always' | 'hover' | 'active'
}

// Note Editor Settings types
export interface NoteEditorSettings {
  /** Toolbar display mode: floating (on selection) or sticky (always visible) */
  toolbarMode: 'floating' | 'sticky'
}

// New settings group types (from @memry/contracts/settings-schemas)
export interface GeneralSettingsDTO {
  theme: 'light' | 'dark' | 'white' | 'system'
  fontSize: 'small' | 'medium' | 'large'
  fontSizePx: number
  fontFamily: 'system' | 'serif' | 'sans-serif' | 'monospace' | 'gelasio' | 'geist' | 'inter'
  customFontFamily: string
  accentColor: string
  /** Color theme id from `@memry/contracts/color-themes`, or 'memrynote'. */
  colorTheme: string
  useThemeAccent: boolean
  /** '' = the theme's own color; `Light` covers the warm and white modes. */
  backgroundLight: string
  foregroundLight: string
  backgroundDark: string
  foregroundDark: string
  /** Per-install; never synced. */
  reduceMotion: 'system' | 'on'
  pointerCursors: boolean
  fontSmoothing: boolean
  startOnBoot: boolean
  language: Locale
  onboardingCompleted: boolean
  createInSelectedFolder: boolean
  openPagesInNewTab: boolean
  minimizeToTray: boolean
  clockFormat: '12h' | '24h'
  dateFormat: 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'DD.MM.YYYY'
  /** Per-install interface zoom; never synced, never carried between machines. */
  zoomFactor: number
}

export interface EditorSettingsDTO {
  width: 'normal' | 'full'
  toolbarMode: 'floating' | 'sticky'
  spellCheck: boolean
  pdfAdaptToTheme: boolean
  pdfDisplayMode: 'embed' | 'link'
  convertChecklistsToTasks: boolean
  convertAgentChecklistsToTasks: boolean
}

export interface TaskSettingsDTO {
  defaultProjectId: string | null
  defaultSortOrder: 'manual' | 'dueDate' | 'priority' | 'createdAt'
  defaultView: 'today' | 'tomorrow' | 'next7' | 'all'
  staleInboxDays: number
  nestedSubtasks: boolean
}

export interface ShortcutBindingDTO {
  key: string
  modifiers: {
    meta?: boolean
    ctrl?: boolean
    shift?: boolean
    alt?: boolean
  }
}

export interface KeyboardShortcutsDTO {
  overrides: Record<string, ShortcutBindingDTO>
  globalCapture: ShortcutBindingDTO | null
  folderNoteShortcuts: Array<{ folder: string; binding: ShortcutBindingDTO }>
  stickyShortcut: ShortcutBindingDTO | null
}

export interface SyncSettingsDTO {
  enabled: boolean
  autoSync: boolean
  attachmentAutoDownload: boolean
}

export interface BackupSettingsDTO {
  autoBackup: boolean
  frequencyHours: number
  maxBackups: number
  lastBackupAt: string | null
}

/** A named multi-tag (AND) search; `tags[0]` is the primary tag. */
export interface TagSearchDTO {
  id: string
  name: string
  tags: string[]
  createdAt: string
}

export interface GraphSettingsDTO {
  layout: 'forceatlas2' | 'circular' | 'random'
  nodeSizing: 'uniform' | 'by-connections' | 'by-word-count'
  showLabels: boolean
  linkDistance: number
  repulsionStrength: number
  showEdgeLabels: boolean
  animateLayout: boolean
  showTagEdges: boolean
}

// Settings client API interface
export interface SettingsClientAPI {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<{ success: boolean; error?: string }>
  getJournalSettings(): Promise<JournalSettings>
  setJournalSettings(
    settings: Partial<JournalSettings>
  ): Promise<{ success: boolean; error?: string }>
  /** Every sidebar section's effective sort mode, defaults filled in. */
  getSidebarSortModes(): Promise<Record<SidebarSortSurface, SidebarSortMode>>
  setSidebarSortMode(
    surface: SidebarSortSurface,
    mode: SidebarSortMode
  ): Promise<{ success: boolean; error?: string }>
  /** Section ids in the order the user dragged them; empty means the default. */
  getSidebarSectionOrder(): Promise<string[]>
  setSidebarSectionOrder(order: string[]): Promise<{ success: boolean; error?: string }>
  /** Rail page ids in the order the user dragged them; empty means the default. */
  getSidebarRailOrder(): Promise<string[]>
  setSidebarRailOrder(order: string[]): Promise<{ success: boolean; error?: string }>
  /** Whether the sidebar's top nav block is collapsed; false means expanded. */
  getSidebarNavCollapsed(): Promise<boolean>
  setSidebarNavCollapsed(collapsed: boolean): Promise<{ success: boolean; error?: string }>
  /** Whether the Collections tree lists a folder's notes before its subfolders; false by default. */
  getSidebarNotesFirst(): Promise<boolean>
  setSidebarNotesFirst(notesFirst: boolean): Promise<{ success: boolean; error?: string }>
  /** Whether the Collections tree shows non-markdown vault files; true by default. */
  getSidebarShowFiles(): Promise<boolean>
  setSidebarShowFiles(showFiles: boolean): Promise<{ success: boolean; error?: string }>
  // AI Settings (local model - no API key needed)
  getAISettings(): Promise<AISettings>
  setAISettings(settings: Partial<AISettings>): Promise<{ success: boolean; error?: string }>
  getVoiceTranscriptionSettings(): Promise<VoiceTranscriptionSettings>
  setVoiceTranscriptionSettings(
    settings: Partial<VoiceTranscriptionSettings>
  ): Promise<{ success: boolean; error?: string }>
  getVoiceModelStatus(): Promise<VoiceModelStatus>
  downloadVoiceModel(): Promise<{ success: boolean; error?: string; message?: string }>
  getVoiceRecordingReadiness(): Promise<VoiceRecordingReadiness>
  getVoiceTranscriptionOpenAIKeyStatus(): Promise<VoiceTranscriptionOpenAIKeyStatus>
  setVoiceTranscriptionOpenAIKey(apiKey: string): Promise<{ success: boolean; error?: string }>
  getAIModelStatus(): Promise<AIModelStatus>
  loadAIModel(): Promise<{ success: boolean; error?: string; message?: string }>
  reindexEmbeddings(): Promise<{
    success: boolean
    computed?: number
    skipped?: number
    error?: string
  }>
  // Tab Settings
  getTabSettings(): Promise<TabSettings>
  setTabSettings(settings: Partial<TabSettings>): Promise<{ success: boolean; error?: string }>
  // Note Editor Settings
  getNoteEditorSettings(): Promise<NoteEditorSettings>
  setNoteEditorSettings(
    settings: Partial<NoteEditorSettings>
  ): Promise<{ success: boolean; error?: string }>
  // General Settings
  getStartupThemeSync(): 'light' | 'dark' | 'white' | 'system'
  getGeneralSettings(): Promise<GeneralSettingsDTO>
  setGeneralSettings(
    settings: Partial<GeneralSettingsDTO>
  ): Promise<{ success: boolean; error?: string }>
  // Editor Settings
  getEditorSettings(): Promise<EditorSettingsDTO>
  setEditorSettings(
    settings: Partial<EditorSettingsDTO>
  ): Promise<{ success: boolean; error?: string }>
  // Task Settings
  getTaskSettings(): Promise<TaskSettingsDTO>
  setTaskSettings(settings: Partial<TaskSettingsDTO>): Promise<{ success: boolean; error?: string }>
  // Keyboard Settings
  getKeyboardSettings(): Promise<KeyboardShortcutsDTO>
  setKeyboardSettings(
    settings: Partial<KeyboardShortcutsDTO>
  ): Promise<{ success: boolean; error?: string }>
  resetKeyboardSettings(): Promise<{ success: boolean; error?: string }>
  // Sync Settings
  getSyncSettings(): Promise<SyncSettingsDTO>
  setSyncSettings(settings: Partial<SyncSettingsDTO>): Promise<{ success: boolean; error?: string }>
  // Backup Settings
  getBackupSettings(): Promise<BackupSettingsDTO>
  setBackupSettings(
    settings: Partial<BackupSettingsDTO>
  ): Promise<{ success: boolean; error?: string }>
  getTagSearches(): Promise<TagSearchDTO[]>
  setTagSearches(searches: TagSearchDTO[]): Promise<TagSearchDTO[]>
  getGraphSettings(): Promise<GraphSettingsDTO>
  setGraphSettings(
    settings: Partial<GraphSettingsDTO>
  ): Promise<{ success: boolean; error?: string }>
  getGraphViews(): Promise<GraphViewsSettings>
  setGraphViews(patch: GraphViewsSettingsPatch): Promise<GraphViewsSettings>
  registerGlobalCapture(): Promise<GlobalCaptureResult>
  setGlobalCapture(binding: ShortcutBindingDTO | null): Promise<GlobalCaptureResult>
  registerStickyShortcut(): Promise<StickyShortcutResult>
  setStickyShortcut(binding: ShortcutBindingDTO | null): Promise<StickyShortcutResult>
}

// Sync Auth API
interface SyncAuthClientAPI {
  requestOtp: (input: { email: string }) => Promise<{
    success: boolean
    expiresIn?: number
    message?: string
    error?: string
  }>
  verifyOtp: (input: { email: string; code: string }) => Promise<{
    success: boolean
    isNewUser?: boolean
    needsSetup?: boolean
    needsRecoverySetup?: boolean
    needsRecoveryInput?: boolean
    recoveryPhrase?: string
    deviceId?: string
    error?: string
  }>
  resendOtp: (input: { email: string }) => Promise<{
    success: boolean
    expiresIn?: number
    message?: string
    error?: string
  }>
  initOAuth: (input: {
    provider: 'google'
  }) => Promise<InitOAuthResult | { success: false; error: string }>
  retryOAuth: (input: {
    state: string
  }) => Promise<RetryOAuthResult | { success: false; error: string }>
  refreshToken/* auth action */ : () => Promise<{
    success: boolean
    /** True only when the session can no longer refresh and needs a new sign-in. */
    sessionEnded?: boolean
    error?: string
  }>
  logout: () => Promise<{
    success: boolean
    keychainWarning?: string
  }>
}

// Sync Setup API
interface SyncSetupClientAPI {
  setupFirstDevice: (input: { provider: 'google'; oauthToken: string; state: string }) => Promise<{
    success: boolean
    needsRecoverySetup?: boolean
    deviceId?: string
    needsRecoveryInput?: boolean
    error?: string
  }>
  setupNewAccount: () => Promise<{
    success: boolean
    deviceId?: string
    error?: string
  }>
  confirmRecoveryPhrase: (input: { confirmed: boolean }) => Promise<{
    success: boolean
  }>
  getRecoveryPhrase: () => Promise<string | null>
}

// Device Linking API
interface SyncLinkingClientAPI {
  generateLinkingQr: () => Promise<{
    sessionId?: string
    qrData?: string
    expiresAt?: number
  }>
  linkViaQr: (input: { qrData: string; provider?: string; oauthToken?: string }) => Promise<{
    success: boolean
    status?: 'waiting_approval' | 'approved' | 'error'
    verificationCode?: string
    error?: string
    errorCode?: 'setup-session-expired'
  }>
  linkViaRecovery: (input: { recoveryPhrase: string }) => Promise<{
    success: boolean
    deviceId?: string
    error?: string
    errorCode?: 'setup-session-expired'
  }>
  approveLinking: (input: { sessionId: string }) => Promise<{
    success: boolean
    error?: string
  }>
  getLinkingSas: (input: { sessionId: string }) => Promise<{
    verificationCode?: string
    error?: string
  }>
  completeLinkingQr: (input: { sessionId: string }) => Promise<{
    success: boolean
    deviceId?: string
    error?: string
    vaults?: Array<{ vaultUuid: string; itemCount?: number; createdAt?: number | null }>
  }>
  finalizeVaultChoice: (input: {
    sessionId: string
    parentFolderPath: string
    selectedVaultUuids: string[]
    primaryVaultUuid: string
  }) => Promise<{ success: boolean; error?: string }>
  pickVaultFolder: () => Promise<{ path: string | null }>
}

// Account API
type BillingPlanId = 'plus' | 'pro' | 'believer'
type BillingPlan = 'free' | BillingPlanId
type BillingCadence = 'monthly' | 'annual' | 'lifetime'
type BillingStatusValue = 'inactive' | 'active' | 'past_due' | 'paused' | 'canceled'

interface BillingStatus {
  plan: BillingPlan
  cadence: BillingCadence | null
  status: BillingStatusValue
  source: string
  email: string | null
  limits: {
    storageLimit: number
    maxFileSize: number
    maxVaults: number | null
    versionHistoryDays: number
  }
  usage: {
    storageUsed: number
  }
  expiresAt: number | null
  canManageBilling: boolean
}

interface BillingActionResult {
  success: boolean
  error?: string
}

interface AccountClientAPI {
  getInfo: () => Promise<{ email: string | null; joinedAt: number | null }>
  signOut: () => Promise<{ success: boolean; keychainWarning?: string }>
  startCheckout: (
    input?: StartCheckoutInput
  ) => Promise<BillingActionResult & { checkoutUrl?: string }>
  getBillingStatus: () => Promise<BillingStatus | (BillingActionResult & { status?: never })>
  refreshBillingStatus: (input?: {
    transactionId?: string
  }) => Promise<BillingStatus | (BillingActionResult & { status?: never })>
  openBillingPortal: () => Promise<
    BillingActionResult & { portalUrl?: string; reason?: 'no-billing-customer' }
  >
  previewPlanChange: (
    input: PlanChangeTarget
  ) => Promise<PlanChangePreview | (BillingActionResult & { plan?: never })>
  changePlan: (
    input: PlanChangeTarget
  ) => Promise<BillingStatus | (BillingActionResult & { status?: never })>
}

interface PlanChangeTarget {
  plan: 'plus' | 'pro'
  cadence: 'monthly' | 'annual'
}

interface PlanChangePreview {
  plan: PlanChangeTarget['plan']
  cadence: PlanChangeTarget['cadence']
  isUpgrade: boolean
  effective: 'immediate' | 'next_billing_period'
  /** Minor units (cents), straight from Paddle. `null` when nothing is charged today. */
  immediateChargeAmount: string | null
  recurringAmount: string
  currencyCode: string
  nextBilledAt: string | null
}

// Device Management API
interface SyncDevicesClientAPI {
  getDevices: () => Promise<{
    devices: Array<{
      id: string
      name: string
      platform: string
      isCurrentDevice: boolean
      lastSyncAt?: number
      linkedAt: number
    }>
    email?: string
    needsRecoveryConfirmation: boolean
  }>
  removeDevice: (input: { deviceId: string }) => Promise<{
    success: boolean
    error?: string
  }>
  renameDevice: (input: { deviceId: string; newName: string }) => Promise<{
    success: boolean
    error?: string
  }>
}

// Sync Operations API
interface SyncOpsClientAPI {
  getStatus: () => Promise<{
    status: string
    lastSyncAt?: number
    pendingCount: number
    error?: string
    errorCategory?: SyncErrorCategory
    offlineSince?: number
  }>
  triggerSync: () => Promise<TriggerSyncResult>
  getHistory: (input: { limit?: number; offset?: number }) => Promise<{
    entries: Array<{
      id: string
      type: string
      direction: string
      itemCount: number
      details: string
      durationMs?: number
      createdAt: number
    }>
    total: number
  }>
  getQueueSize: () => Promise<{
    pending: number
    failed: number
  }>
  pause: (surface: SyncControlSurface) => Promise<{
    success: boolean
    wasPaused: boolean
  }>
  resume: (surface: SyncControlSurface) => Promise<{
    success: boolean
    pendingCount: number
  }>
  updateSyncedSetting: (
    fieldPath: string,
    value: unknown
  ) => Promise<{ success: boolean; error?: string }>
  getSyncedSettings: () => Promise<SyncedSettings | null>
  getStorageBreakdown: () => Promise<{
    used: number
    limit: number
    breakdown: {
      notes: number
      attachments: number
      crdt: number
      other: number
    }
  } | null>
  getLargeNotes: () => Promise<LargeNotesResult>
  getNoteSyncState: (noteId: string) => Promise<NoteSyncState | null>
  getUnsentNotes: () => Promise<UnsentNotesResult>
  getVaultBinding: () => Promise<VaultBindingState>
  resolveVaultBinding: (choice: VaultBindingChoice) => Promise<ResolveVaultBindingResult>
  repairDeviceKeys: () => Promise<RepairDeviceKeysResult>
}

// Crypto API
interface CryptoClientAPI {
  encryptItem: (input: {
    itemId: string
    type: 'note' | 'task' | 'project' | 'settings'
    content: Record<string, unknown>
    operation?: 'create' | 'update' | 'delete'
    deletedAt?: number
    metadata?: Record<string, unknown>
  }) => Promise<{
    encryptedKey: string
    keyNonce: string
    encryptedData: string
    dataNonce: string
    signature: string
  }>
  decryptItem: (input: {
    itemId: string
    type: 'note' | 'task' | 'project' | 'settings'
    encryptedKey: string
    keyNonce: string
    encryptedData: string
    dataNonce: string
    signature: string
    operation?: 'create' | 'update' | 'delete'
    deletedAt?: number
    metadata?: Record<string, unknown>
  }) => Promise<{
    success: boolean
    content?: Record<string, unknown>
    error?: string
  }>
  verifySignature: (input: {
    itemId: string
    type: 'note' | 'task' | 'project' | 'settings'
    encryptedKey: string
    keyNonce: string
    encryptedData: string
    dataNonce: string
    signature: string
    operation?: 'create' | 'update' | 'delete'
    deletedAt?: number
    metadata?: Record<string, unknown>
  }) => Promise<{
    valid: boolean
  }>
}

// Attachment Sync API
interface SyncAttachmentsClientAPI {
  upload: (input: { noteId: string; filePath: string }) => Promise<{
    success: boolean
    sessionId?: string
    attachmentId?: string
    error?: string
  }>
  getUploadProgress: (input: { sessionId: string }) => Promise<{
    status: string
    uploadedChunks: number
    totalChunks: number
    progress: number
  }>
  download: (input: { attachmentId: string; targetPath: string }) => Promise<{
    success: boolean
    filePath?: string
    error?: string
  }>
  getDownloadProgress: (input: { attachmentId: string }) => Promise<{
    status: string
    downloadedChunks: number
    totalChunks: number
    progress: number
  }>
  downloadNoteFiles: (input: { noteId: string }) => Promise<DownloadNoteFilesResult>
}

// Window controls API
interface WindowAPI {
  windowMinimize: () => void
  windowMaximize: () => void
  windowClose: () => void
  /** Windows only: caption-button symbol color (#rrggbb) for the title bar overlay. */
  setTitleBarSymbolColor: (color: string) => void
  setZoomFactor: (factor: number) => void
}

interface AgentMcpClientAPI {
  getStatus: () => Promise<AgentMcpStatus>
  rotateToken: () => Promise<AgentMcpStatus>
}

interface AgentClientAPI {
  listConversations: (input?: { vaultId?: string }) => Promise<Conversation[]>
  createConversation: (input?: {
    vaultId?: string
    backend?: AgentBackendId
    backendModel?: string | null
  }) => Promise<Conversation>
  loadConversation: (input: { id: string }) => Promise<{
    conversation: Conversation | null
    messages: Message[]
  }>
  sendTurn: (input: SendTurnRequest) => Promise<SendTurnResponse>
  cancelTurn: (input: { conversationId: string }) => Promise<{ ok: boolean }>
  approveTool: (input: ApproveToolRequest) => Promise<{ ok: boolean }>
  previewDiff: (input: PreviewDiffRequest) => Promise<PreviewDiffResponse>
  editTrustList: (input: {
    conversationId?: string
    add?: string[]
    remove?: string[]
    scope?: AlwaysAllowScope
  }) => Promise<Conversation | null>
  getToolGrants: () => Promise<AgentToolGrants>
  clearMemory: () => Promise<{ ok: boolean }>
  getBackendStatuses: () => Promise<BackendStatusesResponse>
  listBackendModels: (input: AgentBackendModelListRequest) => Promise<AgentBackendModelList>
  getLocalProviderSettings: () => Promise<AgentLocalProviderSettings>
  setLocalProviderSettings: (
    input: AgentLocalProviderSettingsUpdate
  ) => Promise<AgentLocalProviderSettings>
  getPreferences: () => Promise<AgentPreferences>
  setPreferences: (input: AgentPreferencesUpdate) => Promise<AgentPreferences>
  listLocalModels: () => Promise<AgentLocalModelList>
  testLocalProvider: () => Promise<AgentLocalProviderProbeResult>
  probeLocalProvider: () => Promise<AgentLocalProviderProbeResult>
  acceptDisclosure: () => Promise<{ accepted: boolean }>
  getDisclosureState: () => Promise<{ accepted: boolean }>
  getWindowId: () => Promise<{ windowId: string | null }>
  onEvent: (callback: (event: AgentEvent) => void) => () => void
  onConversationsChanged: (callback: (payload: { conversationId: string }) => void) => () => void
  onMessagesChanged: (
    callback: (payload: { conversationId: string; messageId: string }) => void
  ) => () => void
}

interface MainInvokePayload {
  requestId: string
  channel: string
  payload?: unknown
}

// Full API interface
interface API extends WindowAPI, GeneratedRpcApi {
  getFileDropPaths: (files: File[]) => string[]
  vault: VaultClientAPI
  properties: PropertiesClientAPI
  savedFilters: SavedFiltersClientAPI
  templates: TemplatesClientAPI
  journal: JournalClientAPI
  bookmarks: BookmarksClientAPI
  tags: TagsClientAPI
  reminders: RemindersClientAPI
  recents: RecentsClientAPI
  portals: PortalsClientAPI
  vaultActivity: VaultActivityClientAPI
  search: SearchClientAPI
  graph: GraphClientAPI
  quickCapture: QuickCaptureClientAPI
  folderView: FolderViewClientAPI
  locale: LocaleApi
  syncAuth: SyncAuthClientAPI
  syncSetup: SyncSetupClientAPI
  syncLinking: SyncLinkingClientAPI
  account: AccountClientAPI
  syncDevices: SyncDevicesClientAPI
  syncOps: SyncOpsClientAPI
  crypto: CryptoClientAPI
  syncAttachments: SyncAttachmentsClientAPI
  homePages: HomePagesClientAPI
  customIcons: CustomIconsClientAPI
  vaultLocks: VaultLocksClientAPI
  sticky: StickyClientAPI
  noteFold: NoteFoldClientAPI
  ocrLanguages: OcrLanguagesClientAPI
  onboarding: OnboardingClientAPI
  agentMcp: AgentMcpClientAPI
  agent: AgentClientAPI
  import: {
    pickFiles: (input: ImportPickFilesInput) => Promise<ImportPickFilesResult>
    start: (input: ImportStartInput) => Promise<ImportStartResponse>
    cancel: (input: ImportCancelInput) => Promise<{ success: true }>
    preview: (input: ImportPreviewInput) => Promise<ImportPreviewResponse>
    list: () => Promise<ImporterMeta[]>
    appleNotes: {
      folders: (input: AppleNotesFoldersInput) => Promise<AppleNotesFoldersResult>
      checkUnlock: (input: AppleNotesCheckUnlockInput) => Promise<AppleNotesCheckUnlockResult>
    }
    onenote: {
      status: () => Promise<OneNoteAuthStatusResult>
      connect: () => Promise<OneNoteAuthStatusResult>
      disconnect: () => Promise<{ success: true }>
      notebooks: () => Promise<OneNoteNotebooksResult>
    }
    readwise: {
      status: () => Promise<ReadwiseStatusResult>
      connect: (input: ReadwiseConnectInput) => Promise<ReadwiseStatusResult>
      disconnect: () => Promise<{ success: true }>
      syncNow: () => Promise<{ success: true }>
      setOptions: (input: ReadwiseSetOptionsInput) => Promise<ReadwiseStatusResult>
      reimportBook: (input: ReadwiseBookCommandInput) => Promise<{ success: true }>
      refreshBook: (input: ReadwiseBookCommandInput) => Promise<{ success: true }>
      listDeleted: () => Promise<{ books: ReadwiseDeletedBook[] }>
      restoreBook: (input: ReadwiseRestoreBookInput) => Promise<{ success: true }>
      takeOver: (input: ReadwiseTakeOverInput) => Promise<ReadwiseStatusResult>
      cancel: () => Promise<{ success: true }>
      ackErrorToast: () => Promise<{ first: boolean }>
    }
  }
  updater: {
    getState: () => Promise<AppUpdateState>
    checkForUpdates: () => Promise<AppUpdateState>
    downloadUpdate: () => Promise<AppUpdateState>
    quitAndInstall: () => Promise<void>
    skipVersion: (version: string) => Promise<AppUpdateState>
    setAutoDownload: (enabled: boolean) => Promise<AppUpdateState>
    setAutoCheck: (enabled: boolean) => Promise<AppUpdateState>
  }
  syncCrdt: {
    openDoc: (input: { noteId: string; vaultPath?: string }) => Promise<CrdtOpenDocResult>
    closeDoc: (input: { noteId: string }) => Promise<void>
    applyUpdate: (input: { noteId: string; update: Uint8Array }) => Promise<void>
    syncStep1: (input: {
      noteId: string
      stateVector: Uint8Array
    }) => Promise<CrdtSyncStep1Result | null>
    syncStep2: (input: { noteId: string; diff: Uint8Array }) => Promise<void>
    /** Whether CRDT state is durable on this install, and for how long it has not been. */
    getHealth: () => Promise<CrdtHealth>
  }
  /** Show a native OS context menu and return the selected item id, or null if dismissed */
  showContextMenu: (items: ContextMenuItem[]) => Promise<string | null>
  // Vault event subscriptions
  onVaultStatusChanged: (callback: (status: VaultStatus) => void) => () => void
  onVaultIndexProgress: (callback: (progress: number) => void) => () => void
  onVaultError: (callback: (error: string) => void) => () => void
  onVaultListChanged: (callback: () => void) => () => void
  onVaultConfigChanged: (callback: (config: VaultConfig) => void) => () => void
  onVaultIndexRecovered: (callback: (event: IndexRecoveredEvent) => void) => () => void
  onVaultActivityChanged: (callback: () => void) => () => void
  // Saved Filters event subscriptions
  onSavedFilterCreated: (callback: (event: SavedFilterCreatedEvent) => void) => () => void
  onSavedFilterUpdated: (callback: (event: SavedFilterUpdatedEvent) => void) => () => void
  onSavedFilterDeleted: (callback: (event: SavedFilterDeletedEvent) => void) => () => void
  // Templates event subscriptions
  onTemplateCreated: (callback: (event: TemplateCreatedEvent) => void) => () => void
  onTemplateUpdated: (callback: (event: TemplateUpdatedEvent) => void) => () => void
  onTemplateDeleted: (callback: (event: TemplateDeletedEvent) => void) => () => void
  // Home boards event subscriptions (local writes and remote applies both emit)
  onHomePageCreated: (callback: (event: { id: string }) => void) => () => void
  onHomePageUpdated: (callback: (event: { id: string }) => void) => () => void
  onCustomIconsUpdated: (callback: (event: { id: string }) => void) => () => void
  onVaultLocksChanged: (callback: (state: VaultLockState) => void) => () => void
  onOcrLanguagesChanged: (callback: (state: OcrLanguagesState) => void) => () => void
  onVaultLockExternalEditRestored: (
    callback: (event: VaultLockExternalEditRestoredEvent) => void
  ) => () => void
  onHomePageDeleted: (callback: (event: { id: string }) => void) => () => void
  // Journal event subscriptions
  onJournalEntryCreated: (callback: (event: JournalEntryCreatedEvent) => void) => () => void
  onJournalEntryUpdated: (callback: (event: JournalEntryUpdatedEvent) => void) => () => void
  onJournalEntryDeleted: (callback: (event: JournalEntryDeletedEvent) => void) => () => void
  onJournalExternalChange: (callback: (event: JournalExternalChangeEvent) => void) => () => void
  // Bookmarks event subscriptions
  onBookmarkCreated: (callback: (event: BookmarkCreatedEvent) => void) => () => void
  onBookmarkUpdated: (callback: (event: BookmarkUpdatedEvent) => void) => () => void
  onBookmarkDeleted: (callback: (event: BookmarkDeletedEvent) => void) => () => void
  onBookmarksReordered: (callback: (event: BookmarksReorderedEvent) => void) => () => void
  // Tags event subscriptions
  onTagRenamed: (callback: (event: TagRenamedEvent) => void) => () => void
  onTagColorUpdated: (callback: (event: TagColorUpdatedEvent) => void) => () => void
  onTagDeleted: (callback: (event: TagDeletedEvent) => void) => () => void
  onTagNotesChanged: (callback: (event: TagNotesChangedEvent) => void) => () => void
  onTagCategoriesChanged: (callback: () => void) => () => void
  onTagsProgress: (callback: (event: TagsProgressEvent) => void) => () => void
  onPropertyDefinitionChanged: (callback: (event: { name: string }) => void) => () => void
  // Reminder event subscriptions
  onReminderCreated: (callback: (event: ReminderCreatedEvent) => void) => () => void
  onReminderUpdated: (callback: (event: ReminderUpdatedEvent) => void) => () => void
  onReminderDeleted: (callback: (event: ReminderDeletedEvent) => void) => () => void
  onReminderDue: (callback: (event: ReminderDueEvent) => void) => () => void
  onReminderDismissed: (callback: (event: ReminderDismissedEvent) => void) => () => void
  onReminderSnoozed: (callback: (event: ReminderSnoozedEvent) => void) => () => void
  onReminderClicked: (callback: (event: ReminderClickedEvent) => void) => () => void
  // Inbox review event subscriptions
  onInboxReviewDue: (callback: (event: { count: number }) => void) => () => void
  onInboxReviewOpen: (callback: () => void) => () => void
  // Folder View event subscriptions
  onFolderViewConfigUpdated: (callback: (event: FolderViewConfigUpdatedEvent) => void) => () => void
  // Search event subscriptions
  onSearchIndexRebuildStarted: (callback: () => void) => () => void
  onSearchIndexRebuildProgress: (callback: (progress: IndexRebuildProgress) => void) => () => void
  onSearchIndexRebuildCompleted: (callback: () => void) => () => void
  onSearchIndexCorrupt: (callback: () => void) => () => void
  // Sync event subscriptions
  onSyncStatusChanged: (callback: (event: SyncStatusChangedEvent) => void) => () => void
  onItemSynced: (callback: (event: ItemSyncedEvent) => void) => () => void
  onLinkingRequest: (callback: (event: LinkingRequestEvent) => void) => () => void
  onLinkingApproved: (callback: (event: LinkingApprovedEvent) => void) => () => void
  onLinkingFinalized: (callback: (event: LinkingFinalizedEvent) => void) => () => void
  onUploadProgress: (callback: (event: UploadProgressEvent) => void) => () => void
  onDownloadProgress: (callback: (event: DownloadProgressEvent) => void) => () => void
  onAttachmentUploadFailed: (callback: (event: AttachmentUploadFailedEvent) => void) => () => void
  onAttachmentMaterialized: (callback: (event: AttachmentMaterializedEvent) => void) => () => void
  onInitialSyncProgress: (callback: (event: InitialSyncProgressEvent) => void) => () => void
  onQueueCleared: (callback: (event: QueueClearedEvent) => void) => () => void
  onSessionExpired: (callback: (event: SessionExpiredEvent) => void) => () => void
  onTokenRefreshed: (callback: () => void) => () => void
  onDeviceRevoked: (callback: (event: DeviceRevokedEvent) => void) => () => void
  onOtpDetected: (callback: (event: OtpDetectedEvent) => void) => () => void
  onOAuthCallback: (callback: (event: OAuthCallbackEvent) => void) => () => void
  onOAuthError: (callback: (event: OAuthErrorEvent) => void) => () => void
  onClockSkewWarning: (callback: (event: ClockSkewWarningEvent) => void) => () => void
  onSecurityWarning: (callback: (event: SecurityWarningEvent) => void) => () => void
  onCertificatePinFailed: (callback: (event: CertificatePinFailedEvent) => void) => () => void
  onVaultRecoveryNeeded: (callback: (event: VaultRecoveryNeededEvent) => void) => () => void
  onVaultBindingChanged: (callback: (state: VaultBindingState) => void) => () => void
  onUpdaterStateChanged: (callback: (state: AppUpdateState) => void) => () => void
  onImportProgress: (callback: (event: ImportProgressEvent) => void) => () => void
  onReadwiseStatusChanged: (callback: () => void) => () => void
  onAppNavigationCommand: (callback: (command: AppNavigationCommandEvent) => void) => () => void
  onMenuCommand: (callback: (event: AppMenuCommandEvent) => void) => () => void
  onLocaleChanged: (callback: (locale: Locale) => void) => () => void
  onMainInvoke: (callback: (payload: MainInvokePayload) => void | Promise<void>) => () => void
  respondToMainInvoke: (requestId: string, response: unknown) => void
  onCrdtStateChanged: (
    noteId: string,
    callback: (data: { noteId: string; update: Uint8Array; origin: string }) => void
  ) => () => void
  onCrdtProviderReset: (callback: () => void) => () => void
  onCrdtProviderReady: (
    callback: (data: { vaultPath: string | null } | undefined) => void
  ) => () => void
  onCrdtDocLoaded: (callback: (data: { noteId: string }) => void) => () => void
  onCrdtDocWait: (callback: (data: CrdtDocWaitEvent) => void) => () => void
  onCrdtWriteBackFailed: (callback: (event: CrdtWriteBackFailedEvent) => void) => () => void
  onFlushRequested: (callback: (requestId?: string) => void) => () => void
  notifyFlushDone: (requestId?: string) => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: API
  }
}
