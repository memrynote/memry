/**
 * IPC Channel Constants
 *
 * Single source of truth for all IPC channel names.
 * This file has NO dependencies (no Zod, etc.) so it can be safely
 * imported in preload context.
 *
 * @module shared/ipc-channels
 */

import type { CommandId } from './commands'

// ============================================================================
// App Channels
// ============================================================================

export type AppNavigationDirection = 'back' | 'forward'

export interface AppNavigationCommandEvent {
  direction: AppNavigationDirection
}

export interface AppMenuCommandEvent {
  command: CommandId
}

export const AppChannels = {
  events: {
    NAVIGATION_COMMAND: 'app:navigation-command',
    MENU_COMMAND: 'app:menu-command'
  },
  send: {
    /** Renderer -> main: caption-button symbol color for the Windows title bar overlay. */
    TITLE_BAR_SYMBOL_COLOR: 'app:title-bar-symbol-color',
    /** Renderer -> main: interface zoom factor, so the overlay height tracks the zoomed title row. */
    TITLE_BAR_ZOOM_FACTOR: 'app:title-bar-zoom-factor'
  }
} as const

export type AppEventChannel = (typeof AppChannels.events)[keyof typeof AppChannels.events]

// ============================================================================
// Vault Channels
// ============================================================================

export const VaultChannels = {
  invoke: {
    SELECT: 'vault:select',
    /** Create `<parentPath>/<name>` as a new folder and open it as the vault */
    CREATE: 'vault:create',
    /** Default parent folder offered by the create-vault form */
    GET_DEFAULT_PARENT: 'vault:get-default-parent',
    GET_ALL: 'vault:get-all',
    GET_STATUS: 'vault:get-status',
    GET_CONFIG: 'vault:get-config',
    UPDATE_CONFIG: 'vault:update-config',
    CLOSE: 'vault:close',
    SWITCH: 'vault:switch',
    REMOVE: 'vault:remove',
    REINDEX: 'vault:reindex',
    /** Reveal vault folder in OS file manager */
    REVEAL: 'vault:reveal',
    /** List all vaults in the signed-in account (local + cloud-only) */
    LIST_ACCOUNT: 'vault:list-account',
    /** Provision + open a cloud-only vault locally */
    DOWNLOAD_REMOTE: 'vault:download-remote',
    /** Purge a vault from the sync account; never touches files on disk */
    DELETE_FROM_ACCOUNT: 'vault:delete-from-account',
    /** Set or reset (null) a listed vault's icon; synced account-wide */
    SET_ICON: 'vault:set-icon',
    /** Generate the on-device sandbox vault when missing, stale or reset; returns its path */
    PREPARE_SANDBOX: 'vault:prepare-sandbox',
    /** Map Obsidian image embed targets (`![[photo.png]]`) to memry-file:// URLs */
    RESOLVE_EMBEDS: 'vault:resolve-embeds'
  },
  events: {
    STATUS_CHANGED: 'vault:status-changed',
    INDEX_PROGRESS: 'vault:index-progress',
    INDEX_RECOVERED: 'vault:index-recovered',
    ERROR: 'vault:error',
    /** The vault list's display data changed (an icon, locally or from sync); refetch `vault:get-all` */
    LIST_CHANGED: 'vault:list-changed',
    /** The open vault's config changed (settings, or the journal folder followed a rename); payload: VaultConfig */
    CONFIG_CHANGED: 'vault:config-changed'
  }
} as const

// ============================================================================
// Notes Channels
// ============================================================================
// NotesChannels lives in ./notes-channels.ts (extracted to stay under the
// 800-line ceiling). Re-exported here so existing imports keep working.

export { NotesChannels } from './notes-channels.ts'

// ============================================================================
// Tags Channels (Tag Management & Drill-Down)
// ============================================================================

export const TagsChannels = {
  invoke: {
    /** Get notes for a specific tag with pinned info */
    GET_NOTES_BY_TAG: 'tags:get-notes-by-tag',
    /** Pin a note to a tag */
    PIN_NOTE_TO_TAG: 'tags:pin-note-to-tag',
    /** Unpin a note from a tag */
    UNPIN_NOTE_FROM_TAG: 'tags:unpin-note-from-tag',
    /** Rename a tag across all notes */
    RENAME_TAG: 'tags:rename',
    /** Update tag color */
    UPDATE_TAG_COLOR: 'tags:update-color',
    /** Update tag icon (raw emoji or "icon:Name", null to clear) */
    UPDATE_TAG_ICON: 'tags:update-icon',
    /** Delete a tag from all notes */
    DELETE_TAG: 'tags:delete',
    /** Remove tag from a specific note */
    REMOVE_TAG_FROM_NOTE: 'tags:remove-from-note',
    /** Get all tags with usage counts across notes + tasks */
    GET_ALL_WITH_COUNTS: 'tags:get-all-with-counts',
    /** Merge source tag into target tag (rename + deduplicate) */
    MERGE_TAG: 'tags:merge',
    /** List tag categories with their tag counts */
    LIST_CATEGORIES: 'tags:list-categories',
    /** Create a tag category */
    CREATE_CATEGORY: 'tags:create-category',
    /** Rename a tag category */
    RENAME_CATEGORY: 'tags:rename-category',
    /** Delete a tag category (its tags become uncategorized) */
    DELETE_CATEGORY: 'tags:delete-category',
    /** Apply a drag result: tag assignments and/or category order, in one transaction */
    REORDER: 'tags:reorder',
    /** Objects of tags with fields matching a query (@ menu, relation picker) */
    SEARCH_OBJECTS: 'tags:search-objects',
    /** What points at a note: relation fields, task fields, wiki links */
    GET_LINKED_HERE: 'tags:get-linked-here'
  },
  events: {
    /** Tag was renamed */
    RENAMED: 'tags:renamed',
    /** Tag color was updated */
    COLOR_UPDATED: 'tags:color-updated',
    /** Tag was deleted */
    DELETED: 'tags:deleted',
    /** Notes for a tag changed (pin/unpin, add/remove) */
    NOTES_CHANGED: 'tags:notes-changed',
    /** Tag categories or their membership changed */
    CATEGORIES_CHANGED: 'tags:categories-changed'
  }
} as const

/** Tag schemas (fields, template, extends, preset): payloads in tag-schema-api.ts. */
export const TagSchemaChannels = {
  invoke: {
    /** Resolved tag schemas, ready-made tag offers and object identities */
    GET_SCHEMA_SNAPSHOT: 'tags:get-schema-snapshot',
    /** Apply one tag schema command and return a fresh snapshot */
    EDIT_SCHEMA: 'tags:edit-schema',
    /** Count what a schema change would touch, before it runs */
    PREVIEW_IMPACT: 'tags:preview-impact',
    /** Whether agent fill is on and its disclosure accepted: FieldFillStatus */
    FILL_STATUS: 'tags:fill-status',
    /** The inline-AI model proposes values for a note's empty fields; writes nothing */
    FILL_FIELDS: 'tags:fill-fields'
  },
  events: {
    /** Progress of a long schema command (field rename): TagsProgressEvent */
    PROGRESS: 'tags:progress'
  }
} as const

export type TagsInvokeChannel = (typeof TagsChannels.invoke)[keyof typeof TagsChannels.invoke]
export type TagsEventChannel = (typeof TagsChannels.events)[keyof typeof TagsChannels.events]

// ============================================================================
// Tasks Channels
// ============================================================================

export const TasksChannels = {
  invoke: {
    // Task operations
    CREATE: 'tasks:create',
    GET: 'tasks:get',
    UPDATE: 'tasks:update',
    DELETE: 'tasks:delete',
    LIST: 'tasks:list',
    COMPLETE: 'tasks:complete',
    UNCOMPLETE: 'tasks:uncomplete',
    ARCHIVE: 'tasks:archive',
    UNARCHIVE: 'tasks:unarchive',
    MOVE: 'tasks:move',
    REORDER: 'tasks:reorder',
    DUPLICATE: 'tasks:duplicate',

    // Subtask operations
    GET_SUBTASKS: 'tasks:get-subtasks',
    CONVERT_TO_SUBTASK: 'tasks:convert-to-subtask',
    CONVERT_TO_TASK: 'tasks:convert-to-task',

    // Project operations
    PROJECT_CREATE: 'tasks:project-create',
    PROJECT_GET: 'tasks:project-get',
    PROJECT_UPDATE: 'tasks:project-update',
    PROJECT_DELETE: 'tasks:project-delete',
    PROJECT_LIST: 'tasks:project-list',
    PROJECT_ARCHIVE: 'tasks:project-archive',
    PROJECT_REORDER: 'tasks:project-reorder',
    PROJECT_LINK_ITEM: 'tasks:project-link-item',
    PROJECT_UNLINK_ITEM: 'tasks:project-unlink-item',
    PROJECT_LIST_LINKS: 'tasks:project-list-links',
    PROJECT_LIST_CONTENTS: 'tasks:project-list-contents',
    PROJECT_SET_LINK_PINNED: 'tasks:project-set-link-pinned',
    PROJECT_CAPTURE_URL: 'tasks:project-capture-url',
    PROJECT_IMPORT_FILES: 'tasks:project-import-files',
    PROJECT_SET_HOME_NOTE: 'tasks:project-set-home-note',
    PROJECT_LIST_FOR_ITEM: 'tasks:project-list-for-item',

    // Status operations
    STATUS_CREATE: 'tasks:status-create',
    STATUS_UPDATE: 'tasks:status-update',
    STATUS_DELETE: 'tasks:status-delete',
    STATUS_REORDER: 'tasks:status-reorder',
    STATUS_LIST: 'tasks:status-list',

    // Tag operations
    GET_TAGS: 'tasks:get-tags',

    // Bulk operations
    BULK_COMPLETE: 'tasks:bulk-complete',
    BULK_DELETE: 'tasks:bulk-delete',
    BULK_MOVE: 'tasks:bulk-move',
    BULK_ARCHIVE: 'tasks:bulk-archive',

    // Stats and views
    GET_STATS: 'tasks:get-stats',
    GET_TODAY: 'tasks:get-today',
    GET_UPCOMING: 'tasks:get-upcoming',
    GET_OVERDUE: 'tasks:get-overdue',

    // Note linking
    GET_LINKED_TASKS: 'tasks:get-linked-tasks',

    // Activity log
    GET_ACTIVITY: 'tasks:get-activity'
  },
  events: {
    CREATED: 'tasks:created',
    UPDATED: 'tasks:updated',
    DELETED: 'tasks:deleted',
    COMPLETED: 'tasks:completed',
    MOVED: 'tasks:moved',
    PROJECT_CREATED: 'tasks:project-created',
    PROJECT_UPDATED: 'tasks:project-updated',
    PROJECT_DELETED: 'tasks:project-deleted'
  }
} as const

// ============================================================================
// Task Activity Channels
// ============================================================================

/**
 * Activity rows are append-only and written by the tasks domain, so there is no
 * renderer CRUD here — only the events the sync handler emits when a peer's row
 * lands, which the renderer's activity query listens for.
 */
export const TaskActivityChannels = {
  events: {
    CREATED: 'task-activity:created',
    DELETED: 'task-activity:deleted'
  }
} as const

// ============================================================================
// Saved Filters Channels
// ============================================================================

export const SavedFiltersChannels = {
  invoke: {
    LIST: 'saved-filters:list',
    CREATE: 'saved-filters:create',
    UPDATE: 'saved-filters:update',
    DELETE: 'saved-filters:delete',
    REORDER: 'saved-filters:reorder'
  },
  events: {
    CREATED: 'saved-filters:created',
    UPDATED: 'saved-filters:updated',
    DELETED: 'saved-filters:deleted'
  }
} as const

// ============================================================================
// Templates Channels
// ============================================================================

export const TemplatesChannels = {
  invoke: {
    /** List all templates */
    LIST: 'templates:list',
    /** Get a template by ID */
    GET: 'templates:get',
    /** Create a new template */
    CREATE: 'templates:create',
    /** Update an existing template */
    UPDATE: 'templates:update',
    /** Delete a template */
    DELETE: 'templates:delete',
    /** Duplicate a template */
    DUPLICATE: 'templates:duplicate'
  },
  events: {
    /** Template was created */
    CREATED: 'templates:created',
    /** Template was updated */
    UPDATED: 'templates:updated',
    /** Template was deleted */
    DELETED: 'templates:deleted'
  }
} as const

// ============================================================================
// Properties Channels (Unified for Notes & Journal)
// ============================================================================

export const PropertiesChannels = {
  invoke: {
    /** Get properties for any entity (note or journal) by ID */
    GET: 'properties:get',
    /** Set properties for any entity (note or journal) by ID */
    SET: 'properties:set',
    /** Set only the given keys (null removes one), leaving the entity's other properties */
    MERGE: 'properties:merge',
    /** Rename a property for a specific entity (note-only scope) */
    RENAME: 'properties:rename',
    /** Resolve relation property URIs to display data (title, existence) */
    RESOLVE_REFS: 'properties:resolveRefs'
  },
  events: {
    /** A vault-wide property definition arrived over sync (payload: `{ name }`) */
    DEFINITION_CHANGED: 'properties:definition-changed',
    /** A vault-wide property definition was deleted on a peer (payload: `{ name }`) */
    DEFINITION_DELETED: 'properties:definition-deleted'
  }
} as const

export type PropertiesInvokeChannel =
  (typeof PropertiesChannels.invoke)[keyof typeof PropertiesChannels.invoke]
export type PropertiesEventChannel =
  (typeof PropertiesChannels.events)[keyof typeof PropertiesChannels.events]

// ============================================================================
// Type Exports
// ============================================================================

export type VaultInvokeChannel = (typeof VaultChannels.invoke)[keyof typeof VaultChannels.invoke]
export type VaultEventChannel = (typeof VaultChannels.events)[keyof typeof VaultChannels.events]

export type { NotesInvokeChannel, NotesEventChannel } from './notes-channels.ts'

export type TasksInvokeChannel = (typeof TasksChannels.invoke)[keyof typeof TasksChannels.invoke]
export type TasksEventChannel = (typeof TasksChannels.events)[keyof typeof TasksChannels.events]

export type SavedFiltersInvokeChannel =
  (typeof SavedFiltersChannels.invoke)[keyof typeof SavedFiltersChannels.invoke]
export type SavedFiltersEventChannel =
  (typeof SavedFiltersChannels.events)[keyof typeof SavedFiltersChannels.events]

export type TemplatesInvokeChannel =
  (typeof TemplatesChannels.invoke)[keyof typeof TemplatesChannels.invoke]
export type TemplatesEventChannel =
  (typeof TemplatesChannels.events)[keyof typeof TemplatesChannels.events]

// ============================================================================
// Journal Channels
// ============================================================================

export const JournalChannels = {
  invoke: {
    // Entry CRUD
    /** Get a journal entry by date */
    GET_ENTRY: 'journal:getEntry',
    /** Create a new journal entry */
    CREATE_ENTRY: 'journal:createEntry',
    /** Update an existing journal entry */
    UPDATE_ENTRY: 'journal:updateEntry',
    /** Delete a journal entry */
    DELETE_ENTRY: 'journal:deleteEntry',

    // Calendar & Views
    /** Get heatmap data for a year */
    GET_HEATMAP: 'journal:getHeatmap',
    /** Get entries for a specific month */
    GET_MONTH_ENTRIES: 'journal:getMonthEntries',
    /** Get stats for all months in a year */
    GET_YEAR_STATS: 'journal:getYearStats',
    /** Get entries from other years on the same day */
    GET_SAME_DAY_ENTRIES: 'journal:getSameDayEntries',

    // Context
    /** Get tasks and events for a specific date */
    GET_DAY_CONTEXT: 'journal:getDayContext',

    // Tags
    /** Get all tags used in journal entries */
    GET_ALL_TAGS: 'journal:getAllTags',

    // Streak
    /** Get current and longest streak */
    GET_STREAK: 'journal:getStreak',

    // Charts
    /** Get entries' days and property values in a date range */
    GET_PROPERTY_ROWS: 'journal:getPropertyRows'
  },
  events: {
    /** Journal entry was created */
    ENTRY_CREATED: 'journal:entryCreated',
    /** Journal entry was updated */
    ENTRY_UPDATED: 'journal:entryUpdated',
    /** Journal entry was deleted */
    ENTRY_DELETED: 'journal:entryDeleted',
    /** External change detected to journal file */
    EXTERNAL_CHANGE: 'journal:externalChange'
  }
} as const

export type JournalInvokeChannel =
  (typeof JournalChannels.invoke)[keyof typeof JournalChannels.invoke]
export type JournalEventChannel =
  (typeof JournalChannels.events)[keyof typeof JournalChannels.events]

// ============================================================================
// Settings Channels
// ============================================================================

export const SettingsChannels = {
  invoke: {
    /** Get a setting by key */
    GET: 'settings:get',
    /** Set a setting value */
    SET: 'settings:set',
    /** Get journal settings */
    GET_JOURNAL_SETTINGS: 'settings:getJournalSettings',
    /** Set journal settings */
    SET_JOURNAL_SETTINGS: 'settings:setJournalSettings',
    /** Get the sidebar sections' sort modes */
    GET_SIDEBAR_SORT_MODES: 'settings:getSidebarSortModes',
    /** Set one sidebar section's sort mode */
    SET_SIDEBAR_SORT_MODE: 'settings:setSidebarSortMode',
    /** Get the user's custom callout types */
    GET_CALLOUT_TYPES: 'settings:getCalloutTypes',
    /** Replace the user's custom callout types */
    SET_CALLOUT_TYPES: 'settings:setCalloutTypes',
    /** Get the order the sidebar sections render in */
    GET_SIDEBAR_SECTION_ORDER: 'settings:getSidebarSectionOrder',
    /** Set the order the sidebar sections render in */
    SET_SIDEBAR_SECTION_ORDER: 'settings:setSidebarSectionOrder',
    /** Get the order the app rail's page icons render in */
    GET_SIDEBAR_RAIL_ORDER: 'settings:getSidebarRailOrder',
    /** Set the order the app rail's page icons render in */
    SET_SIDEBAR_RAIL_ORDER: 'settings:setSidebarRailOrder',
    /** Get whether the sidebar's top nav block is collapsed */
    GET_SIDEBAR_NAV_COLLAPSED: 'settings:getSidebarNavCollapsed',
    /** Set whether the sidebar's top nav block is collapsed */
    SET_SIDEBAR_NAV_COLLAPSED: 'settings:setSidebarNavCollapsed',
    /** Get whether the Collections tree lists a folder's notes before its subfolders */
    GET_SIDEBAR_NOTES_FIRST: 'settings:getSidebarNotesFirst',
    /** Set whether the Collections tree lists a folder's notes before its subfolders */
    SET_SIDEBAR_NOTES_FIRST: 'settings:setSidebarNotesFirst',
    /** Get whether the Collections tree shows non-markdown vault files */
    GET_SIDEBAR_SHOW_FILES: 'settings:getSidebarShowFiles',
    /** Set whether the Collections tree shows non-markdown vault files */
    SET_SIDEBAR_SHOW_FILES: 'settings:setSidebarShowFiles',
    /** Get AI settings (enabled flag) */
    GET_AI_SETTINGS: 'settings:getAISettings',
    /** Set AI settings */
    SET_AI_SETTINGS: 'settings:setAISettings',
    /** Get voice transcription provider settings */
    GET_VOICE_TRANSCRIPTION_SETTINGS: 'settings:getVoiceTranscriptionSettings',
    /** Set voice transcription provider settings */
    SET_VOICE_TRANSCRIPTION_SETTINGS: 'settings:setVoiceTranscriptionSettings',
    /** Get local voice model status */
    GET_VOICE_MODEL_STATUS: 'settings:getVoiceModelStatus',
    /** Download local voice model */
    DOWNLOAD_VOICE_MODEL: 'settings:downloadVoiceModel',
    /** Check whether the selected voice provider is ready */
    GET_VOICE_RECORDING_READINESS: 'settings:getVoiceRecordingReadiness',
    /** Open the OS microphone privacy settings pane */
    OPEN_OS_MICROPHONE_SETTINGS: 'settings:openOsMicrophoneSettings',
    /** Check whether an OpenAI BYOK secret exists for voice transcription */
    GET_VOICE_TRANSCRIPTION_OPENAI_KEY_STATUS: 'settings:getVoiceTranscriptionOpenAIKeyStatus',
    /** Store or clear the OpenAI BYOK secret for voice transcription */
    SET_VOICE_TRANSCRIPTION_OPENAI_KEY: 'settings:setVoiceTranscriptionOpenAIKey',
    /** Get AI model status (loaded, loading, error, etc.) */
    GET_AI_MODEL_STATUS: 'settings:getAIModelStatus',
    /** Load AI embedding model */
    LOAD_AI_MODEL: 'settings:loadAIModel',
    /** Trigger re-indexing of note embeddings */
    REINDEX_EMBEDDINGS: 'settings:reindexEmbeddings',
    /** Get tab settings (preview mode, etc.) */
    GET_TAB_SETTINGS: 'settings:getTabSettings',
    /** Set tab settings */
    SET_TAB_SETTINGS: 'settings:setTabSettings',
    /** Get note editor settings (toolbar mode, etc.) */
    GET_NOTE_EDITOR_SETTINGS: 'settings:getNoteEditorSettings',
    /** Set note editor settings */
    SET_NOTE_EDITOR_SETTINGS: 'settings:setNoteEditorSettings',

    // --- Settings System: new group channels ---

    /** Get general appearance settings (theme, font, accent) */
    GET_GENERAL_SETTINGS: 'settings:getGeneralSettings',
    /** Update general appearance settings (partial merge) */
    SET_GENERAL_SETTINGS: 'settings:setGeneralSettings',
    /** Get editor settings (width, spellcheck, autosave) */
    GET_EDITOR_SETTINGS: 'settings:getEditorSettings',
    /** Update editor settings (partial merge) */
    SET_EDITOR_SETTINGS: 'settings:setEditorSettings',
    /** Get task preference settings */
    GET_TASK_SETTINGS: 'settings:getTaskSettings',
    /** Update task preference settings (partial merge) */
    SET_TASK_SETTINGS: 'settings:setTaskSettings',
    /** Get keyboard shortcut overrides */
    GET_KEYBOARD_SETTINGS: 'settings:getKeyboardSettings',
    /** Update keyboard shortcut overrides (partial merge) */
    SET_KEYBOARD_SETTINGS: 'settings:setKeyboardSettings',
    /** Reset all keyboard shortcuts to defaults */
    RESET_KEYBOARD_SETTINGS: 'settings:resetKeyboardSettings',
    /** Get sync toggle settings */
    GET_SYNC_SETTINGS: 'settings:getSyncSettings',
    /** Update sync toggle settings */
    SET_SYNC_SETTINGS: 'settings:setSyncSettings',
    /** Get backup configuration */
    GET_BACKUP_SETTINGS: 'settings:getBackupSettings',
    /** Update backup configuration */
    SET_BACKUP_SETTINGS: 'settings:setBackupSettings',
    /** M2: get Google Calendar defaults (target calendar, onboarding flag, promote-dialog flag) */
    GET_CALENDAR_GOOGLE_SETTINGS: 'settings:getCalendarGoogleSettings',
    /** M2: update Google Calendar defaults (partial merge) */
    SET_CALENDAR_GOOGLE_SETTINGS: 'settings:setCalendarGoogleSettings',
    /** #1394: read one provider's `calendar.<providerId>` settings group */
    GET_CALENDAR_PROVIDER_SETTINGS: 'settings:getCalendarProviderSettings',
    /** #1394: merge updates into one provider's settings group */
    SET_CALENDAR_PROVIDER_SETTINGS: 'settings:setCalendarProviderSettings',
    /** Get calendar preferences (day panel dot source + click behavior) */
    GET_CALENDAR_SETTINGS: 'settings:getCalendarSettings',
    /** Update calendar preferences (partial merge) */
    SET_CALENDAR_SETTINGS: 'settings:setCalendarSettings',
    /** Get feature module toggles (home/inbox/journal/tasks/calendar/graph) */
    GET_FEATURES_SETTINGS: 'settings:getFeaturesSettings',
    /** Update feature module toggles (partial merge) */
    SET_FEATURES_SETTINGS: 'settings:setFeaturesSettings',
    /** Get inbox settings (daily review reminder) */
    GET_INBOX_SETTINGS: 'settings:getInboxSettings',
    /** Update inbox settings (partial merge) */
    SET_INBOX_SETTINGS: 'settings:setInboxSettings',
    /** Get reminder notification settings (enabled toggle + repeat interval) */
    GET_REMINDER_SETTINGS: 'settings:getReminderSettings',
    /** Update reminder notification settings (partial merge) */
    SET_REMINDER_SETTINGS: 'settings:setReminderSettings',
    /** Fire a test reminder notification now, to verify OS delivery/permission */
    SEND_TEST_REMINDER_NOTIFICATION: 'settings:sendTestReminderNotification',
    /** Get sticky preferences (default kind, tuck edge) */
    GET_STICKY_SETTINGS: 'settings:getStickySettings',
    /** Update sticky preferences (partial merge) */
    SET_STICKY_SETTINGS: 'settings:setStickySettings',
    /** Fire the daily-review notification now, to verify OS delivery/permission */
    SEND_TEST_INBOX_REVIEW_NOTIFICATION: 'settings:sendTestInboxReviewNotification',
    /** Store API key in OS keychain (never in DB) */
    SET_API_KEY: 'settings:setApiKey',
    /** Test API provider connection */
    TEST_API_CONNECTION: 'settings:testApiConnection',
    /** Get saved multi-tag searches */
    GET_TAG_SEARCHES: 'settings:getTagSearches',
    /** Replace the saved multi-tag search list */
    SET_TAG_SEARCHES: 'settings:setTagSearches',
    /** Get graph view settings */
    GET_GRAPH_SETTINGS: 'settings:getGraphSettings',
    /** Update graph view settings */
    SET_GRAPH_SETTINGS: 'settings:setGraphSettings',
    /** Get saved graph views and the last-used graph view state */
    GET_GRAPH_VIEWS: 'settings:getGraphViews',
    /** Patch saved graph views and/or the last-used graph view state */
    SET_GRAPH_VIEWS: 'settings:setGraphViews',
    /** Reset all settings to defaults */
    RESET_ALL: 'settings:resetAll',
    /** Trigger manual sync */
    TRIGGER_SYNC: 'settings:triggerSync',
    /** Register (or unregister) the OS-level global capture shortcut */
    REGISTER_GLOBAL_CAPTURE: 'settings:registerGlobalCapture',
    /** Register a global capture binding, then save it only if the OS accepted it */
    SET_GLOBAL_CAPTURE: 'settings:setGlobalCapture',
    /** Register (or release) the OS-level shortcut that opens the sticky */
    REGISTER_STICKY_SHORTCUT: 'settings:registerStickyShortcut',
    /** Register a sticky shortcut binding, then save it only if the OS accepted it */
    SET_STICKY_SHORTCUT: 'settings:setStickyShortcut',
    /** Get status for the terminal `memrynote` command shim */
    GET_TERMINAL_COMMAND_STATUS: 'settings:getTerminalCommandStatus',
    /** Install the terminal `memrynote` command shim */
    INSTALL_TERMINAL_COMMAND: 'settings:installTerminalCommand',
    /** Uninstall the terminal `memrynote` command shim */
    UNINSTALL_TERMINAL_COMMAND: 'settings:uninstallTerminalCommand',
    /** Set the default vault used by terminal `memrynote` commands */
    SET_TERMINAL_COMMAND_DEFAULT_VAULT: 'settings:setTerminalCommandDefaultVault'
  },
  sync: {
    /** Get the saved startup theme synchronously for first-paint bootstrap */
    GET_STARTUP_THEME: 'settings:getStartupThemeSync'
  },
  events: {
    /** Settings changed */
    CHANGED: 'settings:changed',
    /** Embedding indexing progress */
    EMBEDDING_PROGRESS: 'settings:embeddingProgress',
    /** Local voice model download/load progress */
    VOICE_MODEL_PROGRESS: 'settings:voiceModelProgress',
    /** Open the settings modal to a specific section */
    OPEN_SECTION: 'settings:openSection'
  }
} as const

export type SettingsInvokeChannel =
  (typeof SettingsChannels.invoke)[keyof typeof SettingsChannels.invoke]
export type SettingsSyncChannel = (typeof SettingsChannels.sync)[keyof typeof SettingsChannels.sync]
export type SettingsEventChannel =
  (typeof SettingsChannels.events)[keyof typeof SettingsChannels.events]

// ============================================================================
// Account Channels
// ============================================================================

export const AccountChannels = {
  invoke: {
    /** Get account info (email, provider, storage usage) */
    GET_INFO: 'account:getInfo',
    /** Sign out and clear local synced data */
    SIGN_OUT: 'account:signOut',
    /** Start a signed Paddle checkout from the desktop app */
    START_CHECKOUT: 'account:startCheckout',
    /** Get current billing status */
    GET_BILLING_STATUS: 'account:getBillingStatus',
    /** Reconcile Paddle transaction and refresh billing status */
    REFRESH_BILLING_STATUS: 'account:refreshBillingStatus',
    /** Open Paddle customer portal */
    OPEN_BILLING_PORTAL: 'account:openBillingPortal',
    /** Price a plan/cadence switch on the existing subscription (no charge) */
    PREVIEW_PLAN_CHANGE: 'account:previewPlanChange',
    /** Switch the existing subscription's plan/cadence, prorated by Paddle */
    CHANGE_PLAN: 'account:changePlan'
  }
} as const

/** Plan preselection for the checkout page; without it the page uses its own default. */
export interface StartCheckoutInput {
  plan: 'plus' | 'pro' | 'believer'
  cadence: 'monthly' | 'annual' | 'lifetime'
}

export type AccountInvokeChannel =
  (typeof AccountChannels.invoke)[keyof typeof AccountChannels.invoke]

// ============================================================================
// Feedback Channels
// ============================================================================

export const FeedbackChannels = {
  invoke: {
    /** Submit beta feedback (anonymous-friendly; emailed to the team) */
    SUBMIT: 'feedback:submit'
  }
} as const

export type FeedbackInvokeChannel =
  (typeof FeedbackChannels.invoke)[keyof typeof FeedbackChannels.invoke]

// ============================================================================
// iPhone Beta Channels
// ============================================================================

export const IosBetaChannels = {
  invoke: {
    /** Ask for the iPhone TestFlight invite (anonymous-friendly) */
    JOIN: 'iosBeta:join'
  }
} as const

export type IosBetaInvokeChannel =
  (typeof IosBetaChannels.invoke)[keyof typeof IosBetaChannels.invoke]

// ============================================================================
// Data Management Channels
// ============================================================================

export const DataChannels = {
  invoke: {
    /** Get current vault file path */
    GET_VAULT_LOCATION: 'data:getVaultLocation',
    /** Move vault to a new location (atomic with rollback) */
    CHANGE_VAULT_LOCATION: 'data:changeVaultLocation',
    /** Export all data to portable format */
    EXPORT: 'data:export',
    /** Import data from external format */
    IMPORT: 'data:import',
    /** Clear application cache */
    CLEAR_CACHE: 'data:clearCache',
    /** Rebuild search index */
    REBUILD_INDEX: 'data:rebuildIndex',
    /** Get backup history (list of backup files) */
    GET_BACKUP_HISTORY: 'data:getBackupHistory',
    /** Trigger a manual backup */
    TRIGGER_BACKUP: 'data:triggerBackup'
  },
  events: {
    /** Vault move progress */
    VAULT_CHANGE_PROGRESS: 'data:vaultChangeProgress',
    /** Data export progress */
    EXPORT_PROGRESS: 'data:exportProgress',
    /** Data import progress */
    IMPORT_PROGRESS: 'data:importProgress'
  }
} as const

export type DataInvokeChannel = (typeof DataChannels.invoke)[keyof typeof DataChannels.invoke]
export type DataEventChannel = (typeof DataChannels.events)[keyof typeof DataChannels.events]

// ============================================================================
// Home Pages Channels
// ============================================================================

export const HomePagesChannels = {
  invoke: {
    LIST: 'home-pages:list',
    GET: 'home-pages:get',
    CREATE: 'home-pages:create',
    UPDATE: 'home-pages:update',
    DELETE: 'home-pages:delete',
    REORDER: 'home-pages:reorder',
    SET_COVER: 'home-pages:set-cover',
    SET_COVER_FRAMING: 'home-pages:set-cover-framing',
    REMOVE_COVER: 'home-pages:remove-cover',
    /** Fetch a synced cover whose bytes are not on this device yet. */
    MATERIALIZE_COVER: 'home-pages:materialize-cover'
  },
  events: {
    /** A board arrived from a peer, or was created locally */
    CREATED: 'home-pages:created',
    /** A board's name/icon/position/widgets changed */
    UPDATED: 'home-pages:updated',
    /** A board was deleted */
    DELETED: 'home-pages:deleted'
  }
} as const

export type HomePagesInvokeChannel =
  (typeof HomePagesChannels.invoke)[keyof typeof HomePagesChannels.invoke]
export type HomePagesEventChannel =
  (typeof HomePagesChannels.events)[keyof typeof HomePagesChannels.events]

// ============================================================================
// Bookmarks Channels
// ============================================================================

export const BookmarksChannels = {
  invoke: {
    /** Create a new bookmark */
    CREATE: 'bookmarks:create',
    /** Delete a bookmark by ID */
    DELETE: 'bookmarks:delete',
    /** Get a bookmark by ID */
    GET: 'bookmarks:get',
    /** List bookmarks with optional filters */
    LIST: 'bookmarks:list',
    /** Check if an item is bookmarked */
    IS_BOOKMARKED: 'bookmarks:is-bookmarked',
    /** Toggle bookmark status (create or delete) */
    TOGGLE: 'bookmarks:toggle',
    /** Reorder bookmarks */
    REORDER: 'bookmarks:reorder',
    /** List bookmarks by item type */
    LIST_BY_TYPE: 'bookmarks:list-by-type',
    /** Get bookmark for a specific item */
    GET_BY_ITEM: 'bookmarks:get-by-item',
    /** Delete multiple bookmarks */
    BULK_DELETE: 'bookmarks:bulk-delete',
    /** Create multiple bookmarks */
    BULK_CREATE: 'bookmarks:bulk-create'
  },
  events: {
    /** Bookmark was created */
    CREATED: 'bookmarks:created',
    /** Bookmark was updated (e.g. position merged from another device) */
    UPDATED: 'bookmarks:updated',
    /** Bookmark was deleted */
    DELETED: 'bookmarks:deleted',
    /** Bookmarks were reordered */
    REORDERED: 'bookmarks:reordered'
  }
} as const

export type BookmarksInvokeChannel =
  (typeof BookmarksChannels.invoke)[keyof typeof BookmarksChannels.invoke]
export type BookmarksEventChannel =
  (typeof BookmarksChannels.events)[keyof typeof BookmarksChannels.events]

// ============================================================================
// Recents Channels
// ============================================================================

export const RecentsChannels = {
  invoke: {
    /** Record that an item was opened (upsert by item, bumps the timestamp) */
    RECORD: 'recents:record',
    /** List recently opened items, newest first, resolved against the note cache */
    LIST: 'recents:list'
  }
} as const

export type RecentsInvokeChannel =
  (typeof RecentsChannels.invoke)[keyof typeof RecentsChannels.invoke]

// ============================================================================
// Inbox Channels
// ============================================================================
// InboxChannels lives in ./inbox-channels.ts (extracted to stay under the
// 800-line ceiling). Re-exported here so existing imports keep working.

export { InboxChannels } from './inbox-channels.ts'
export type { InboxInvokeChannel, InboxEventChannel } from './inbox-channels.ts'

// ============================================================================
// Calendar Channels
// ============================================================================

export const CalendarChannels = {
  invoke: {
    CREATE_EVENT: 'calendar:create-event',
    GET_EVENT: 'calendar:get-event',
    UPDATE_EVENT: 'calendar:update-event',
    DELETE_EVENT: 'calendar:delete-event',
    /** #7731: edit one occurrence, it and the following ones, or a whole repeating event */
    UPDATE_EVENT_OCCURRENCE: 'calendar:update-event-occurrence',
    /** #7731: delete one occurrence, it and the following ones, or a whole repeating event */
    DELETE_EVENT_OCCURRENCE: 'calendar:delete-event-occurrence',
    /** #7731: which edit scopes a repeating event allows */
    GET_EVENT_SERIES_SCOPES: 'calendar:get-event-series-scopes',
    LIST_EVENTS: 'calendar:list-events',
    /** #869: title search across every event, for the canvas Add-card picker */
    SEARCH_EVENTS: 'calendar:search-events',
    GET_RANGE: 'calendar:get-range',
    LIST_SOURCES: 'calendar:list-sources',
    UPDATE_SOURCE_SELECTION: 'calendar:update-source-selection',
    GET_PROVIDER_STATUS: 'calendar:get-provider-status',
    CONNECT_PROVIDER: 'calendar:connect-provider',
    DISCONNECT_PROVIDER: 'calendar:disconnect-provider',
    REFRESH_PROVIDER: 'calendar:refresh-provider',
    /** M2: copy an external Google event into an editable Memry event */
    PROMOTE_EXTERNAL_EVENT: 'calendar:promote-external-event',
    /** #1392: every provider this platform offers, with its capabilities */
    LIST_PROVIDERS: 'calendar:list-providers',
    /** #1392: a provider's writable calendars for target/default selection */
    LIST_PROVIDER_CALENDARS: 'calendar:list-provider-calendars',
    /** #1392: persist a provider calendar as the default write target */
    SET_DEFAULT_PROVIDER_CALENDAR: 'calendar:set-default-provider-calendar',
    /** #1392: re-run sync for one calendar source of any provider */
    RETRY_SOURCE_SYNC: 'calendar:retry-source-sync',
    /** #1401: run a provider's discovery with a connection, saving nothing */
    DISCOVER_PROVIDER_CALENDARS: 'calendar:discover-provider-calendars',
    /** #1396: devices too old to share an account with a second writable provider */
    CHECK_PROVIDER_WRITER_COMPAT: 'calendar:check-provider-writer-compat',
    /** #2374: open System Settings → Privacy & Security → Calendars (macOS only) */
    OPEN_OS_CALENDAR_SETTINGS: 'calendar:open-os-calendar-settings',
    /** #2374: one mirrored external event with attendees, reminders and join link */
    GET_EXTERNAL_EVENT: 'calendar:get-external-event',
    /** Notes whose relation properties link to one event, native or mirrored */
    LIST_LINKED_NOTES: 'calendar:list-linked-notes',
    /** Dismiss an active calendar event alert (stops repeats & clears OS banner) */
    DISMISS_EVENT_ALERT: 'calendar:dismiss-event-alert',
    /** Snooze an active calendar event alert until a future ISO timestamp */
    SNOOZE_EVENT_ALERT: 'calendar:snooze-event-alert',
    // ------------------------------------------------------------------------
    // Compatibility surface: the provider-specific channels below are kept as
    // permanent aliases of the generic ones above (#1392). During a partial
    // update an older renderer can talk to a newer main process, so removing
    // or changing any of them breaks the app in that window. Never delete them.
    // ------------------------------------------------------------------------
    /** M2: list the user's Google calendars for target/default selection */
    LIST_GOOGLE_CALENDARS: 'calendar:list-google-calendars',
    /** M2: persist the onboarding choice for default target Google calendar */
    SET_DEFAULT_GOOGLE_CALENDAR: 'calendar:set-default-google-calendar',
    /** M6: re-run sync for a single calendar source (Retry button on sync-health UI) */
    RETRY_GOOGLE_CALENDAR_SOURCE_SYNC: 'calendar:retry-google-source-sync',
    /** #1207: subscribe to a read-only calendar feed by URL (ICS / webcal) */
    SUBSCRIBE_ICS_CALENDAR: 'calendar:subscribe-ics',
    UNSUBSCRIBE_ICS_CALENDAR: 'calendar:unsubscribe-ics',
    REFRESH_ICS_CALENDAR: 'calendar:refresh-ics',
    /** #1398: rename or recolour a subscribed calendar */
    UPDATE_ICS_CALENDAR: 'calendar:update-ics'
  },
  events: {
    CHANGED: 'calendar:changed',
    WRITE_FAILED: 'calendar:write-failed',
    EVENT_ALERT_DUE: 'calendar:event-alert-due',
    EVENT_ALERT_CLICKED: 'calendar:event-alert-clicked'
  }
} as const

export type CalendarInvokeChannel =
  (typeof CalendarChannels.invoke)[keyof typeof CalendarChannels.invoke]
export type CalendarEventChannel =
  (typeof CalendarChannels.events)[keyof typeof CalendarChannels.events]

// ============================================================================
// Canvas Channels (spatial canvas — gated by the spatialCanvas flag)
// ============================================================================

export const CanvasChannels = {
  invoke: {
    CREATE: 'canvas:create',
    GET: 'canvas:get',
    UPDATE: 'canvas:update',
    DELETE: 'canvas:delete',
    LIST: 'canvas:list',
    /** Copy scene + canvas_assets rows into a new canvas in the same folder. */
    DUPLICATE: 'canvas:duplicate',
    /**
     * Bring back a board deleted with its note (#6668), as a new canvas owned
     * by the note put back from the Trash.
     */
    RESTORE_DELETED: 'canvas:restore-deleted',
    /** Mirrors notes:reveal-in-finder, canvas-id scoped. */
    REVEAL_IN_FINDER: 'canvas:reveal-in-finder',
    /** Mirrors notes:open-external, canvas-id scoped. */
    OPEN_EXTERNAL: 'canvas:open-external',
    UPLOAD_ASSET: 'canvas:upload-asset',
    /**
     * Cheap "can this device externalize scene images right now?" gate the
     * renderer asks BEFORE it decodes and ships image bytes. False while the
     * session has no access token or sync is not running — a normal
     * signed-out/offline state, not an error.
     */
    CAN_UPLOAD_ASSET: 'canvas:can-upload-asset',
    GET_ASSET: 'canvas:get-asset',
    LIST_ASSETS: 'canvas:list-assets',
    /** Excalidraw library (shapes panel) — vault-global, not per canvas. */
    LIBRARY_LIST: 'canvas:library-list',
    LIBRARY_SAVE: 'canvas:library-save',
    /**
     * The renderer reports which canvas its editor has mounted, so an agent
     * write can be routed to that live Excalidraw instance instead of a
     * headless read-modify-write that the next autosave would overwrite.
     */
    LIVE_OPENED: 'canvas:live-opened',
    LIVE_CLOSED: 'canvas:live-closed'
  },
  events: {
    CREATED: 'canvas:created',
    UPDATED: 'canvas:updated',
    DELETED: 'canvas:deleted',
    TOO_LARGE: 'canvas:too-large'
  }
} as const

export type CanvasInvokeChannel = (typeof CanvasChannels.invoke)[keyof typeof CanvasChannels.invoke]
export type CanvasEventChannel = (typeof CanvasChannels.events)[keyof typeof CanvasChannels.events]

// ============================================================================
// Canvas Folder Channels (directories under <vault>/canvases)
// ============================================================================

export const CanvasFolderChannels = {
  invoke: {
    LIST: 'canvasFolder:list',
    CREATE: 'canvasFolder:create',
    RENAME: 'canvasFolder:rename',
    MOVE: 'canvasFolder:move',
    DELETE: 'canvasFolder:delete',
    SET_ICON: 'canvasFolder:set-icon'
  },
  events: {
    CREATED: 'canvasFolder:created',
    UPDATED: 'canvasFolder:updated',
    DELETED: 'canvasFolder:deleted'
  }
} as const

export type CanvasFolderInvokeChannel =
  (typeof CanvasFolderChannels.invoke)[keyof typeof CanvasFolderChannels.invoke]
export type CanvasFolderEventChannel =
  (typeof CanvasFolderChannels.events)[keyof typeof CanvasFolderChannels.events]

// ============================================================================
// Reminder Channels
// ============================================================================

export const ReminderChannels = {
  invoke: {
    /** Create a new reminder */
    CREATE: 'reminder:create',
    /** Update an existing reminder */
    UPDATE: 'reminder:update',
    /** Delete a reminder */
    DELETE: 'reminder:delete',
    /** Get a reminder by ID */
    GET: 'reminder:get',
    /** List reminders with filters */
    LIST: 'reminder:list',
    /** Get upcoming reminders */
    GET_UPCOMING: 'reminder:get-upcoming',
    /** Get due reminders */
    GET_DUE: 'reminder:get-due',
    /** Get reminders for a specific target */
    GET_FOR_TARGET: 'reminder:get-for-target',
    /** Dismiss a reminder */
    DISMISS: 'reminder:dismiss',
    /** Snooze a reminder */
    SNOOZE: 'reminder:snooze',
    /** Bulk dismiss reminders */
    BULK_DISMISS: 'reminder:bulk-dismiss',
    /** Count pending reminders */
    COUNT_PENDING: 'reminder:count-pending'
  },
  events: {
    /** Reminder was created */
    CREATED: 'reminder:created',
    /** Reminder was updated */
    UPDATED: 'reminder:updated',
    /** Reminder was deleted */
    DELETED: 'reminder:deleted',
    /** Reminder became due */
    DUE: 'reminder:due',
    /** Reminder was dismissed */
    DISMISSED: 'reminder:dismissed',
    /** Reminder was snoozed */
    SNOOZED: 'reminder:snoozed',
    /** Desktop notification was clicked - navigate to reminder target */
    CLICKED: 'reminder:clicked'
  }
} as const

export type ReminderInvokeChannel =
  (typeof ReminderChannels.invoke)[keyof typeof ReminderChannels.invoke]
export type ReminderEventChannel =
  (typeof ReminderChannels.events)[keyof typeof ReminderChannels.events]

// ============================================================================
// Search Channels
// ============================================================================

export const SearchChannels = {
  invoke: {
    /** Full cross-type search with filters */
    QUERY: 'search:query',
    /** Fast search for command palette (limited results, no filters) */
    QUICK: 'search:quick',
    /** Get aggregate counts for all indexed content */
    GET_STATS: 'search:get-stats',
    /** Trigger full index rebuild (all types) */
    REBUILD_INDEX: 'search:rebuild-index',
    /** Get search reasons (visited items) */
    GET_REASONS: 'search:get-reasons',
    /** Add a search reason (item visited from search) */
    ADD_REASON: 'search:add-reason',
    /** Clear all search reasons */
    CLEAR_REASONS: 'search:clear-reasons',
    /** Get all tags across all content types */
    GET_ALL_TAGS: 'search:get-all-tags'
  },
  events: {
    /** Index rebuild has started */
    INDEX_REBUILD_STARTED: 'search:index-rebuild-started',
    /** Index rebuild progress update */
    INDEX_REBUILD_PROGRESS: 'search:index-rebuild-progress',
    /** Index rebuild completed successfully */
    INDEX_REBUILD_COMPLETED: 'search:index-rebuild-completed',
    /** Index corruption detected */
    INDEX_CORRUPT: 'search:index-corrupt'
  }
} as const

export type SearchInvokeChannel = (typeof SearchChannels.invoke)[keyof typeof SearchChannels.invoke]
export type SearchEventChannel = (typeof SearchChannels.events)[keyof typeof SearchChannels.events]

// ============================================================================
// Portal Channels (live windows onto another note or block)
// ============================================================================

export const PortalChannels = {
  invoke: {
    /** Which notes show a note or one of its blocks through a portal */
    GET_USAGE: 'portals:get-usage',
    /** Give a source block its ` ^anchor` (idempotent) so a portal can address it */
    STAMP_ANCHOR: 'portals:stamp-anchor',
    /** Run a search portal's query and return matching blocks */
    SEARCH: 'portals:search'
  },
  events: {
    /** Portal usage of these source notes changed */
    USAGE_CHANGED: 'portals:usage-changed'
  }
} as const

export type PortalInvokeChannel = (typeof PortalChannels.invoke)[keyof typeof PortalChannels.invoke]
export type PortalEventChannel = (typeof PortalChannels.events)[keyof typeof PortalChannels.events]

// ============================================================================
// Folder View Channels (Bases-like database view)
// ============================================================================

export const FolderViewChannels = {
  invoke: {
    /** Get folder view configuration (reads .folder.md) */
    GET_CONFIG: 'folder-view:get-config',
    /** Set/update folder view configuration (writes .folder.md) */
    SET_CONFIG: 'folder-view:set-config',
    /** Get all views for a folder */
    GET_VIEWS: 'folder-view:get-views',
    /** Add or update a single view */
    SET_VIEW: 'folder-view:set-view',
    /** Delete a view by name */
    DELETE_VIEW: 'folder-view:delete-view',
    /** List notes in folder with property values */
    LIST_WITH_PROPERTIES: 'folder-view:list-with-properties',
    /** Get available properties for column selector */
    GET_AVAILABLE_PROPERTIES: 'folder-view:get-available-properties',
    /** Get AI-powered folder suggestions for moving a note (T134) */
    GET_FOLDER_SUGGESTIONS: 'folder-view:get-folder-suggestions',
    /** Check if a folder exists (T115) */
    FOLDER_EXISTS: 'folder-view:folder-exists'
  },
  events: {
    /** Folder view config was updated (external file change) */
    CONFIG_UPDATED: 'folder-view:config-updated'
  }
} as const

export type FolderViewInvokeChannel =
  (typeof FolderViewChannels.invoke)[keyof typeof FolderViewChannels.invoke]
export type FolderViewEventChannel =
  (typeof FolderViewChannels.events)[keyof typeof FolderViewChannels.events]

// ============================================================================
// Graph Channels
// ============================================================================

export const GraphChannels = {
  invoke: {
    /** Get full graph data (all nodes + edges) */
    GET_GRAPH_DATA: 'graph:get-graph-data',
    /** Get local graph around a specific note */
    GET_LOCAL_GRAPH: 'graph:get-local-graph',
    /** Saved node positions for one graph view, or null */
    GET_LAYOUT: 'graph:get-layout',
    /** Replace the saved node positions for one graph view */
    SAVE_LAYOUT: 'graph:save-layout',
    /** Forget the saved node positions for one graph view */
    CLEAR_LAYOUT: 'graph:clear-layout'
  }
} as const

export type GraphInvokeChannel = (typeof GraphChannels.invoke)[keyof typeof GraphChannels.invoke]

export const LocaleChannels = {
  Get: 'locale:get',
  /**
   * Synchronous startup read, for first-paint bootstrap in the preload. Same
   * shape as SettingsChannels.sync.GET_STARTUP_THEME: a `sendSync` the preload
   * only reaches on a launch with no cached locale, so the renderer never has
   * to await an IPC round-trip before it knows which language to load.
   */
  GetStartupSync: 'locale:getStartupSync',
  Set: 'locale:set',
  List: 'locale:list',
  Changed: 'locale:changed'
} as const

// ============================================================================
// Custom Icons Channels
// ============================================================================

export const CustomIconsChannels = {
  invoke: {
    /** List every custom icon in the open vault */
    LIST: 'custom-icons:list',
    /** Store an uploaded image as a custom icon */
    ADD: 'custom-icons:add',
    /** Download an image from a URL and store it as a custom icon */
    ADD_FROM_URL: 'custom-icons:add-from-url',
    /** Change a custom icon's display name */
    RENAME: 'custom-icons:rename',
    /** Remove a custom icon and its file */
    DELETE: 'custom-icons:delete'
  },
  events: {
    /** The custom icon library changed (locally or from a peer) */
    UPDATED: 'custom-icons:updated'
  }
} as const

export type CustomIconsInvokeChannel =
  (typeof CustomIconsChannels.invoke)[keyof typeof CustomIconsChannels.invoke]
export type CustomIconsEventChannel =
  (typeof CustomIconsChannels.events)[keyof typeof CustomIconsChannels.events]

// ============================================================================
// Vault Locks Channels
// ============================================================================

export const VaultLocksChannels = {
  invoke: {
    /** Every locked note id and folder path in the open vault */
    LIST: 'vault-locks:list',
    /** Lock or unlock one note or folder */
    SET: 'vault-locks:set'
  },
  events: {
    /** The set of locked notes and folders changed (locally or from a peer) */
    CHANGED: 'vault-locks:changed',
    /** A locked file changed outside the app and the locked text was written back */
    EXTERNAL_EDIT_RESTORED: 'vault-locks:external-edit-restored'
  }
} as const

export type VaultLocksInvokeChannel =
  (typeof VaultLocksChannels.invoke)[keyof typeof VaultLocksChannels.invoke]
export type VaultLocksEventChannel =
  (typeof VaultLocksChannels.events)[keyof typeof VaultLocksChannels.events]

// ============================================================================
// Sticky Channels
// ============================================================================

export const StickyChannels = {
  invoke: {
    /** Every unsent draft, newest first */
    LIST_DRAFTS: 'sticky:list-drafts',
    /** Create or update one draft */
    SAVE_DRAFT: 'sticky:save-draft',
    /** Delete one draft */
    DELETE_DRAFT: 'sticky:delete-draft',
    /** Send text to a note, a task, or today's journal entry */
    SEND: 'sticky:send',
    /** Remove what a note or task send created and bring the draft back */
    UNDO_SEND: 'sticky:undo-send',
    /** Show what a send created in the main window */
    OPEN_TARGET: 'sticky:open-target',
    /** Which draft the sticky window opened on */
    GET_SESSION: 'sticky:get-session',
    /** Hide the sticky window; the edge tab shows when drafts remain */
    TUCK: 'sticky:tuck',
    /** Open the sticky window on a draft, or blank */
    UNFOLD: 'sticky:unfold',
    /** Grow or shrink the edge tab for the draft list */
    PEEK: 'sticky:peek',
    /** Fit the sticky window to its card */
    RESIZE: 'sticky:resize'
  },
  events: {
    /** The draft list changed (locally or from a peer) */
    DRAFTS_CHANGED: 'sticky:drafts-changed',
    /** Main window: show what a sticky send created */
    OPEN_TARGET_REQUESTED: 'sticky:open-target-requested'
  }
} as const

export type StickyInvokeChannel = (typeof StickyChannels.invoke)[keyof typeof StickyChannels.invoke]
export type StickyEventChannel = (typeof StickyChannels.events)[keyof typeof StickyChannels.events]

// ============================================================================
// Telemetry Channels
// ============================================================================

export const TelemetryChannels = {
  invoke: {
    /** Track a single telemetry event from the renderer */
    TRACK: 'telemetry:track',
    /** Force-flush the queued telemetry batch */
    FLUSH: 'telemetry:flush',
    /** Get the current telemetry settings (enabled flag) */
    GET_SETTINGS: 'telemetry:getSettings',
    /** Enable or disable telemetry collection */
    SET_ENABLED: 'telemetry:setEnabled',
    /** Enable or disable automatic diagnostic reports when an error screen is shown */
    SET_AUTO_SEND_DIAGNOSTICS: 'telemetry:setAutoSendDiagnostics'
  }
} as const

export type TelemetryInvokeChannel =
  (typeof TelemetryChannels.invoke)[keyof typeof TelemetryChannels.invoke]

// ============================================================================
// Diagnostics Channels
// ============================================================================

export const DiagnosticsChannels = {
  invoke: {
    /** Assemble a redacted incident report preview for the renderer to show the user */
    PREVIEW_REPORT: 'diagnostics:previewReport',
    /** Send a previously previewed incident report to the server */
    SEND_REPORT: 'diagnostics:sendReport'
  }
} as const

export type DiagnosticsInvokeChannel =
  (typeof DiagnosticsChannels.invoke)[keyof typeof DiagnosticsChannels.invoke]

// ============================================================================
// Unsplash Channels
// ============================================================================

export const UnsplashChannels = {
  invoke: {
    /** Search Unsplash for cover photos to hotlink in the picker */
    SEARCH: 'unsplash:search',
    /** Copy a chosen photo into the note's attachments folder */
    DOWNLOAD: 'unsplash:download'
  }
} as const

export type UnsplashInvokeChannel =
  (typeof UnsplashChannels.invoke)[keyof typeof UnsplashChannels.invoke]

// ============================================================================
// Writing Tools Channels
// ============================================================================

export const WritingToolsChannels = {
  invoke: {
    /** One-shot inline-AI request: alternatives, a style check, or trim cuts */
    GENERATE_ASSIST: 'ai:generateWritingAssist',
    /**
     * Sync. The note editor is about to show its own context menu, so main's
     * next `context-menu` event for this window forwards the spelling data
     * instead of popping the native editable-text menu.
     */
    CLAIM_EDITOR_CONTEXT_MENU: 'editor-context-menu:claim',
    /** Add a word to the session spellchecker dictionary */
    ADD_WORD_TO_DICTIONARY: 'spellcheck:addWord',
    /**
     * The editor menu's Paste: main runs the window's native paste, the same
     * command as Ctrl/Cmd+V, because the renderer's async clipboard API cannot
     * read files copied in Explorer or Finder (#7199).
     */
    PASTE: 'editor-context-menu:paste'
  },
  events: {
    /** The spelling data of a claimed `context-menu` event */
    EDITOR_CONTEXT_MENU: 'editor-context-menu:open'
  }
} as const

export type WritingToolsInvokeChannel =
  (typeof WritingToolsChannels.invoke)[keyof typeof WritingToolsChannels.invoke]

// ============================================================================
// OCR Languages Channels
// ============================================================================

export const OcrLanguagesChannels = {
  invoke: {
    /** The chosen OCR languages and where each one's data stands */
    GET: 'ocr-languages:get',
    /** Choose the OCR languages: download the added ones, delete the removed ones */
    SET: 'ocr-languages:set',
    /** Download the chosen languages whose download failed */
    RETRY: 'ocr-languages:retry'
  },
  events: {
    /** The choice or a language's download state changed */
    CHANGED: 'ocr-languages:changed'
  }
} as const

export type OcrLanguagesInvokeChannel =
  (typeof OcrLanguagesChannels.invoke)[keyof typeof OcrLanguagesChannels.invoke]
