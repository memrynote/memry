import { SettingsChannels } from '@memry/contracts/ipc-channels'
import { SettingsSyncPayloadSchema } from '@memry/contracts/settings-sync'
import type { SettingsSyncPayload, SyncedSettings } from '@memry/contracts/settings-sync'
import type { VectorClock } from '@memry/contracts/sync-api'
import { LocaleSchema } from '@memry/contracts/locale-api'
import type { SyncQueueManager } from '@memry/sync-client/queue'
import { getSettingsSyncManager } from '@memry/sync-client/settings-sync'
import { applyLocale } from '../../ipc/locale-handler'
import { writePreferences, readPreferences } from '../../vault/vault-preferences'
import { writeCacheFromPreferences } from '../../vault/settings-cache'
import { getCurrentVaultPath } from '../../store'
import { getDatabase } from '../../database'
import { getSetting, setSetting, deleteSetting } from '../../database/queries/settings'
import { INBOX_REVIEW_LAST_NOTIFIED_KEY } from '../../inbox/review-reminder-constants'
import {
  JOURNAL_DEFAULT_TEMPLATE_KEY,
  JOURNAL_WEEKDAY_TEMPLATES_KEY,
  parseWeekdayTemplateMap,
  sanitizeWeekdayTemplateMap,
  type WeekdayTemplateMap
} from '../../settings/journal-template-keys'
import {
  CALLOUT_TYPES_SETTINGS_KEY,
  applyMergedCalloutTypes
} from '../../settings/callout-types-store'
import { SIDEBAR_SORT_SETTINGS_KEY } from '../../settings/sidebar-sort-store'
import {
  SIDEBAR_RAIL_ORDER_SETTINGS_KEY,
  SIDEBAR_SECTION_ORDER_SETTINGS_KEY
} from '../../settings/sidebar-section-order-store'
import { SIDEBAR_NAV_COLLAPSED_SETTINGS_KEY } from '../../settings/sidebar-nav-store'
import {
  SIDEBAR_NOTES_FIRST_SETTINGS_KEY,
  SIDEBAR_SHOW_FILES_SETTINGS_KEY
} from '../../settings/sidebar-tree-view-store'
import { createLogger } from '../../lib/logger'
import { releaseTokenIfClaimedElsewhere } from '../../readwise/release'
import { applyMergedReadwiseSettings } from '../../readwise/settings'
import { applyMergedCalendarSettings } from '../../calendar/calendar-settings-sync'
import { applyMergedRemindersSettings } from '../../settings/reminders-settings-sync'
import { applyTraySetting } from '../../tray'
import type {
  SyncItemHandler,
  ApplyContext,
  ApplyResult,
  DrizzleDb,
  EmitToWindows
} from '@memry/sync-client/item-handlers/types'

const log = createLogger('SettingsHandler')

// Standalone (not extending BaseItemHandler): settings handler overrides every
// concrete method — apply/delete/fetchLocal/seedUnclocked — because settings
// live in config.json + prefs cache, not in a dedicated sync DB table like all
// other items. Inheritance would give us nothing but indirection.
class SettingsHandler implements SyncItemHandler<SettingsSyncPayload> {
  readonly type = 'settings' as const
  readonly schema = SettingsSyncPayloadSchema

  applyUpsert(
    ctx: ApplyContext,
    _itemId: string,
    data: SettingsSyncPayload,
    _clock: VectorClock
  ): ApplyResult {
    const manager = getSettingsSyncManager()
    if (!manager) {
      log.warn('SettingsSyncManager not initialized, skipping settings apply')
      return 'skipped'
    }

    manager.mergeRemote(data)

    // `ctx.emit`, not a direct window broadcast: inside a pull page it is held
    // until the page commits, so a rolled-back page announces nothing (#2294).
    propagateMergedSettings(manager.getSettings(), ctx.emit)

    return 'applied'
  }

  // No client issues a settings delete: desktop's `enqueueDelete` queues
  // nothing and the Rust core has no settings delete. Applying one would wipe
  // every preference here, so it is skipped and the singleton stays live
  // (#5428).
  applyDelete(_ctx: ApplyContext, _itemId: string, _clock?: VectorClock): 'applied' | 'skipped' {
    return 'skipped'
  }

  fetchLocal(_db: DrizzleDb, _itemId: string): Record<string, unknown> | undefined {
    return undefined
  }

  seedUnclocked(_db: DrizzleDb, _deviceId: string, _queue: SyncQueueManager): number {
    return 0
  }
}

export const settingsHandler = new SettingsHandler()

/**
 * Persist one merged local-DB-only sidebar boolean and tell the renderer.
 * Absent (a payload from a build without the flag) leaves the stored row alone.
 * A failed write is logged and swallowed so one unwritable key cannot fail the
 * whole synced settings item.
 */
function propagateMergedSidebarFlag(
  key: string,
  value: boolean | undefined,
  emit: EmitToWindows
): void {
  if (typeof value !== 'boolean') return
  try {
    setSetting(getDatabase(), key, JSON.stringify(value))
    emit(SettingsChannels.events.CHANGED, { key, value })
  } catch (err) {
    log.warn(`Failed to propagate merged ${key}:`, err)
  }
}

function propagateMergedSettings(merged: SyncedSettings, emit: EmitToWindows): void {
  // Inbox settings live only in the local data DB (not portable config.json
  // prefs), so persist them regardless of whether a vault path is resolvable.
  // Otherwise a merge that lands while getCurrentVaultPath() is transiently null
  // would broadcast the new schedule to the renderer but never write it to the
  // DB the review scheduler reads, losing the change until the next local write.
  if (merged.inbox) {
    try {
      const db = getDatabase()
      const raw = getSetting(db, 'inbox')
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse is any; the settings row is written as a JSON object and a parse guard would change behavior on legacy rows
      const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      const scheduleChanged =
        ('reviewReminderTime' in merged.inbox &&
          merged.inbox.reviewReminderTime !== current.reviewReminderTime) ||
        ('reviewReminderEnabled' in merged.inbox &&
          merged.inbox.reviewReminderEnabled !== current.reviewReminderEnabled)
      setSetting(db, 'inbox', JSON.stringify({ ...current, ...merged.inbox }))
      // A reminder-time/enabled change synced in from another device should
      // re-arm this device's once-per-day guard too, mirroring the local
      // writeInboxReviewSettings() clear.
      if (scheduleChanged) {
        deleteSetting(db, INBOX_REVIEW_LAST_NOTIFIED_KEY)
      }
    } catch (err) {
      log.warn('Failed to propagate merged inbox settings:', err)
    }
  }

  // Feature toggles live in the local data DB as one JSON row. Raw write, not
  // the settings-store one, so the apply does not echo back into settings sync.
  if (merged.features) {
    try {
      const db = getDatabase()
      const raw = getSetting(db, 'features')
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse is any; the settings row is written as a JSON object and a parse guard would change behavior on legacy rows
      const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      setSetting(db, 'features', JSON.stringify({ ...current, ...merged.features }))
    } catch (err) {
      log.warn('Failed to propagate merged features settings:', err)
    }
  }

  // Reminder notification preferences live in the local data DB as one JSON
  // row, sanitized to allowed repeat intervals before writing and broadcasting.
  if (merged.reminders) {
    try {
      const patch = applyMergedRemindersSettings(getDatabase(), merged.reminders)
      if (patch) {
        emit(SettingsChannels.events.CHANGED, { key: 'reminders', value: patch })
      }
    } catch (err) {
      log.warn('Failed to propagate merged reminders settings:', err)
    }
  }

  // The Readwise group (#1408 D8) is one data DB row, merged leaf by leaf.
  if (merged.readwise) {
    try {
      applyMergedReadwiseSettings(getDatabase(), merged.readwise)
      // Another device took Readwise over: this one gives up its token (D8).
      void releaseTokenIfClaimedElsewhere().catch((err: unknown) =>
        log.warn('Failed to release the Readwise token after a takeover:', err)
      )
    } catch (err) {
      log.warn('Failed to propagate merged readwise settings:', err)
    }
  }

  // Calendar groups (spec 007 D3a) live in the local data DB like inbox, so
  // they persist regardless of the vault path.
  if (merged.calendar) {
    try {
      applyMergedCalendarSettings(getDatabase(), merged.calendar, emit)
    } catch (err) {
      log.warn('Failed to propagate merged calendar settings:', err)
    }
  }

  // Journal template settings live in the local data DB as flat `journal.*`
  // rows (not the portable config.json prefs), so they persist regardless of
  // whether a vault path resolves — same reasoning as inbox above.
  let journalBroadcast: JournalBroadcastPayload | null = null
  if (merged.journal) {
    try {
      journalBroadcast = propagateMergedJournalSettings(merged.journal)
    } catch (err) {
      log.warn('Failed to propagate merged journal settings:', err)
    }
  }

  // Custom callout types live in the local data DB too, and the markdown parser
  // reads them from this process's registry, which `applyMergedCalloutTypes`
  // refreshes (#3207).
  if (merged.editor?.calloutTypes) {
    try {
      const next = applyMergedCalloutTypes(getDatabase(), merged.editor.calloutTypes)
      emit(SettingsChannels.events.CHANGED, { key: CALLOUT_TYPES_SETTINGS_KEY, value: next })
    } catch (err) {
      log.warn('Failed to propagate merged callout types:', err)
    }
  }

  // Sidebar sort modes live only in the local data DB, same as inbox: persist
  // before the vault-path guard so a merge landing while the path is null still
  // reaches the DB the sidebar reads. Merging per surface (not replacing the
  // whole map) keeps a remote change to one section from clobbering a local
  // change to another — the field clocks are already per surface.
  if (merged.sidebar?.sortModes) {
    try {
      const db = getDatabase()
      const raw = getSetting(db, SIDEBAR_SORT_SETTINGS_KEY)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse is any; the settings row is written as a JSON object and a parse guard would change behavior on legacy rows
      const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      const next = { ...current, ...merged.sidebar.sortModes }
      setSetting(db, SIDEBAR_SORT_SETTINGS_KEY, JSON.stringify(next))
      emit(SettingsChannels.events.CHANGED, {
        key: SIDEBAR_SORT_SETTINGS_KEY,
        value: next
      })
    } catch (err) {
      log.warn('Failed to propagate merged sidebar sort modes:', err)
    }
  }

  // Same local-DB-only story as the sort modes above. Replaced rather than
  // merged: the order is one list under one field clock, so the merge already
  // picked a winner — splicing the two here would invent a third order.
  if (merged.sidebar?.sectionOrder) {
    try {
      const db = getDatabase()
      const next = merged.sidebar.sectionOrder.filter((id) => typeof id === 'string')
      setSetting(db, SIDEBAR_SECTION_ORDER_SETTINGS_KEY, JSON.stringify(next))
      emit(SettingsChannels.events.CHANGED, {
        key: SIDEBAR_SECTION_ORDER_SETTINGS_KEY,
        value: next
      })
    } catch (err) {
      log.warn('Failed to propagate merged sidebar section order:', err)
    }
  }

  // Same whole-list replace for the rail's page order.
  if (merged.sidebar?.railOrder) {
    try {
      const db = getDatabase()
      const next = merged.sidebar.railOrder.filter((id) => typeof id === 'string')
      setSetting(db, SIDEBAR_RAIL_ORDER_SETTINGS_KEY, JSON.stringify(next))
      emit(SettingsChannels.events.CHANGED, {
        key: SIDEBAR_RAIL_ORDER_SETTINGS_KEY,
        value: next
      })
    } catch (err) {
      log.warn('Failed to propagate merged sidebar rail order:', err)
    }
  }

  // Local-DB-only again, and tested with `typeof` rather than truthiness: the
  // whole point of the flag is that `false` is a real value, so a truthy guard
  // would drop every "expand it again" merge and strand the other device with
  // its nav hidden.
  if (typeof merged.sidebar?.navCollapsed === 'boolean') {
    try {
      const db = getDatabase()
      const next = merged.sidebar.navCollapsed
      setSetting(db, SIDEBAR_NAV_COLLAPSED_SETTINGS_KEY, JSON.stringify(next))
      emit(SettingsChannels.events.CHANGED, {
        key: SIDEBAR_NAV_COLLAPSED_SETTINGS_KEY,
        value: next
      })
    } catch (err) {
      log.warn('Failed to propagate merged sidebar nav collapsed flag:', err)
    }
  }

  // The Collections tree view options, guarded the same way and for the same
  // reason: `false` is a real value for both (folders first again, files
  // hidden), so a truthy check would drop exactly those merges.
  propagateMergedSidebarFlag(SIDEBAR_NOTES_FIRST_SETTINGS_KEY, merged.sidebar?.notesFirst, emit)
  propagateMergedSidebarFlag(SIDEBAR_SHOW_FILES_SETTINGS_KEY, merged.sidebar?.showFiles, emit)

  let vaultPath: string | null = null
  try {
    vaultPath = getCurrentVaultPath()
  } catch {
    // Store may not be initialized
  }

  if (vaultPath) {
    try {
      const prefsUpdate: Record<string, unknown> = {}

      if (merged.general) {
        const g = merged.general
        if (g.theme) prefsUpdate.theme = g.theme
        if (g.fontSize) prefsUpdate.fontSize = g.fontSize
        if (g.fontSizePx !== undefined) prefsUpdate.fontSizePx = g.fontSizePx
        if (g.fontFamily) prefsUpdate.fontFamily = g.fontFamily
        // Not a truthiness check: '' is how a device says "custom font cleared",
        // and dropping it would leave the other device's font stuck on.
        if (g.customFontFamily !== undefined) {
          prefsUpdate.customFontFamily = g.customFontFamily
        }
        if (g.accentColor) prefsUpdate.accentColor = g.accentColor
        if (g.colorTheme) prefsUpdate.colorTheme = g.colorTheme
        // Not truthiness: '' clears a color override and false picks the user's
        // accent, and dropping either would leave the other device stuck.
        if (g.useThemeAccent !== undefined) prefsUpdate.useThemeAccent = g.useThemeAccent
        if (g.backgroundLight !== undefined) prefsUpdate.backgroundLight = g.backgroundLight
        if (g.foregroundLight !== undefined) prefsUpdate.foregroundLight = g.foregroundLight
        if (g.backgroundDark !== undefined) prefsUpdate.backgroundDark = g.backgroundDark
        if (g.foregroundDark !== undefined) prefsUpdate.foregroundDark = g.foregroundDark
        if (g.language) prefsUpdate.language = g.language
        if (g.createInSelectedFolder !== undefined) {
          prefsUpdate.createInSelectedFolder = g.createInSelectedFolder
        }
        if (g.openPagesInNewTab !== undefined) {
          prefsUpdate.openPagesInNewTab = g.openPagesInNewTab
        }
        if (g.minimizeToTray !== undefined) {
          prefsUpdate.minimizeToTray = g.minimizeToTray
        }
      }

      if (merged.editor) {
        // Callout types are local-DB-only (handled above), not a vault preference.
        const { calloutTypes: _calloutTypes, ...editorPrefs } = merged.editor
        prefsUpdate.editor = editorPrefs
      }

      if (Object.keys(prefsUpdate).length > 0) {
        writePreferences(vaultPath, prefsUpdate)
      }

      const prefs = readPreferences(vaultPath)

      try {
        const db = getDatabase()
        writeCacheFromPreferences(db, prefs)
      } catch {
        // DB may not be available
      }
    } catch (err) {
      log.warn('Failed to propagate merged settings to config.json:', err)
    }
  }

  // Outside the vaultPath guard: the tray is a process-level effect, and an
  // inbound change has to take hold now rather than at the next restart.
  if (merged.general?.minimizeToTray !== undefined) {
    applyTraySetting(merged.general.minimizeToTray)
  }

  broadcastSettingsChanged(merged, journalBroadcast, emit)

  applySyncedLocale(merged.general?.language)
}

interface JournalBroadcastPayload {
  defaultTemplate?: string | null
  weekdayTemplates?: WeekdayTemplateMap
}

/**
 * Write inbound journal template settings to the local data DB and return what
 * the renderer should be told.
 *
 * The weekday map is *merged*, never replaced: settings sync only carries
 * fields that have been written since this device learned to sync them
 * (`seedUnclocked` returns 0 for settings, so nothing is back-filled). A day
 * this device set before that point has no clock and never left the machine —
 * overwriting the whole map with the synced subset would silently drop it.
 *
 * A `null` day is a real value, not an absence: it means "this day was cleared,
 * fall back to the default template", and it has to survive the merge to beat a
 * stale remote id.
 */
function propagateMergedJournalSettings(
  journal: NonNullable<SyncedSettings['journal']>
): JournalBroadcastPayload {
  const db = getDatabase()
  const payload: JournalBroadcastPayload = {}

  if (journal.defaultTemplate !== undefined) {
    if (journal.defaultTemplate === null) {
      deleteSetting(db, JOURNAL_DEFAULT_TEMPLATE_KEY)
    } else {
      setSetting(db, JOURNAL_DEFAULT_TEMPLATE_KEY, journal.defaultTemplate)
    }
    payload.defaultTemplate = journal.defaultTemplate
  }

  if (journal.weekdayTemplates) {
    const current = parseWeekdayTemplateMap(getSetting(db, JOURNAL_WEEKDAY_TEMPLATES_KEY))
    const incoming = sanitizeWeekdayTemplateMap(journal.weekdayTemplates)
    const next = { ...current, ...incoming }
    setSetting(db, JOURNAL_WEEKDAY_TEMPLATES_KEY, JSON.stringify(next))
    payload.weekdayTemplates = next
  }

  return payload
}

// A language changed on another device has to take the same runtime path as a
// local switch, or this device keeps the old UI language and old native menu
// until restart and locale-handler's `activeLocale` (what LocaleChannels.Get
// returns) drifts away from what was just persisted. applyLocale() performs no
// sync enqueue, so applying an inbound locale cannot push a write back out.
function applySyncedLocale(candidate: string | undefined): void {
  if (!candidate) return

  const parsed = LocaleSchema.safeParse(candidate)
  if (!parsed.success) {
    log.warn('Ignoring unsupported language from synced settings:', candidate)
    return
  }

  applyLocale(parsed.data).catch((err: unknown) => {
    log.warn('Failed to apply synced locale:', err)
  })
}

/**
 * This runs inside the sync item's DB transaction (#935, #1000): anything that
 * escapes here rolls back an item that was already applied. Outside a pull page
 * `emit` is the window broadcast, which skips destroyed windows and contains a
 * per-window send failure, but BrowserWindow.getAllWindows() itself can still
 * throw during app teardown. Keep tolerating it, but log it rather than
 * dropping it silently.
 */
function broadcastSettingsChanged(
  merged: SyncedSettings,
  journal: JournalBroadcastPayload | null,
  emit: EmitToWindows
): void {
  try {
    if (merged.general) {
      emit(SettingsChannels.events.CHANGED, {
        key: 'general',
        value: merged.general
      })
    }

    if (merged.editor) {
      const { calloutTypes: _calloutTypes, ...editor } = merged.editor
      emit(SettingsChannels.events.CHANGED, {
        key: 'editor',
        value: editor
      })
    }

    if (merged.inbox) {
      emit(SettingsChannels.events.CHANGED, {
        key: 'inbox',
        value: merged.inbox
      })
    }

    if (merged.features) {
      emit(SettingsChannels.events.CHANGED, {
        key: 'features',
        value: merged.features
      })
    }

    // Broadcast the DB-authoritative merge, not `merged.journal`: the synced
    // view omits days this device set before settings sync covered them, and a
    // shallow patch would replace the renderer's whole map with that subset.
    if (journal && Object.keys(journal).length > 0) {
      emit(SettingsChannels.events.CHANGED, {
        key: 'journal',
        value: journal
      })
    }
  } catch (err) {
    log.warn('Failed to broadcast synced settings change:', err)
  }
}
