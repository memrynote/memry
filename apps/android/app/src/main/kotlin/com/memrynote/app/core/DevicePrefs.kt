package com.memrynote.app.core

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import java.io.File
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
    }

    companion object {
        private const val DATASTORE_DIR = "datastore"
        private const val DATASTORE_FILE = "device-prefs.preferences_pb"

        fun create(
            noBackupFilesDir: File,
            scope: CoroutineScope,
            ioDispatcher: CoroutineDispatcher = Dispatchers.IO
        ): DevicePrefs {
            val parentJob = scope.coroutineContext[Job]
            val storeScope = CoroutineScope(SupervisorJob(parentJob) + ioDispatcher)
            val dataStore =
                PreferenceDataStoreFactory.create(
                    scope = storeScope,
                    produceFile = {
                        val dir = File(noBackupFilesDir, DATASTORE_DIR)
                        dir.mkdirs()
                        File(dir, DATASTORE_FILE)
                    }
                )
            return DevicePrefs(dataStore = dataStore, scope = scope, ioDispatcher = ioDispatcher)
        }
    }
}
