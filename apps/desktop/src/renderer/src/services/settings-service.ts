import { SIDEBAR_SORT_DEFAULTS } from '@memry/contracts/sidebar-sort'
import type { SidebarSortMode, SidebarSortSurface } from '@memry/contracts/sidebar-sort'
import type { TabSettings } from '../contexts/tabs/types'
import type {
  BackupSettings,
  CalendarGoogleSettings,
  CalendarProviderSettings,
  CalendarSettings,
  EditorSettings,
  FeaturesSettings,
  GeneralSettings,
  GlobalCaptureResult,
  InboxSettings,
  KeyboardShortcuts,
  ReminderSettings,
  ShortcutBinding,
  StickySettings,
  StickyShortcutResult,
  SyncSettings,
  TaskSettings,
  VoiceTranscriptionSettings
} from '@memry/contracts/settings-schemas'
import {
  parseGraphViewsSettings,
  type GraphSettings,
  type GraphViewsSettings,
  type GraphViewsSettingsPatch
} from '@memry/contracts/graph-api'
import type { CalloutTypeDefinition } from '@memry/editor-schema/callout-types'
import {
  MAX_SAVED_TAG_SEARCHES,
  parseTagSearches,
  type TagSearch
} from '@memry/contracts/tag-searches-api'
import {
  commands,
  events,
  type AiModelStatus,
  type AiSettings,
  type Value,
  type VaultWrite,
  type VoiceModelStatus,
  type VoiceOpenAiKeyStatus,
  type VoiceRecordingReadiness
} from '../../../generated/bindings'
import { createLogger } from '../lib/logger'
import { onSyncedRecords } from './sync-service'
import { subscribeToEvent } from './tauri-event'

const log = createLogger('SettingsService')

export interface JournalSettings {
  defaultTemplate: string | null
  weekdayTemplates: Record<string, string | null>
  showSchedule: boolean
  showTasks: boolean
  showAIConnections: boolean
  showStatsFooter: boolean
  showOnThisDay: boolean
  allYearsView: boolean
}

export type NoteEditorSettings = Pick<EditorSettings, 'toolbarMode'>

type Result = { success: boolean; error?: string }

/** Groups whose renderer shape is the stored group, field for field. */
type GroupApi<T> = {
  get: () => Promise<T>
  set: (patch: VaultWrite<Partial<T>>) => Promise<Result>
}

function failure(error: unknown): Result {
  const message =
    typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message)
      : String(error)
  return { success: false, error: message }
}

// A group read is untyped JSON on the wire; the shape is the one core's defaults and the
// settings schemas fix for that group name.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the caller's assertion about a group's JSON shape
function asShape<T>(value: Value): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the group's shape is fixed by core's defaults for its name
  return value as T
}

/** A group on the wire is an object; anything else is a corrupt read and counts as empty. */
async function readObject(name: string): Promise<Record<string, Value>> {
  const value = await commands.settingsGetGroup(name)
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

function group<T>(name: string): GroupApi<T> {
  return {
    get: async () => asShape<T>(await readObject(name)),
    set: async (patch) => {
      try {
        await commands.settingsSetGroup(name, patch)
        return { success: true }
      } catch (error) {
        log.warn(`write of settings group ${name} failed`, error)
        return failure(error)
      }
    }
  }
}

/**
 * Callout types are a synced map (`name` to definition, one clock per entry) that the UI sees as
 * a list, as in Electron's `callout-types-store.ts`: reads sanitize the map into a list.
 *
 * Loaded lazily so `MainWindowRoot` (which imports `settingsService` at boot) stays free of
 * `@memry/editor-schema` and avoids pulling ProseMirror/BlockNote chunks into cold startup.
 */
async function loadCalloutSanitizer() {
  const { sanitizeCalloutTypeDefinitions } = await import('@memry/editor-schema/callout-types')
  return sanitizeCalloutTypeDefinitions
}

async function readCalloutTypeList(): Promise<CalloutTypeDefinition[]> {
  const sanitizeCalloutTypeDefinitions = await loadCalloutSanitizer()
  return sanitizeCalloutTypeDefinitions(await commands.settingsGetPath('editor.calloutTypes'))
}

/** Writes the difference to the stored map; a removed type is a `null` entry (delete marker). */
async function writeCalloutTypeList(input: unknown): Promise<Result> {
  try {
    const sanitizeCalloutTypeDefinitions = await loadCalloutSanitizer()
    const entries = Array.isArray(input)
      ? input.filter((d): d is { name: string } => typeof d?.name === 'string')
      : []
    const next = sanitizeCalloutTypeDefinitions(Object.fromEntries(entries.map((d) => [d.name, d])))
    const before = new Map((await readCalloutTypeList()).map((d) => [d.name, JSON.stringify(d)]))
    const changed: Record<string, Value> = {}
    for (const name of before.keys()) {
      if (!next.some((d) => d.name === name)) changed[name] = null
    }
    for (const definition of next) {
      if (before.get(definition.name) !== JSON.stringify(definition)) {
        changed[definition.name] = { ...definition }
      }
    }
    if (Object.keys(changed).length > 0) await writeField('editor', 'calloutTypes', changed)
    return { success: true }
  } catch (error) {
    return failure(error)
  }
}

async function writeField(groupName: string, field: string, value: Value): Promise<Result> {
  try {
    await commands.settingsSetGroup(groupName, { [field]: value })
    return { success: true }
  } catch (error) {
    return failure(error)
  }
}

async function readField<T>(groupName: string, field: string): Promise<T> {
  return asShape<T>((await readObject(groupName))[field] ?? null)
}

const general = group<GeneralSettings>('general')
const editor = group<EditorSettings>('editor')
const tasks = group<TaskSettings>('tasks')
const keyboard = group<KeyboardShortcuts>('keyboard')
const sync = group<SyncSettings>('sync')
const backup = group<BackupSettings>('backup')
const calendar = group<CalendarSettings>('calendar')
const calendarGoogle = group<CalendarGoogleSettings>('calendar.google')
const features = group<FeaturesSettings>('features')
const inbox = group<InboxSettings>('inbox')
const sticky = group<StickySettings>('sticky')
const graph = group<GraphSettings>('graph')
const journal = group<JournalSettings>('journal')
const tabs = group<TabSettings>('tabs')
const noteEditor = group<NoteEditorSettings>('noteEditor')
const voice = group<VoiceTranscriptionSettings>('voiceTranscription')

export const settingsService = {
  getGeneralSettings: general.get,
  setGeneralSettings: general.set,
  getEditorSettings: editor.get,
  setEditorSettings: editor.set,
  getTaskSettings: tasks.get,
  setTaskSettings: tasks.set,
  getKeyboardSettings: keyboard.get,
  setKeyboardSettings: keyboard.set,
  resetKeyboardSettings: async (): Promise<Result> => {
    try {
      await commands.settingsResetKeyboard()
      return { success: true }
    } catch (error) {
      return failure(error)
    }
  },
  getSyncSettings: sync.get,
  setSyncSettings: sync.set,
  getBackupSettings: backup.get,
  setBackupSettings: backup.set,
  getCalendarSettings: calendar.get,
  setCalendarSettings: calendar.set,
  getCalendarGoogleSettings: calendarGoogle.get,
  setCalendarGoogleSettings: calendarGoogle.set,
  getCalendarProviderSettings: async ({
    provider
  }: {
    provider: string
  }): Promise<CalendarProviderSettings | null> => {
    const value = await commands.settingsGetCalendarProvider(provider)
    return value === null ? null : asShape<CalendarProviderSettings>(value)
  },
  setCalendarProviderSettings: async ({
    provider,
    updates
  }: {
    provider: string
    updates: Record<string, unknown>
  }): Promise<Result> => {
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the updates are a JSON object built by the settings UI
      await commands.settingsSetCalendarProvider(provider, updates as Value)
      return { success: true }
    } catch (error) {
      log.warn(`write of the ${provider} calendar settings failed`, error)
      return failure(error)
    }
  },
  getFeaturesSettings: features.get,
  setFeaturesSettings: features.set,
  getInboxSettings: inbox.get,
  setInboxSettings: inbox.set,
  getReminderSettings: async (): Promise<ReminderSettings> => {
    const view = await commands.settingsGetReminderSettings()
    return {
      notificationsEnabled: view.notificationsEnabled,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- core validates repeatIntervalMinutes to the preset union or null
      repeatIntervalMinutes: (view.repeatIntervalMinutes ??
        null) as ReminderSettings['repeatIntervalMinutes']
    }
  },
  setReminderSettings: async (patch: Partial<ReminderSettings>): Promise<Result> => {
    try {
      await commands.settingsSetReminderSettings(patch)
      return { success: true }
    } catch (error) {
      log.warn('write of reminder settings failed', error)
      return failure(error)
    }
  },
  sendTestReminderNotification: (): Promise<{ supported: boolean }> =>
    commands.settingsSendTestReminderNotification(),
  getStickySettings: sticky.get,
  setStickySettings: sticky.set,
  getGraphSettings: graph.get,
  setGraphSettings: graph.set,
  getJournalSettings: journal.get,
  setJournalSettings: journal.set,
  getTabSettings: tabs.get,
  setTabSettings: tabs.set,
  getNoteEditorSettings: noteEditor.get,
  setNoteEditorSettings: noteEditor.set,
  registerGlobalCapture: (): Promise<GlobalCaptureResult> =>
    commands.shortcutRegisterGlobalCapture(),
  setGlobalCapture: (binding: ShortcutBinding | null): Promise<GlobalCaptureResult> =>
    commands.shortcutSetGlobalCapture(binding),
  registerStickyShortcut: (): Promise<StickyShortcutResult> => commands.shortcutRegisterSticky(),
  setStickyShortcut: (binding: ShortcutBinding | null): Promise<StickyShortcutResult> =>
    commands.shortcutSetSticky(binding),
  sendTestInboxReviewNotification: (): Promise<{ supported: boolean }> =>
    commands.settingsSendTestInboxReviewNotification(),
  // Electron's `settings:get` and `settings:set`: one flat key's stored text (Step 28, #3545).
  get: (key: string): Promise<string | null> => commands.settingsGet(key),
  set: async (key: string, value: string): Promise<Result> => {
    try {
      await commands.settingsSet(key, value)
      return { success: true }
    } catch (error) {
      return failure(error)
    }
  },
  getAIModelStatus: (): Promise<AiModelStatus> => commands.aiGetModelStatus(),
  getAISettings: (): Promise<AiSettings> => commands.settingsGetAi(),
  setAISettings: async (patch: VaultWrite<Partial<AiSettings>>): Promise<Result> => {
    try {
      await commands.settingsSetAi(patch)
      return { success: true }
    } catch (error) {
      log.warn('write of the AI settings failed', error)
      return failure(error)
    }
  },
  getVoiceTranscriptionSettings: voice.get,
  setVoiceTranscriptionSettings: voice.set,
  getVoiceModelStatus: (): Promise<VoiceModelStatus> => commands.settingsGetVoiceModelStatus(),
  downloadVoiceModel: async (language: string): Promise<Result> => {
    try {
      await commands.settingsDownloadVoiceModel(language)
      return { success: true }
    } catch (error) {
      return failure(error)
    }
  },
  getVoiceRecordingReadiness: (): Promise<VoiceRecordingReadiness> =>
    commands.settingsGetVoiceRecordingReadiness(),
  getVoiceTranscriptionOpenAIKeyStatus: (): Promise<VoiceOpenAiKeyStatus> =>
    commands.settingsGetVoiceTranscriptionOpenaiKeyStatus(),
  setVoiceTranscriptionOpenAIKey: async (apiKey: string): Promise<Result> => {
    try {
      await commands.settingsSetVoiceTranscriptionOpenaiKey(apiKey)
      return { success: true }
    } catch (error) {
      return failure(error)
    }
  },
  openOsMicrophoneSettings: (): Promise<{ success: boolean }> =>
    commands.settingsOpenOsMicrophoneSettings(),

  getSidebarSortModes: async (): Promise<Record<SidebarSortSurface, SidebarSortMode>> => ({
    ...SIDEBAR_SORT_DEFAULTS,
    ...(await readField<Partial<Record<SidebarSortSurface, SidebarSortMode>>>(
      'sidebar',
      'sortModes'
    ))
  }),
  setSidebarSortMode: async (surface: SidebarSortSurface, mode: SidebarSortMode): Promise<Result> =>
    writeField('sidebar', 'sortModes', { [surface]: mode }),
  getSidebarSectionOrder: async (): Promise<string[]> =>
    (await readField<string[] | null>('sidebar', 'sectionOrder')) ?? [],
  setSidebarSectionOrder: (order: string[]): Promise<Result> =>
    writeField('sidebar', 'sectionOrder', order),
  getSidebarRailOrder: async (): Promise<string[]> =>
    (await readField<string[] | null>('sidebar', 'railOrder')) ?? [],
  setSidebarRailOrder: (order: string[]): Promise<Result> =>
    writeField('sidebar', 'railOrder', order),
  getSidebarNavCollapsed: (): Promise<boolean> => readField('sidebar', 'navCollapsed'),
  setSidebarNavCollapsed: (collapsed: boolean): Promise<Result> =>
    writeField('sidebar', 'navCollapsed', collapsed),
  getSidebarNotesFirst: (): Promise<boolean> => readField('sidebar', 'notesFirst'),
  setSidebarNotesFirst: (notesFirst: boolean): Promise<Result> =>
    writeField('sidebar', 'notesFirst', notesFirst),
  getSidebarShowFiles: (): Promise<boolean> => readField('sidebar', 'showFiles'),
  setSidebarShowFiles: (showFiles: boolean): Promise<Result> =>
    writeField('sidebar', 'showFiles', showFiles),

  getCalloutTypes: readCalloutTypeList,
  setCalloutTypes: writeCalloutTypeList,

  // Electron's `GET_TAG_SEARCHES` and `SET_TAG_SEARCHES` (`settings-handlers.ts:1185-1211`): no
  // key is no searches, a malformed entry is dropped, and a write is re-validated and capped.
  getTagSearches: async (): Promise<TagSearch[]> => {
    const stored = await commands.settingsGetLocal('tagSearches')
    if (stored === null) return []
    const isBlob =
      typeof stored === 'object' && !Array.isArray(stored) && Array.isArray(stored.searches)
    if (isBlob) return parseTagSearches(stored)
    log.warn('Corrupted settings for "tagSearches", resetting to defaults')
    try {
      await commands.settingsSetLocal('tagSearches', { searches: [] })
    } catch (error) {
      log.warn('reset of "tagSearches" failed', error)
    }
    return []
  },
  setTagSearches: async (searches: TagSearch[]): Promise<TagSearch[]> => {
    const next = parseTagSearches({ searches }).slice(0, MAX_SAVED_TAG_SEARCHES)
    await commands.settingsSetLocal('tagSearches', { searches: next })
    return next
  },
  // Electron's `readGraphViews` and `SET_GRAPH_VIEWS`: a vault with no saved views reads as
  // none, and the merged blob is parsed before it is written.
  getGraphViews: async (): Promise<GraphViewsSettings> =>
    parseGraphViewsSettings(await commands.settingsGetLocal('graphViews')),
  setGraphViews: async (patch: GraphViewsSettingsPatch): Promise<GraphViewsSettings> => {
    const current = parseGraphViewsSettings(await commands.settingsGetLocal('graphViews'))
    const next = parseGraphViewsSettings({ ...current, ...patch })
    // A spread, because an interface is not assignable to `Value` and an object type is.
    await commands.settingsSetLocal('graphViews', { ...next })
    return next
  }
}

/** The `{ key, value }` event the renderer's listeners were written against. */
export interface SettingsChange {
  key: string
  value: unknown
}

/**
 * The groups announced after a pulled settings record: the ones Electron's settings handler
 * broadcast (`propagateMergedSettings`), and `keyboard`. Electron applied no synced rebinds;
 * core writes them here, and `use-keyboard-settings` and `shortcut-bindings` apply a peer's
 * rebinds live from this announcement. `tasks`, `notes`, `sync` and `readwise` stay silent, as
 * in Electron.
 */
const PULLED_GROUPS = [
  'general',
  'editor',
  'calendar',
  'keyboard',
  'inbox',
  'reminders',
  'journal',
  'sidebar'
]

/**
 * Subscribes to settings writes. Rust announces `{ key, fields }` (names only); each listener
 * gets the Electron shape back by reading the written fields, with `sidebar` fields and the
 * callout types addressed as `group.field` the way those listeners filter. A pulled settings
 * record names no group, so `PULLED_GROUPS` are read and announced whole, once per pulled page
 * for all listeners together (`announcePulledGroups`).
 */
export function onSettingsChanged(callback: (change: SettingsChange) => void): () => void {
  const tell = async (key: string, fields: string[]): Promise<void> => {
    try {
      for (const change of await changesFor(key, fields)) callback(change)
    } catch (error) {
      log.warn(`settings change for ${key} could not be read`, error)
    }
  }
  const stopWrites = subscribeToEvent(events.settingsChangedEvent, ({ key, fields }) => {
    void tell(key, fields)
  })
  const stopPulled = joinPulledPages(callback)
  return () => {
    stopWrites()
    stopPulled()
  }
}

const pulledListeners = new Set<(change: SettingsChange) => void>()
let stopPulledPages: (() => void) | null = null

/**
 * Every `onSettingsChanged` caller shares one subscription to pulled settings pages, started by
 * the first and stopped with the last. About 100 listeners would otherwise each read every group
 * for each page, and Electron sent one broadcast.
 */
function joinPulledPages(callback: (change: SettingsChange) => void): () => void {
  const listener = (change: SettingsChange): void => {
    try {
      callback(change)
    } catch (error) {
      log.warn('a settings listener threw', error)
    }
  }
  pulledListeners.add(listener)
  stopPulledPages ??= onSyncedRecords(['settings'], announcePulledGroups)
  return () => {
    pulledListeners.delete(listener)
    if (pulledListeners.size > 0) return
    stopPulledPages?.()
    stopPulledPages = null
  }
}

/** Reads each pulled group once and hands the result to every listener subscribed by then. */
function announcePulledGroups(): void {
  for (const name of PULLED_GROUPS) {
    void changesFor(name, [])
      .then((changes) => {
        for (const listener of pulledListeners) {
          for (const change of changes) listener(change)
        }
      })
      .catch((error: unknown) => log.warn(`settings change for ${name} could not be read`, error))
  }
}

async function changesFor(key: string, fields: string[]): Promise<SettingsChange[]> {
  // The AI switches are flat local keys, not a group (`settings_set_ai`).
  const current: Record<string, Value> =
    key === 'ai' ? await commands.settingsGetAi() : await readObject(key)
  // No field names: the whole group changed.
  const whole = fields.length === 0
  const names = whole ? Object.keys(current) : fields
  if (key === 'sidebar') {
    return names.map((field) => ({ key: `sidebar.${field}`, value: current[field] ?? null }))
  }
  const changes: SettingsChange[] = []
  // Core keeps `calloutTypes` out of the editor group read, so a whole editor announce reads them
  // itself, as Electron emitted them for every pulled map (`settings-handler.ts:196-199`).
  if (whole ? key === 'editor' : fields.includes('calloutTypes')) {
    changes.push({ key: 'editor.calloutTypes', value: await readCalloutTypeList() })
  }
  const patchFields = names.filter((field) => field in current)
  if (whole || patchFields.length > 0) {
    changes.push({
      key,
      value: Object.fromEntries(patchFields.map((field) => [field, current[field]]))
    })
  }
  return changes
}

/** The section a link opened that no page took yet (`deep_link_take_pending_section`). */
async function takePendingSettingsSection(): Promise<string | null> {
  try {
    return await commands.deepLinkTakePendingSection()
  } catch (error) {
    log.warn('could not take the pending settings section', error)
    return null
  }
}

/**
 * `settings:openSection`: the menu and deep links ask for a settings section. A cold-start link
 * asks at first paint, before this listener exists (it mounts once the vault has loaded), so main
 * holds the section a link opened until a page takes it: once the listener is live, and on every
 * event, which clears it so a later mount does not open it again.
 */
export function onSettingsOpenRequested(callback: (section: string) => void): () => void {
  let active = true
  const openPending = async (): Promise<void> => {
    const section = await takePendingSettingsSection()
    if (active && section) callback(section)
  }
  const stop = subscribeToEvent(
    events.settingsOpenSectionEvent,
    (event) => {
      callback(event.section)
      void takePendingSettingsSection()
    },
    () => void openPending()
  )
  return () => {
    active = false
    stop()
  }
}
