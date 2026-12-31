package com.memrynote.app.core

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import com.memrynote.app.seams.StoragePaths
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class DevicePrefs(
    private val dataStore: DataStore<Preferences>,
    private val scope: CoroutineScope,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.storage
) {
    private val cache = ConcurrentHashMap<Preferences.Key<*>, Any>()
    private val mutatedKeys = ConcurrentHashMap.newKeySet<Preferences.Key<*>>()
    private val writeDispatcher = ioDispatcher.limitedParallelism(1)

    val loaded: Deferred<Unit> =
        scope.async(ioDispatcher) {
            val initial =
                try {
                    dataStore.data.first()
                } catch (_: IOException) {
                    log.notice("device preferences unreadable")
                    null
                }
            if (initial != null) {
                for ((key, value) in initial.asMap()) {
                    if (!mutatedKeys.contains(key)) {
                        cache.putIfAbsent(key, value)
                    }
                }
            }
        }

    @Suppress("UNCHECKED_CAST")
    fun <T> get(key: Preferences.Key<T>): T? = cache[key] as? T

    fun <T> set(key: Preferences.Key<T>, value: T?) {
        mutatedKeys.add(key)
        if (value == null) {
            cache.remove(key)
        } else {
            cache[key] = value as Any
        }
        scope.launch(writeDispatcher) {
            try {
                dataStore.edit { prefs ->
                    if (value == null) {
                        prefs.remove(key)
                    } else {
                        prefs[key] = value
                    }
                }
            } catch (_: IOException) {
                log.notice("device preferences not saved")
            }
        }
    }

    internal suspend fun awaitPendingWrites() {
        val marker = CompletableDeferred<Unit>()
        scope.launch(writeDispatcher) {
            marker.complete(Unit)
        }
        marker.await()
    }

    object Keys {
        val telemetryInstallId: Preferences.Key<String> = stringPreferencesKey("telemetry.installId")
        val telemetryLastRunVersion: Preferences.Key<String> = stringPreferencesKey("telemetry.lastRunVersion")
        val settingsUsageMetrics: Preferences.Key<Boolean> = booleanPreferencesKey("settings.usageMetrics")
        val launchSnapshot: Preferences.Key<String> = stringPreferencesKey("launchSnapshot.v1")
        val telemetryLastExitTimestamp: Preferences.Key<Long> = longPreferencesKey("telemetry.lastExitTimestamp")
        val debugTelemetry: Preferences.Key<Boolean> = booleanPreferencesKey("debug.telemetry")
        val captureCameraAsked: Preferences.Key<Boolean> = booleanPreferencesKey("capture.cameraAsked")
        val remindersNotificationsAsked: Preferences.Key<Boolean> =
            booleanPreferencesKey("reminders.notificationsAsked")
        val encryptionKeyRequiresLiveCheck = booleanPreferencesKey("encryptionKey.requiresLiveCheck")
        val encryptionKeyConfirmed: Preferences.Key<Boolean> = booleanPreferencesKey("encryptionKey.confirmed")
        val encryptionKeyVerifier: Preferences.Key<String> = stringPreferencesKey("encryptionKey.verifier")
        val encryptionKeyAccountEmail: Preferences.Key<String> = stringPreferencesKey("encryptionKey.accountEmail")
        val onboardingWelcomeSeen: Preferences.Key<Boolean> = booleanPreferencesKey("onboarding.welcomeSeen")
        val accountEverSignedIn: Preferences.Key<Boolean> = booleanPreferencesKey("account.everSignedIn")
        val offlineCopies = stringSetPreferencesKey("vaultOfflineCopies.v1")
        val vaultMembership: Preferences.Key<String> = stringPreferencesKey("vaultMembership.v1")
        val localVaultId: Preferences.Key<String> = stringPreferencesKey("localVault.id")
        val localVaultName: Preferences.Key<String> = stringPreferencesKey("localVault.name")
        val localVaultAttached: Preferences.Key<Boolean> = booleanPreferencesKey("localVault.attached")
        val localVaultRefusedByLimit: Preferences.Key<Boolean> = booleanPreferencesKey("localVault.refusedByLimit")
        val localVaultKeptLocal: Preferences.Key<Boolean> = booleanPreferencesKey("localVault.keptLocal")
        val localVaultSeeded: Preferences.Key<Boolean> = booleanPreferencesKey("localVault.seeded")
        val shellRailOrder: Preferences.Key<String> = stringPreferencesKey("shell.railOrder")
        val settingsClockFormat: Preferences.Key<String> = stringPreferencesKey("settings.clockFormat")
        val settingsDateFormat: Preferences.Key<String> = stringPreferencesKey("settings.dateFormat")
        val settingsWeekStart: Preferences.Key<String> = stringPreferencesKey("settings.weekStart")
        val settingsNewNotesFolder: Preferences.Key<String> = stringPreferencesKey("settings.newNotesFolder")
        val settingsSpellCheck: Preferences.Key<Boolean> = booleanPreferencesKey("settings.spellCheck")
        val settingsAttachmentDownload: Preferences.Key<String> = stringPreferencesKey("settings.attachmentDownload")
        val settingsInboxImageFiling: Preferences.Key<String> = stringPreferencesKey("settings.inbox.imageFiling")
        val settingsInboxAskEveryTime: Preferences.Key<Boolean> = booleanPreferencesKey("settings.inbox.askEveryTime")
        val settingsJournalShowTasks: Preferences.Key<Boolean> = booleanPreferencesKey("settings.journal.showTasks")
        val settingsJournalShowStatsFooter: Preferences.Key<Boolean> =
            booleanPreferencesKey("settings.journal.showStatsFooter")
        val settingsJournalFolder: Preferences.Key<String> = stringPreferencesKey("settings.journal.folder")
        val settingsJournalDateFormat: Preferences.Key<String> = stringPreferencesKey("settings.journal.dateFormat")
        val settingsJournalPerDay: Preferences.Key<Boolean> = booleanPreferencesKey("settings.journal.perDay")
        val settingsJournalFullWidth: Preferences.Key<Boolean> = booleanPreferencesKey("settings.journal.fullWidth")
        val settingsEditorWidth: Preferences.Key<String> = stringPreferencesKey("settings.editor.width")
        val settingsWidgetContent: Preferences.Key<Boolean> = booleanPreferencesKey("settings.widgets.showContent")
        val settingsLastSyncedAt: Preferences.Key<Long> = longPreferencesKey("settings.lastSyncedAt")
        val notesBrowseSort: Preferences.Key<String> = stringPreferencesKey("notes.browseSort")
        val notesRowStyle: Preferences.Key<String> = stringPreferencesKey("notes.rowStyle")
        val notesFolderGrouping: Preferences.Key<String> = stringPreferencesKey("notes.folderGrouping")
        val notesSectionCollectionsCollapsed: Preferences.Key<Boolean> =
            booleanPreferencesKey("notes.section.collections.collapsed")
        val notesSectionBookmarksCollapsed: Preferences.Key<Boolean> =
            booleanPreferencesKey("notes.section.bookmarks.collapsed")
        val notesSectionTagsCollapsed: Preferences.Key<Boolean> =
            booleanPreferencesKey("notes.section.tags.collapsed")

        fun settingsFeature(id: String): Preferences.Key<Boolean> = booleanPreferencesKey("settings.features.$id")
    }

    companion object {
        private const val DATASTORE_FILE = "device-prefs.preferences_pb"

        fun create(
            paths: StoragePaths,
            scope: CoroutineScope,
            ioDispatcher: CoroutineDispatcher = Dispatchers.IO
        ): DevicePrefs {
            val parentJob = scope.coroutineContext[Job]
            val storeScope = CoroutineScope(SupervisorJob(parentJob) + ioDispatcher)
            val dataStore =
                PreferenceDataStoreFactory.create(
                    scope = storeScope,
                    produceFile = {
                        val file = paths.dataStore(DATASTORE_FILE)
                        file.parentFile?.mkdirs()
                        file
                    }
                )
            return DevicePrefs(dataStore = dataStore, scope = scope, ioDispatcher = ioDispatcher)
        }
    }
}
