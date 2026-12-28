package com.memrynote.app.core.telemetry

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.LogSubsystem
import com.memrynote.app.seams.StoragePaths
import com.memrynote.core.TelemetryDelivery
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class TelemetryTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class MemoryQueueStorage(initial: List<TelemetryEvent> = emptyList()) : TelemetryQueueStorage {
        var saved: List<TelemetryEvent> = initial
            private set
        var saveCount: Int = 0
            private set

        override fun load(): List<TelemetryEvent> = saved

        override fun save(events: List<TelemetryEvent>) {
            saved = events
            saveCount += 1
        }
    }

    private fun testContext(version: String = "0.1.0") = TelemetryContext(
        installId = "11111111-1111-4111-8111-111111111111",
        sessionId = "22222222-2222-4222-8222-222222222222",
        appVersion = version,
        buildChannel = "production",
        locale = "en-US",
        timezoneOffsetMinutes = 180,
        arch = "arm64"
    )

    @Test
    fun capsQueueAt500PersistsEvery10AndFlushesInBatchesOf50() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        var nowMs = 1_700_000_000_000L
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { nowMs },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )

        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)
        // 1 event (app_started) already queued; add 505 more -> 506 total -> capped to newest 500.
        for (i in 0 until 505) {
            telemetry.record(
                TelemetryEvent.make(
                    name = TelemetryEventName.NOTE_OPENED,
                    surface = TelemetrySurface.NOTES,
                    action = "open",
                    nowMs = nowMs + i
                ).copy(id = "00000000-0000-4000-8000-${i.toString().padStart(12, '0')}")
            )
        }

        val pending = telemetry.pending()
        assertEquals(Telemetry.QUEUE_LIMIT, pending.size)
        assertEquals("00000000-0000-4000-8000-000000000005", pending.first().id)
        assertEquals("00000000-0000-4000-8000-000000000504", pending.last().id)
        assertEquals(50, store.saveCount)

        val batchSizes = mutableListOf<Int>()
        telemetry.attach { body ->
            val json = Json.parseToJsonElement(body.decodeToString()).jsonObject
            batchSizes.add(json["events"]!!.jsonArray.size)
            TelemetryDelivery.ACCEPTED
        }

        telemetry.flush()

        assertEquals(List(10) { Telemetry.BATCH_LIMIT }, batchSizes)
        assertTrue(telemetry.pending().isEmpty())
    }

    @Test
    fun flushLoopTicksEvery30sAndEmitsHeartbeatAt300sAndOnBackground() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        var nowMs = 1_700_000_000_000L
        val sentEvents = mutableListOf<String>()
        val activeSecondsSeen = mutableListOf<Double>()

        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { nowMs },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)
        telemetry.attach { body ->
            val obj = Json.parseToJsonElement(body.decodeToString()).jsonObject
            for (el in obj["events"]!!.jsonArray) {
                val ev = el.jsonObject
                sentEvents.add(ev["name"]!!.jsonPrimitive.content)
                val sec = ev["metrics"]?.jsonObject?.get("activeSeconds")?.jsonPrimitive?.content?.toDoubleOrNull()
                if (sec != null) activeSecondsSeen.add(sec)
            }
            TelemetryDelivery.ACCEPTED
        }

        telemetry.becameActive()
        nowMs += 30_000L
        advanceTimeBy(30_000L)
        runCurrent()
        assertEquals(listOf("app_started"), sentEvents)

        nowMs += 270_000L
        advanceTimeBy(270_000L)
        runCurrent()
        assertTrue("expected heartbeat at 300s", sentEvents.contains("app_active_heartbeat"))
        assertEquals(listOf(300.0), activeSecondsSeen)

        nowMs += 15_000L
        telemetry.becameInactive()
        assertEquals(
            listOf("app_started", "app_active_heartbeat", "app_active_heartbeat", "app_backgrounded"),
            sentEvents
        )
        assertEquals(listOf(300.0, 15.0), activeSecondsSeen)
    }

    @Test
    fun retryLaterStopsFlushAndRejectedDropsBatchWithNoticeLog() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { level, line -> logs.add(level to line) }
            )
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)

        var calls = 0
        telemetry.attach {
            calls += 1
            TelemetryDelivery.RETRY_LATER
        }
        telemetry.flush()
        assertEquals(1, calls)
        assertEquals(1, telemetry.pending().size)

        telemetry.attach { TelemetryDelivery.REJECTED }
        telemetry.flush()
        assertTrue(telemetry.pending().isEmpty())
        assertTrue(logs.any { it == (LogLevel.NOTICE to "telemetry batch rejected [count=1]") })
    }

    @Test
    fun optOutClearsQueueAndNotAllowedRecordsNothing() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )

        telemetry.start(testContext(), allowed = false, enabled = true, previousVersion = "0.0.9")
        assertTrue(telemetry.pending().isEmpty())

        telemetry.setAllowed(true)
        telemetry.track(TelemetryEventName.NOTE_CREATED, TelemetrySurface.NOTES, "created")
        runCurrent()
        assertEquals(1, telemetry.pending().size)

        telemetry.setEnabled(false)
        assertTrue(telemetry.pending().isEmpty())
        assertTrue(store.saved.isEmpty())

        telemetry.track(TelemetryEventName.NOTE_DELETED, TelemetrySurface.NOTES, "deleted")
        runCurrent()
        assertTrue(telemetry.pending().isEmpty())
    }

    @Test
    fun emitsAppUpdateInstalledOnlyWhenVersionChanged() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )

        telemetry.start(testContext(version = "0.2.0"), allowed = true, enabled = true, previousVersion = "0.1.0")
        val events = telemetry.pending()
        assertEquals(
            listOf(TelemetryEventName.APP_STARTED, TelemetryEventName.APP_UPDATE_INSTALLED),
            events.map {
                it.name
            }
        )
        assertEquals(mapOf("from_version" to "0.1.0"), events[1].dimensions)
    }

    @Test
    fun dropsUnsafeDimensionsInvalidTokensAndFormatsLogErrorCode() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)

        // Unsafe dimensions dropped.
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, ""))
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "a@b.com"))
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "https://example.com"))
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "a/b"))
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "a\\b"))
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "a".repeat(65)))
        assertNull(TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "550e8400-e29b-41d4-a716-446655440000"))
        assertEquals(mapOf("target" to "calendar"), TelemetryEvent.dimension(TelemetryDimensionKey.TARGET, "calendar"))

        // Invalid action token drops event; invalid optional tokens are dropped from event.
        telemetry.track(TelemetryEventName.NOTE_OPENED, TelemetrySurface.NOTES, "BadAction")
        telemetry.track(
            TelemetryEventName.NOTE_OPENED,
            TelemetrySurface.NOTES,
            "opened",
            objectType = "BadType",
            source = "bad/source"
        )
        telemetry.logged("sync failed: bad state!", code = null, subsystem = LogSubsystem.SYNC)
        telemetry.logged("explicit code", code = ErrorCode("sync.locked"), subsystem = LogSubsystem.STORAGE)
        runCurrent()

        val events = telemetry.pending().drop(1) // drop app_started
        assertEquals(3, events.size)
        assertNull(events[0].objectType)
        assertNull(events[0].source)
        assertEquals(TelemetrySurface.SYNC, events[1].surface)
        assertEquals("sync_failed__bad_state_", events[1].errorCode)
        assertEquals(TelemetrySurface.APP, events[2].surface)
        assertEquals("sync.locked", events[2].errorCode)
    }

    @Test
    fun clearingQueueDuringInFlightSendDoesNotCrashOrRestoreDroppedEvents() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)

        val sendStarted = CompletableDeferred<Unit>()
        val allowFinish = CompletableDeferred<Unit>()
        telemetry.attach {
            sendStarted.complete(Unit)
            allowFinish.await()
            TelemetryDelivery.ACCEPTED
        }

        val flushJob = launch(dispatcher) { telemetry.flush() }
        sendStarted.await()
        telemetry.setEnabled(false)
        allowFinish.complete(Unit)
        flushJob.join()

        assertTrue(telemetry.pending().isEmpty())
    }

    @Test
    fun encodedBatchMatchesAndroidContractJsonFixture() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val store = MemoryQueueStorage()
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_777_636_800_000L }, // 2026-05-01T12:00:00.000Z
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)
        telemetry.setAuthState(TelemetryAuthState.ANONYMOUS)
        telemetry.setSyncState(TelemetrySyncState.DISABLED)

        // Replace app_started with a fixed-ID event so we can match the exact fixture.
        telemetry.setEnabled(false)
        telemetry.setEnabled(true)
        telemetry.record(
            TelemetryEvent.make(
                name = TelemetryEventName.APP_STARTED,
                surface = TelemetrySurface.APP,
                action = "started",
                result = TelemetryResult.SUCCESS,
                nowMs = 1_777_636_800_000L
            ).copy(id = "33333333-3333-4333-8333-333333333333")
        )

        var encodedBody = ""
        telemetry.attach { body ->
            encodedBody = body.decodeToString()
            TelemetryDelivery.ACCEPTED
        }
        telemetry.flush()

        val actual = Json.parseToJsonElement(encodedBody).jsonObject
        val expected = Json.parseToJsonElement(ANDROID_BATCH_FIXTURE).jsonObject
        assertEquals(expected, actual)
        assertEquals("android", actual["platform"]!!.jsonPrimitive.content)
        assertEquals(1, actual["schemaVersion"]!!.jsonPrimitive.int)
        assertFalse(actual["events"]!!.jsonArray[0].jsonObject.containsKey("objectType"))
    }

    @Test
    fun queueStoreDropsUndecodableFileAndSurvivesRoundTrip() {
        val queueFile = File(tempFolder.root, "telemetry/telemetry-queue.json")
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val store = TelemetryQueueStore(queueFile, log = Log.capturing { level, line -> logs.add(level to line) })

        val event =
            TelemetryEvent.make(
                name = TelemetryEventName.APP_STARTED,
                surface = TelemetrySurface.APP,
                action = "started",
                nowMs = 1_777_636_800_000L
            ).copy(id = "33333333-3333-4333-8333-333333333333")
        store.save(listOf(event))
        assertEquals(listOf(event), store.load())

        queueFile.writeText("{not valid json")
        assertTrue(store.load().isEmpty())
        assertTrue(logs.any { it == (LogLevel.NOTICE to "telemetry queue unreadable, dropped") })
    }

    @Test
    fun launchGatingAllowsOnlyProductionOrDebugFlagAndNeverUnderTest() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()

        val stagingTelemetry = Telemetry(MemoryQueueStorage(), backgroundScope, dispatcher = dispatcher)
        TelemetryLaunch.start(prefs, "0.1.0", "staging", stagingTelemetry, underTest = false)
        assertTrue(stagingTelemetry.pending().isEmpty())

        val prodUnderTest = Telemetry(MemoryQueueStorage(), backgroundScope, dispatcher = dispatcher)
        TelemetryLaunch.start(prefs, "0.1.0", "production", prodUnderTest, underTest = true)
        assertTrue(prodUnderTest.pending().isEmpty())

        val prodTelemetry = Telemetry(MemoryQueueStorage(), backgroundScope, dispatcher = dispatcher)
        TelemetryLaunch.start(prefs, "0.1.0", "production", prodTelemetry, underTest = false)
        assertEquals(1, prodTelemetry.pending().size)

        prefs.set(DevicePrefs.Keys.debugTelemetry, true)
        val debugOptIn = Telemetry(MemoryQueueStorage(), backgroundScope, dispatcher = dispatcher)
        TelemetryLaunch.start(prefs, "0.1.0", "staging", debugOptIn, underTest = false)
        assertEquals(1, debugOptIn.pending().size)
    }

    @Test
    fun disabledColdLaunchAndBackgroundPerformZeroDiskWrites() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val telemetryDir = File(tempFolder.root, "disabled-telemetry")
        val queueFile = File(telemetryDir, "telemetry-queue.json")
        val deltaFile = File(telemetryDir, "telemetry-queue.json.ndjson")
        val store = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )

        telemetry.start(testContext(), allowed = false, enabled = true, previousVersion = null)
        telemetry.becameActive()
        telemetry.becameInactive()

        assertFalse("Disabled cold launch must not create telemetry directory", telemetryDir.exists())
        assertFalse("Disabled cold launch must not write queue file", queueFile.exists())
        assertFalse("Disabled cold launch must not write delta file", deltaFile.exists())
    }

    @Test
    fun optOutDeletesExistingQueueAndDeltaFilesOnDisk() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val telemetryDir = File(tempFolder.root, "optout-telemetry")
        val queueFile = File(telemetryDir, "telemetry-queue.json")
        val deltaFile = File(telemetryDir, "telemetry-queue.json.ndjson")
        val store = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )

        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)
        telemetry.persistNow()
        assertTrue(queueFile.exists())

        for (i in 0 until Telemetry.PERSIST_EVERY) {
            telemetry.record(
                TelemetryEvent.make(
                    name = TelemetryEventName.NOTE_OPENED,
                    surface = TelemetrySurface.NOTES,
                    action = "open",
                    nowMs = 1_700_000_000_000L + i
                )
            )
        }
        assertTrue(deltaFile.exists())

        telemetry.setEnabled(false)
        assertFalse(queueFile.exists())
        assertFalse(deltaFile.exists())
        assertTrue(store.load().isEmpty())
    }

    @Test
    fun queueStoreAppendsDeltaSurvivesPartialLineCrashDeduplicatesAndCompactsAtThreshold() {
        val telemetryDir = File(tempFolder.root, "delta-telemetry")
        val queueFile = File(telemetryDir, "telemetry-queue.json")
        val deltaFile = File(telemetryDir, "telemetry-queue.json.ndjson")
        val store = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })

        fun makeEvent(index: Int): TelemetryEvent = TelemetryEvent.make(
            name = TelemetryEventName.NOTE_UPDATED,
            surface = TelemetrySurface.NOTES,
            action = "updated",
            nowMs = 1_700_000_000_000L + index
        ).copy(id = "00000000-0000-4000-8000-${index.toString().padStart(12, '0')}")

        val base = List(5) { makeEvent(it) }
        store.save(base)
        val baseModifiedBefore = queueFile.lastModified()

        // Append writes to delta without rewriting base.
        val batch1 = List(10) { makeEvent(5 + it) }
        store.append(batch1) { base + batch1 }
        assertTrue(deltaFile.exists())
        assertEquals(baseModifiedBefore, queueFile.lastModified())

        // Simulate duplicate ID overlap + truncated trailing line from a mid-write crash.
        deltaFile.appendText("${TelemetryJson.encodeToString(base.last())}\n{\"id\":\"truncated")
        val recovered = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> }).load()
        assertEquals((base + batch1).map { it.id }, recovered.map { it.id })
        // Repair during load compacts valid events into base JSON and removes the damaged delta file.
        assertFalse(deltaFile.exists())
        assertTrue(queueFile.exists())

        // Appending up to COMPACT_THRESHOLD writes delta below threshold and compacts at threshold.
        val all = ArrayList<TelemetryEvent>(recovered)
        val freshStore = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        freshStore.load()
        var nextId = 100
        val firstChunk = List(10) { makeEvent(nextId++) }
        all.addAll(firstChunk)
        assertTrue(freshStore.append(firstChunk) { all.takeLast(Telemetry.QUEUE_LIMIT) })
        assertTrue(deltaFile.exists())
        while (deltaFile.exists()) {
            val chunk = List(10) { makeEvent(nextId++) }
            all.addAll(chunk)
            freshStore.append(chunk) { all.takeLast(Telemetry.QUEUE_LIMIT) }
        }
        assertFalse(deltaFile.exists())
        assertTrue(queueFile.exists())
        assertEquals(all.takeLast(Telemetry.QUEUE_LIMIT).map { it.id }, freshStore.load().map { it.id })
    }

    @Test
    fun appendAfterTruncatedUnterminatedDeltaLinePreservesNewEventBeforeCompaction() {
        val telemetryDir = File(tempFolder.root, "truncated-append-telemetry").apply { mkdirs() }
        val queueFile = File(telemetryDir, "telemetry-queue.json")
        val deltaFile = File(telemetryDir, "telemetry-queue.json.ndjson")
        val oneEvent =
            TelemetryEvent.make(
                name = TelemetryEventName.NOTE_CREATED,
                surface = TelemetrySurface.NOTES,
                action = "created",
                nowMs = 1_700_000_000_001L
            ).copy(id = "11111111-1111-4111-8111-000000000001")

        // Case 1: direct append (without prior load) onto a truncated unterminated .ndjson line.
        deltaFile.writeText("{\"id\":\"truncated")
        val directStore = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        assertTrue(directStore.append(listOf(oneEvent)) { listOf(oneEvent) })
        val afterDirect = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> }).load()
        assertEquals(listOf(oneEvent.id), afterDirect.map { it.id })
        assertFalse(deltaFile.exists())

        // Case 2: load then append onto a previously truncated unterminated .ndjson line.
        val secondEvent = oneEvent.copy(id = "11111111-1111-4111-8111-000000000002")
        deltaFile.writeText("{\"id\":\"another-truncated-tail")
        val repairedStore = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        val loaded = repairedStore.load()
        assertEquals(listOf(oneEvent.id), loaded.map { it.id })
        assertFalse(deltaFile.exists())
        assertTrue(repairedStore.append(listOf(secondEvent)) { listOf(oneEvent, secondEvent) })
        val afterRepaired = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> }).load()
        assertEquals(listOf(oneEvent.id, secondEvent.id), afterRepaired.map { it.id })
    }

    @Test
    fun corruptOnlyDeltaFileIsDeletedOnDisabledLaunch() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val telemetryDir = File(tempFolder.root, "corrupt-only-delta").apply { mkdirs() }
        val queueFile = File(telemetryDir, "telemetry-queue.json")
        val deltaFile = File(telemetryDir, "telemetry-queue.json.ndjson")
        deltaFile.writeText("{\"id\":\"corrupt-only-unterminated")

        val store = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(testContext(), allowed = false, enabled = true, previousVersion = null)

        assertFalse("Corrupt-only delta file must be deleted on opt-out/disabled launch", deltaFile.exists())
        assertFalse(queueFile.exists())
        assertTrue(telemetry.pending().isEmpty())
    }

    @Test
    fun telemetryTracksUncompactedDeltaAcrossRestartAndThresholdCompaction() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val telemetryDir = File(tempFolder.root, "delta-tracking").apply { mkdirs() }
        val queueFile = File(telemetryDir, "telemetry-queue.json")
        val deltaFile = File(telemetryDir, "telemetry-queue.json.ndjson")

        val seeded =
            TelemetryEvent.make(
                name = TelemetryEventName.NOTE_OPENED,
                surface = TelemetrySurface.NOTES,
                action = "open",
                nowMs = 1_700_000_000_000L
            ).copy(id = "22222222-2222-4222-8222-000000000001")
        TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> }).append(listOf(seeded)) { listOf(seeded) }
        assertTrue(deltaFile.exists())
        assertFalse(queueFile.exists())

        // New Telemetry instance loads pre-existing valid delta; persistNow() compacts it.
        var saveCalls = 0
        val realStore = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        val countingStore =
            object : TelemetryQueueStorage {
                override fun load(): List<TelemetryEvent> = realStore.load()

                override fun save(events: List<TelemetryEvent>) {
                    saveCalls += 1
                    realStore.save(events)
                }

                override fun append(newEvents: List<TelemetryEvent>, snapshot: () -> List<TelemetryEvent>): Boolean =
                    realStore.append(newEvents, snapshot)

                override fun hasUncompactedDelta(): Boolean = realStore.hasUncompactedDelta()

                override fun hasPersistedFiles(): Boolean = realStore.hasPersistedFiles()
            }

        val telemetry =
            Telemetry(
                store = countingStore,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.persistNow()
        assertEquals(1, saveCalls)
        assertFalse(deltaFile.exists())
        assertTrue(queueFile.exists())

        // Recording exactly COMPACT_THRESHOLD events compacts inside append(); immediate persistNow() is a no-op.
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)
        // start() queued 1 event (app_started); record 499 more -> 500 total -> triggers compaction at 500th event.
        for (i in 0 until TelemetryQueueStore.COMPACT_THRESHOLD - 1) {
            telemetry.record(
                TelemetryEvent.make(
                    name = TelemetryEventName.NOTE_OPENED,
                    surface = TelemetrySurface.NOTES,
                    action = "open",
                    nowMs = 1_700_000_000_100L + i
                ).copy(id = "33333333-3333-4333-8333-${i.toString().padStart(12, '0')}")
            )
        }
        assertFalse(deltaFile.exists())
        val savesAfterCompaction = saveCalls
        telemetry.persistNow()
        assertEquals(
            "persistNow right after threshold compaction must not rewrite disk",
            savesAfterCompaction,
            saveCalls
        )
    }

    @Test
    fun partialFlushAfterReloadPersistsRemainingEvents() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val queueFile = File(tempFolder.root, "partial-flush/telemetry-queue.json")
        val store = TelemetryQueueStore(queueFile, log = Log.capturing { _, _ -> })
        val seeded =
            List(80) { i ->
                TelemetryEvent.make(
                    name = TelemetryEventName.NOTE_OPENED,
                    surface = TelemetrySurface.NOTES,
                    action = "open",
                    nowMs = 1_700_000_000_000L + i
                ).copy(id = "00000000-0000-4000-8000-${i.toString().padStart(12, '0')}")
            }
        store.save(seeded)

        val telemetry =
            Telemetry(
                store = store,
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(testContext(), allowed = true, enabled = true, previousVersion = null)
        // Flush 1st batch (50 accepted), 2nd batch returns RETRY_LATER.
        var batchCalls = 0
        telemetry.attach {
            batchCalls += 1
            if (batchCalls == 1) TelemetryDelivery.ACCEPTED else TelemetryDelivery.RETRY_LATER
        }
        telemetry.flush()

        // 80 seeded + 1 app_started - 50 sent = 31 remaining, durably saved to disk.
        assertEquals(31, telemetry.pending().size)
        assertEquals(31, store.load().size)
    }

    companion object {
        val ANDROID_BATCH_FIXTURE: String =
            """
            {
              "schemaVersion": 1,
              "installId": "11111111-1111-4111-8111-111111111111",
              "sessionId": "22222222-2222-4222-8222-222222222222",
              "appVersion": "0.1.0",
              "buildChannel": "production",
              "platform": "android",
              "arch": "arm64",
              "locale": "en-US",
              "timezoneOffsetMinutes": 180,
              "authState": "anonymous",
              "syncState": "disabled",
              "clientQueueDepth": 1,
              "events": [
                {
                  "id": "33333333-3333-4333-8333-333333333333",
                  "name": "app_started",
                  "occurredAt": "2026-05-01T12:00:00.000Z",
                  "surface": "app",
                  "action": "started",
                  "result": "success"
                }
              ]
            }
            """.trimIndent()
    }
}
