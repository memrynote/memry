import type { CalloutTypeDefinition } from '../../editor-schema/src/blocks/callout-types.ts'
import type {
  BackupSettings,
  CalendarGoogleSettings,
  CalendarProviderSettings,
  CalendarSettings,
  GetCalendarProviderSettingsInput,
  SetCalendarProviderSettingsInput,
  EditorSettings,
  FeaturesSettings,
  GeneralSettings,
  GlobalCaptureResult,
  InboxSettings,
  ReminderSettings,
  StickySettings,
  StickyShortcutResult,
  KeyboardShortcuts,
  ShortcutBinding,
  SyncSettings,
  TaskSettings,
  VoiceTranscriptionSettings
} from '../../contracts/src/settings-schemas.ts'
import type { TagSearch } from '../../contracts/src/tag-searches-api.ts'
import type { GraphViewsSettings, GraphViewsSettingsPatch } from '../../contracts/src/graph-api.ts'
import { SettingsChannels } from '../../contracts/src/ipc-channels.ts'
import type { SidebarSortMode, SidebarSortSurface } from '../../contracts/src/sidebar-sort.ts'
import {
  defineDomain,
  defineEvent,
  defineMethod,
  type RpcClient,
  type RpcSubscriptions
} from './schema.ts'

export interface JournalSettings {
  defaultTemplate: string | null
  /**
   * Per-weekday template overrides keyed by JS `getDay()` ("0" = Sunday).
   * A day with no entry — or a `null` entry — falls back to `defaultTemplate`.
   */
  weekdayTemplates: Record<string, string | null>
  showSchedule: boolean
  showTasks: boolean
  showAIConnections: boolean
  showStatsFooter: boolean
  /** Show the same day from past years under a journal entry */
  showOnThisDay: boolean
  /** Show every year of the day in full under the entry (the Forever Journal) */
  allYearsView: boolean
}

export interface AISettings {
  enabled: boolean
  /** Embed images with the vision encoder so text queries find them. Default on. */
  imageEmbeddings: boolean
  /** Fold long notes into summary levels. Local, default off. */
  summarizeLongNotes: boolean
  /** Which agent writes the summaries. Local, default `auto`. */
  summarizeAgent:
    | 'auto'
    | 'claude_cli'
    | 'codex_cli'
    | 'antigravity_cli'
    | 'local_openai_compatible'
}

export interface AIModelStatus {
  name: string
  dimension: number
  loaded: boolean
  downloaded: boolean
  loading: boolean
  error: string | null
  embeddingCount?: number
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

export interface TerminalCommandVault {
  path: string
  name: string
  isDefault: boolean
}

export interface TerminalCommandStatus {
  supported: boolean
  installed: boolean
  command: 'memrynote'
  platform: 'darwin' | 'linux' | 'win32'
  shimPath: string
  binDir: string
  targetPath: string
  inPath: boolean
  pathHint: string | null
  defaultVaultPath: string | null
  vaults: TerminalCommandVault[]
}

export type TerminalCommandMutationResult =
  | { success: true; status: TerminalCommandStatus }
  | { success: false; error: string; status?: TerminalCommandStatus }

export interface TabSettings {
  restoreSessionOnStart: boolean
  tabCloseButton: 'always' | 'hover' | 'active'
}

export interface NoteEditorSettings {
  toolbarMode: 'floating' | 'sticky'
}

export interface GraphSettings {
  layout: 'forceatlas2' | 'circular' | 'random'
  nodeSizing: 'uniform' | 'by-connections' | 'by-word-count'
  showLabels: boolean
  linkDistance: number
  repulsionStrength: number
  showEdgeLabels: boolean
  animateLayout: boolean
  showTagEdges: boolean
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

type SuccessResponse = Promise<{ success: boolean; error?: string }>

export const settingsRpc = defineDomain({
  name: 'settings',
  methods: {
    get: defineMethod<(key: string) => Promise<string | null>>({
      channel: SettingsChannels.invoke.GET,
      params: ['key']
    }),
    set: defineMethod<(key: string, value: string) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET,
      params: ['key', 'value'],
      invokeArgs: ['{ key, value }']
    }),
    getJournalSettings: defineMethod<() => Promise<JournalSettings>>({
      channel: SettingsChannels.invoke.GET_JOURNAL_SETTINGS
    }),
    setJournalSettings: defineMethod<(settings: Partial<JournalSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_JOURNAL_SETTINGS,
      params: ['settings']
    }),
    getSidebarSortModes: defineMethod<() => Promise<Record<SidebarSortSurface, SidebarSortMode>>>({
      channel: SettingsChannels.invoke.GET_SIDEBAR_SORT_MODES
    }),
    setSidebarSortMode: defineMethod<
      (surface: SidebarSortSurface, mode: SidebarSortMode) => SuccessResponse
    >({
      channel: SettingsChannels.invoke.SET_SIDEBAR_SORT_MODE,
      params: ['surface', 'mode'],
      invokeArgs: ['{ surface, mode }']
    }),
    getCalloutTypes: defineMethod<() => Promise<CalloutTypeDefinition[]>>({
      channel: SettingsChannels.invoke.GET_CALLOUT_TYPES
    }),
    setCalloutTypes: defineMethod<(definitions: CalloutTypeDefinition[]) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_CALLOUT_TYPES,
      params: ['definitions']
    }),
    getSidebarSectionOrder: defineMethod<() => Promise<string[]>>({
      channel: SettingsChannels.invoke.GET_SIDEBAR_SECTION_ORDER
    }),
    setSidebarSectionOrder: defineMethod<(order: string[]) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_SIDEBAR_SECTION_ORDER,
      params: ['order']
    }),
    getSidebarRailOrder: defineMethod<() => Promise<string[]>>({
      channel: SettingsChannels.invoke.GET_SIDEBAR_RAIL_ORDER
    }),
    setSidebarRailOrder: defineMethod<(order: string[]) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_SIDEBAR_RAIL_ORDER,
      params: ['order']
    }),
    getSidebarNavCollapsed: defineMethod<() => Promise<boolean>>({
      channel: SettingsChannels.invoke.GET_SIDEBAR_NAV_COLLAPSED
    }),
    setSidebarNavCollapsed: defineMethod<(collapsed: boolean) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_SIDEBAR_NAV_COLLAPSED,
      params: ['collapsed']
    }),
    getSidebarNotesFirst: defineMethod<() => Promise<boolean>>({
      channel: SettingsChannels.invoke.GET_SIDEBAR_NOTES_FIRST
    }),
    setSidebarNotesFirst: defineMethod<(notesFirst: boolean) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_SIDEBAR_NOTES_FIRST,
      params: ['notesFirst']
    }),
    getSidebarShowFiles: defineMethod<() => Promise<boolean>>({
      channel: SettingsChannels.invoke.GET_SIDEBAR_SHOW_FILES
    }),
    setSidebarShowFiles: defineMethod<(showFiles: boolean) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_SIDEBAR_SHOW_FILES,
      params: ['showFiles']
    }),
    getAISettings: defineMethod<() => Promise<AISettings>>({
      channel: SettingsChannels.invoke.GET_AI_SETTINGS
    }),
    setAISettings: defineMethod<(settings: Partial<AISettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_AI_SETTINGS,
      params: ['settings']
    }),
    getVoiceTranscriptionSettings: defineMethod<() => Promise<VoiceTranscriptionSettings>>({
      channel: SettingsChannels.invoke.GET_VOICE_TRANSCRIPTION_SETTINGS
    }),
    setVoiceTranscriptionSettings: defineMethod<
      (settings: Partial<VoiceTranscriptionSettings>) => SuccessResponse
    >({
      channel: SettingsChannels.invoke.SET_VOICE_TRANSCRIPTION_SETTINGS,
      params: ['settings']
    }),
    getVoiceModelStatus: defineMethod<() => Promise<VoiceModelStatus>>({
      channel: SettingsChannels.invoke.GET_VOICE_MODEL_STATUS
    }),
    downloadVoiceModel: defineMethod<
      () => Promise<{ success: boolean; error?: string; message?: string }>
    >({
      channel: SettingsChannels.invoke.DOWNLOAD_VOICE_MODEL
    }),
    getVoiceRecordingReadiness: defineMethod<() => Promise<VoiceRecordingReadiness>>({
      channel: SettingsChannels.invoke.GET_VOICE_RECORDING_READINESS
    }),
    openOsMicrophoneSettings: defineMethod<() => Promise<{ success: boolean }>>({
      channel: SettingsChannels.invoke.OPEN_OS_MICROPHONE_SETTINGS
    }),
    getVoiceTranscriptionOpenAIKeyStatus: defineMethod<
      () => Promise<VoiceTranscriptionOpenAIKeyStatus>
    >({
      channel: SettingsChannels.invoke.GET_VOICE_TRANSCRIPTION_OPENAI_KEY_STATUS
    }),
    setVoiceTranscriptionOpenAIKey: defineMethod<(apiKey: string) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_VOICE_TRANSCRIPTION_OPENAI_KEY,
      params: ['apiKey'],
      invokeArgs: ['{ apiKey }']
    }),
    getAIModelStatus: defineMethod<() => Promise<AIModelStatus>>({
      channel: SettingsChannels.invoke.GET_AI_MODEL_STATUS
    }),
    loadAIModel: defineMethod<
      () => Promise<{ success: boolean; error?: string; message?: string }>
    >({
      channel: SettingsChannels.invoke.LOAD_AI_MODEL
    }),
    reindexEmbeddings: defineMethod<
      () => Promise<{ success: boolean; computed?: number; skipped?: number; error?: string }>
    >({
      channel: SettingsChannels.invoke.REINDEX_EMBEDDINGS
    }),
    getTabSettings: defineMethod<() => Promise<TabSettings>>({
      channel: SettingsChannels.invoke.GET_TAB_SETTINGS
    }),
    setTabSettings: defineMethod<(settings: Partial<TabSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_TAB_SETTINGS,
      params: ['settings']
    }),
    getNoteEditorSettings: defineMethod<() => Promise<NoteEditorSettings>>({
      channel: SettingsChannels.invoke.GET_NOTE_EDITOR_SETTINGS
    }),
    setNoteEditorSettings: defineMethod<(settings: Partial<NoteEditorSettings>) => SuccessResponse>(
      {
        channel: SettingsChannels.invoke.SET_NOTE_EDITOR_SETTINGS,
        params: ['settings']
      }
    ),
    getStartupThemeSync: defineMethod<() => GeneralSettings['theme']>({
      channel: SettingsChannels.sync.GET_STARTUP_THEME,
      mode: 'sync',
      implementation: `() => {
        const raw = invokeSync(${JSON.stringify(SettingsChannels.sync.GET_STARTUP_THEME)}) as
          | 'light'
          | 'dark'
          | 'white'
          | 'system'
          | { theme?: 'light' | 'dark' | 'white' | 'system' }
          | null
          | undefined
        return typeof raw === 'string' ? raw : raw?.theme ?? 'system'
      }`
    }),
    getGeneralSettings: defineMethod<() => Promise<GeneralSettings>>({
      channel: SettingsChannels.invoke.GET_GENERAL_SETTINGS
    }),
    setGeneralSettings: defineMethod<(settings: Partial<GeneralSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_GENERAL_SETTINGS,
      params: ['settings']
    }),
    getEditorSettings: defineMethod<() => Promise<EditorSettings>>({
      channel: SettingsChannels.invoke.GET_EDITOR_SETTINGS
    }),
    setEditorSettings: defineMethod<(settings: Partial<EditorSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_EDITOR_SETTINGS,
      params: ['settings']
    }),
    getTaskSettings: defineMethod<() => Promise<TaskSettings>>({
      channel: SettingsChannels.invoke.GET_TASK_SETTINGS
    }),
    setTaskSettings: defineMethod<(settings: Partial<TaskSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_TASK_SETTINGS,
      params: ['settings']
    }),
    getKeyboardSettings: defineMethod<() => Promise<KeyboardShortcuts>>({
      channel: SettingsChannels.invoke.GET_KEYBOARD_SETTINGS
    }),
    setKeyboardSettings: defineMethod<(settings: Partial<KeyboardShortcuts>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_KEYBOARD_SETTINGS,
      params: ['settings']
    }),
    resetKeyboardSettings: defineMethod<() => SuccessResponse>({
      channel: SettingsChannels.invoke.RESET_KEYBOARD_SETTINGS
    }),
    getSyncSettings: defineMethod<() => Promise<SyncSettings>>({
      channel: SettingsChannels.invoke.GET_SYNC_SETTINGS
    }),
    setSyncSettings: defineMethod<(settings: Partial<SyncSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_SYNC_SETTINGS,
      params: ['settings']
    }),
    getBackupSettings: defineMethod<() => Promise<BackupSettings>>({
      channel: SettingsChannels.invoke.GET_BACKUP_SETTINGS
    }),
    setBackupSettings: defineMethod<(settings: Partial<BackupSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_BACKUP_SETTINGS,
      params: ['settings']
    }),
    getTagSearches: defineMethod<() => Promise<TagSearch[]>>({
      channel: SettingsChannels.invoke.GET_TAG_SEARCHES
    }),
    setTagSearches: defineMethod<(searches: TagSearch[]) => Promise<TagSearch[]>>({
      channel: SettingsChannels.invoke.SET_TAG_SEARCHES,
      params: ['searches']
    }),
    getGraphSettings: defineMethod<() => Promise<GraphSettings>>({
      channel: SettingsChannels.invoke.GET_GRAPH_SETTINGS
    }),
    setGraphSettings: defineMethod<(settings: Partial<GraphSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_GRAPH_SETTINGS,
      params: ['settings']
    }),
    getGraphViews: defineMethod<() => Promise<GraphViewsSettings>>({
      channel: SettingsChannels.invoke.GET_GRAPH_VIEWS
    }),
    setGraphViews: defineMethod<(patch: GraphViewsSettingsPatch) => Promise<GraphViewsSettings>>({
      channel: SettingsChannels.invoke.SET_GRAPH_VIEWS,
      params: ['patch']
    }),
    getCalendarGoogleSettings: defineMethod<() => Promise<CalendarGoogleSettings>>({
      channel: SettingsChannels.invoke.GET_CALENDAR_GOOGLE_SETTINGS
    }),
    setCalendarGoogleSettings: defineMethod<
      (settings: Partial<CalendarGoogleSettings>) => SuccessResponse
    >({
      channel: SettingsChannels.invoke.SET_CALENDAR_GOOGLE_SETTINGS,
      params: ['settings']
    }),
    getCalendarProviderSettings: defineMethod<
      (input: GetCalendarProviderSettingsInput) => Promise<CalendarProviderSettings | null>
    >({
      channel: SettingsChannels.invoke.GET_CALENDAR_PROVIDER_SETTINGS,
      params: ['input']
    }),
    setCalendarProviderSettings: defineMethod<
      (input: SetCalendarProviderSettingsInput) => SuccessResponse
    >({
      channel: SettingsChannels.invoke.SET_CALENDAR_PROVIDER_SETTINGS,
      params: ['input']
    }),
    getCalendarSettings: defineMethod<() => Promise<CalendarSettings>>({
      channel: SettingsChannels.invoke.GET_CALENDAR_SETTINGS
    }),
    setCalendarSettings: defineMethod<(settings: Partial<CalendarSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_CALENDAR_SETTINGS,
      params: ['settings']
    }),
    getFeaturesSettings: defineMethod<() => Promise<FeaturesSettings>>({
      channel: SettingsChannels.invoke.GET_FEATURES_SETTINGS
    }),
    setFeaturesSettings: defineMethod<(settings: Partial<FeaturesSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_FEATURES_SETTINGS,
      params: ['settings']
    }),
    getInboxSettings: defineMethod<() => Promise<InboxSettings>>({
      channel: SettingsChannels.invoke.GET_INBOX_SETTINGS
    }),
    setInboxSettings: defineMethod<(settings: Partial<InboxSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_INBOX_SETTINGS,
      params: ['settings']
    }),
    getReminderSettings: defineMethod<() => Promise<ReminderSettings>>({
      channel: SettingsChannels.invoke.GET_REMINDER_SETTINGS
    }),
    setReminderSettings: defineMethod<(settings: Partial<ReminderSettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_REMINDER_SETTINGS,
      params: ['settings']
    }),
    sendTestReminderNotification: defineMethod<() => Promise<{ supported: boolean }>>({
      channel: SettingsChannels.invoke.SEND_TEST_REMINDER_NOTIFICATION
    }),
    getStickySettings: defineMethod<() => Promise<StickySettings>>({
      channel: SettingsChannels.invoke.GET_STICKY_SETTINGS
    }),
    setStickySettings: defineMethod<(settings: Partial<StickySettings>) => SuccessResponse>({
      channel: SettingsChannels.invoke.SET_STICKY_SETTINGS,
      params: ['settings']
    }),
    sendTestInboxReviewNotification: defineMethod<() => Promise<{ supported: boolean }>>({
      channel: SettingsChannels.invoke.SEND_TEST_INBOX_REVIEW_NOTIFICATION
    }),
    registerGlobalCapture: defineMethod<() => Promise<GlobalCaptureResult>>({
      channel: SettingsChannels.invoke.REGISTER_GLOBAL_CAPTURE
    }),
    setGlobalCapture: defineMethod<
      (binding: ShortcutBinding | null) => Promise<GlobalCaptureResult>
    >({
      channel: SettingsChannels.invoke.SET_GLOBAL_CAPTURE,
      params: ['binding']
    }),
    registerStickyShortcut: defineMethod<() => Promise<StickyShortcutResult>>({
      channel: SettingsChannels.invoke.REGISTER_STICKY_SHORTCUT
    }),
    setStickyShortcut: defineMethod<
      (binding: ShortcutBinding | null) => Promise<StickyShortcutResult>
    >({
      channel: SettingsChannels.invoke.SET_STICKY_SHORTCUT,
      params: ['binding']
    }),
    getTerminalCommandStatus: defineMethod<() => Promise<TerminalCommandStatus>>({
      channel: SettingsChannels.invoke.GET_TERMINAL_COMMAND_STATUS
    }),
    installTerminalCommand: defineMethod<() => Promise<TerminalCommandMutationResult>>({
      channel: SettingsChannels.invoke.INSTALL_TERMINAL_COMMAND
    }),
    uninstallTerminalCommand: defineMethod<() => Promise<TerminalCommandMutationResult>>({
      channel: SettingsChannels.invoke.UNINSTALL_TERMINAL_COMMAND
    }),
    setTerminalCommandDefaultVault: defineMethod<
      (vaultPath: string) => Promise<TerminalCommandMutationResult>
    >({
      channel: SettingsChannels.invoke.SET_TERMINAL_COMMAND_DEFAULT_VAULT,
      params: ['vaultPath']
    })
  },
  events: {
    onSettingsChanged: defineEvent<SettingsChangedEvent>(SettingsChannels.events.CHANGED),
    onEmbeddingProgress: defineEvent<EmbeddingProgressEvent>(
      SettingsChannels.events.EMBEDDING_PROGRESS
    ),
    onVoiceModelProgress: defineEvent<VoiceModelProgressEvent>(
      SettingsChannels.events.VOICE_MODEL_PROGRESS
    ),
    onSettingsOpenRequested: defineEvent<string>(SettingsChannels.events.OPEN_SECTION)
  }
})

export type SettingsClientAPI = RpcClient<typeof settingsRpc>
export type SettingsSubscriptions = RpcSubscriptions<typeof settingsRpc>
