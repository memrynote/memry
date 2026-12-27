package com.memrynote.app.features.vaults

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.seams.StoragePaths
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class LocalVaultStoreTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun createsLowercaseUuidOnceTracksTelemetryAndForgetsAllKeys() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry = Telemetry(store = MemoryQueue(), scope = backgroundScope, dispatcher = dispatcher)
        telemetry.start(
            context =
                TelemetryContext(
                    installId = "install-1",
                    sessionId = "session-1",
                    appVersion = "0.1.0",
                    buildChannel = "debug",
                    locale = "en-US",
                    timezoneOffsetMinutes = 0
                ),
            allowed = true,
            enabled = true,
            previousVersion = null
        )

        val store = LocalVaultStore(prefs = prefs, telemetry = telemetry, isTablet = false)
        assertNull(store.id)
        assertNull(store.summary)
        assertEquals(LocalVaultStore.PHONE_DEFAULT_NAME, store.name)

        val firstId = store.create()
        val secondId = store.create()
        assertEquals(firstId, secondId)
        assertEquals(firstId.lowercase(), firstId)
        assertEquals(firstId, store.idFlow.value)
        assertEquals(LocalVaultStore.PHONE_DEFAULT_NAME, store.name)
        assertTrue(store.isUnattached(firstId))
        assertFalse(store.isAttached)
        assertFalse(store.isRefusedByLimit)
        assertFalse(store.isKeptLocal)

        advanceUntilIdle()
        val createdEvents = telemetry.pending().filter { it.name == TelemetryEventName.VAULT_CREATED }
        assertEquals(1, createdEvents.size)
        assertEquals("created", createdEvents.single().action)
        assertEquals("create", createdEvents.single().source)

        store.markRefusedByLimit()
        assertTrue(store.isRefusedByLimit)
        store.setKeptLocal(true)
        assertTrue(store.isKeptLocal)

        store.markAttached()
        assertTrue(store.isAttached)
        assertFalse(store.isUnattached(firstId))
        assertFalse(store.isRefusedByLimit)

        prefs.set(DevicePrefs.Keys.localVaultSeeded, true)
        store.forget()

        assertNull(store.id)
        assertNull(store.idFlow.value)
        assertNull(store.summary)
        assertNull(prefs.get(DevicePrefs.Keys.localVaultId))
        assertNull(prefs.get(DevicePrefs.Keys.localVaultName))
        assertNull(prefs.get(DevicePrefs.Keys.localVaultAttached))
        assertNull(prefs.get(DevicePrefs.Keys.localVaultRefusedByLimit))
        assertNull(prefs.get(DevicePrefs.Keys.localVaultKeptLocal))
        assertNull(prefs.get(DevicePrefs.Keys.localVaultSeeded))
    }

    @Test
    fun tabletUsesAndroidTabletDefaultName() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry = Telemetry(store = MemoryQueue(), scope = backgroundScope, dispatcher = dispatcher)

        val store = LocalVaultStore(prefs = prefs, telemetry = telemetry, isTablet = true)
        val id = store.create()
        assertNotNull(id)
        assertEquals(LocalVaultStore.TABLET_DEFAULT_NAME, store.name)
        assertEquals(LocalVaultStore.TABLET_DEFAULT_NAME, store.summary?.name)
    }
}
