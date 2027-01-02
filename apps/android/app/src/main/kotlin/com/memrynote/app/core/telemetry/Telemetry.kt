package com.memrynote.app.core.telemetry

import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.LogSubsystem
import com.memrynote.core.TelemetryDelivery
import kotlin.math.round
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

fun interface TelemetrySending {
    suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery
}

fun interface TelemetryClock {
    fun nowMs(): Long
}

@Suppress("TooManyFunctions")
class Telemetry(
    private val store: TelemetryQueueStorage,
    private val scope: CoroutineScope,
    private val clock: TelemetryClock = TelemetryClock { System.currentTimeMillis() },
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
    private val log: Log = Log.app
) {
    private val queue = ArrayDeque<TelemetryEvent>()
    private var loaded = false
    private var allowed = false
    private var userEnabled = false
    private var enabled = false
    private var context: TelemetryContext? = null
    private var sender: TelemetrySending? = null
    private var paused = false
    private var authState: TelemetryAuthState = TelemetryAuthState.ANONYMOUS
    private var syncState: TelemetrySyncState = TelemetrySyncState.UNKNOWN
    private var flushing = false
    private var unsaved = 0
    private var queueDirty = false
    private var persistedNonEmpty = false
    private var hasUncompactedDelta = false
    private var flushLoop: Job? = null
    private var activeSinceMs: Long? = null

    suspend fun start(context: TelemetryContext, allowed: Boolean, enabled: Boolean, previousVersion: String?) =
        withContext(dispatcher) {
            ensureLoaded()
            this@Telemetry.context = context
            this@Telemetry.allowed = allowed
            applyEnabled(enabled)
            recordInternal(
                TelemetryEvent.make(
                    name = TelemetryEventName.APP_STARTED,
                    surface = TelemetrySurface.APP,
                    action = "started",
                    result = TelemetryResult.SUCCESS,
                    nowMs = clock.nowMs()
                )
            )
            if (previousVersion != null && previousVersion != context.appVersion) {
                recordInternal(
                    TelemetryEvent.make(
                        name = TelemetryEventName.APP_UPDATE_INSTALLED,
                        surface = TelemetrySurface.UPDATER,
                        action = "installed",
                        result = TelemetryResult.SUCCESS,
                        nowMs = clock.nowMs()
                    ).copy(
                        dimensions = TelemetryEvent.dimension(TelemetryDimensionKey.FROM_VERSION, previousVersion)
                    )
                )
            }
        }

    suspend fun attach(sender: TelemetrySending?) = withContext(dispatcher) {
        paused = sender == null
        activeSinceMs = activeSinceMs?.let { clock.nowMs() }
        this@Telemetry.sender = sender
    }

    suspend fun setAllowed(allowed: Boolean) = withContext(dispatcher) {
        ensureLoaded()
        this@Telemetry.allowed = allowed
        applyEnabled(userEnabled)
    }

    suspend fun setEnabled(on: Boolean) = withContext(dispatcher) {
        ensureLoaded()
        applyEnabled(on)
    }

    suspend fun setAuthState(state: TelemetryAuthState) = withContext(dispatcher) {
        authState = state
    }

    suspend fun setSyncState(state: TelemetrySyncState) = withContext(dispatcher) {
        if (!paused) syncState = state
    }

    @Suppress("LongParameterList")
    fun track(
        name: TelemetryEventName,
        surface: TelemetrySurface,
        action: String,
        objectType: String? = null,
        source: String? = null,
        result: TelemetryResult? = null,
        errorCode: ErrorCode? = null,
        dimension: Pair<TelemetryDimensionKey, String>? = null,
        metrics: TelemetryMetrics? = null,
        failure: TelemetryFailure? = null
    ) {
        if (!SAFE_TOKEN.matches(action)) {
            log.debug("telemetry action token rejected")
            return
        }
        val safeObjectType = validateOptionalToken(objectType)
        val safeSource = validateOptionalToken(source)
        val event =
            TelemetryEvent.make(
                name = name,
                surface = surface,
                action = action,
                result = result,
                nowMs = clock.nowMs()
            ).copy(
                objectType = safeObjectType,
                source = safeSource,
                errorCode = errorCode?.text,
                dimensions = dimension?.let { (k, v) -> TelemetryEvent.dimension(k, v) },
                metrics = metrics,
                failure = failure
            )
        scope.launch(dispatcher) {
            ensureLoaded()
            recordInternal(event)
        }
    }

    fun logged(message: String, code: ErrorCode?, subsystem: LogSubsystem) {
        val event =
            TelemetryEvent.make(
                name = TelemetryEventName.APP_ERROR_SEEN,
                surface = subsystem.telemetrySurface,
                action = "error",
                result = TelemetryResult.FAILED,
                nowMs = clock.nowMs()
            ).copy(
                source = subsystem.tagSuffix,
                errorCode = code?.text ?: TelemetryEvent.errorCodeFor(message),
                error = TelemetryErrorDetail(message = message)
            )
        scope.launch(dispatcher) {
            ensureLoaded()
            recordInternal(event)
        }
    }

    suspend fun record(event: TelemetryEvent) = withContext(dispatcher) {
        ensureLoaded()
        recordInternal(event)
    }

    suspend fun becameActive() = withContext(dispatcher) {
        ensureLoaded()
        activeSinceMs = clock.nowMs()
        if (flushLoop?.isActive != true) {
            flushLoop =
                scope.launch(dispatcher) {
                    while (isActive) {
                        delay(FLUSH_INTERVAL_MS)
                        tickInternal()
                    }
                }
        }
    }

    suspend fun becameInactive() = withContext(dispatcher) {
        ensureLoaded()
        flushLoop?.cancel()
        flushLoop = null
        reportActiveTimeInternal()
        activeSinceMs = null
        recordInternal(
            TelemetryEvent.make(
                name = TelemetryEventName.APP_BACKGROUNDED,
                surface = TelemetrySurface.APP,
                action = "backgrounded",
                nowMs = clock.nowMs()
            )
        )
        persistInternal()
        flushInternal()
    }

    suspend fun flush() = withContext(dispatcher) {
        ensureLoaded()
        flushInternal()
    }

    suspend fun persistNow() = withContext(dispatcher) {
        ensureLoaded()
        persistInternal()
    }

    suspend fun pending(): List<TelemetryEvent> = withContext(dispatcher) {
        ensureLoaded()
        queue.toList()
    }

    private fun ensureLoaded() {
        if (loaded) return
        loaded = true
        val initial = store.load().takeLast(QUEUE_LIMIT)
        queue.addAll(initial)
        hasUncompactedDelta = store.hasUncompactedDelta()
        persistedNonEmpty = initial.isNotEmpty() || store.hasPersistedFiles()
    }

    private fun applyEnabled(on: Boolean) {
        userEnabled = on
        enabled = allowed && on
        if (!enabled) {
            val hadData = queue.isNotEmpty() || persistedNonEmpty || hasUncompactedDelta
            queue.clear()
            unsaved = 0
            queueDirty = false
            hasUncompactedDelta = false
            if (hadData) {
                persistedNonEmpty = false
                store.save(emptyList())
            }
        }
    }

    private fun validateOptionalToken(token: String?): String? {
        if (token == null) return null
        return if (SAFE_TOKEN.matches(token)) {
            token
        } else {
            log.debug("telemetry token rejected")
            null
        }
    }

    private fun recordInternal(event: TelemetryEvent) {
        if (!enabled || paused) return
        queue.addLast(event)
        while (queue.size > QUEUE_LIMIT) {
            queue.removeFirst()
        }
        queueDirty = true
        unsaved += 1
        if (unsaved >= PERSIST_EVERY) {
            appendUnsavedInternal()
        }
    }

    private suspend fun tickInternal() {
        val since = activeSinceMs
        if (since != null && clock.nowMs() - since >= HEARTBEAT_INTERVAL_MS) {
            reportActiveTimeInternal()
        }
        flushInternal()
    }

    private fun reportActiveTimeInternal() {
        val since = activeSinceMs ?: return
        val now = clock.nowMs()
        val seconds = round((now - since) / MILLIS_PER_SECOND)
        activeSinceMs = now
        if (seconds < 1.0) return
        recordInternal(
            TelemetryEvent.make(
                name = TelemetryEventName.APP_ACTIVE_HEARTBEAT,
                surface = TelemetrySurface.APP,
                action = "heartbeat",
                nowMs = now
            ).copy(metrics = TelemetryMetrics(activeSeconds = seconds))
        )
    }

    private suspend fun flushInternal() {
        val activeContext = context
        val activeSender = sender
        val ready = enabled && !flushing
        if (!ready || activeContext == null || activeSender == null) return
        flushing = true
        try {
            drainQueue(activeContext, activeSender)
        } finally {
            flushing = false
        }
    }

    private suspend fun drainQueue(activeContext: TelemetryContext, activeSender: TelemetrySending) {
        var shouldContinue = true
        while (shouldContinue && queue.isNotEmpty()) {
            val events = queue.take(BATCH_LIMIT)
            val batch =
                TelemetryBatch(
                    context = activeContext,
                    authState = authState,
                    syncState = syncState,
                    queueDepth = queue.size,
                    events = events
                )
            val body = encodeBatch(batch)
            if (body == null) {
                log.error("telemetry batch did not encode")
                removeSent(events)
            } else {
                shouldContinue = deliverBatch(activeSender, body, events)
            }
        }
        persistInternal()
    }

    private fun encodeBatch(batch: TelemetryBatch): ByteArray? = try {
        TelemetryJson.encodeToString(batch).toByteArray(Charsets.UTF_8)
    } catch (_: SerializationException) {
        null
    }

    private suspend fun deliverBatch(
        activeSender: TelemetrySending,
        body: ByteArray,
        events: List<TelemetryEvent>
    ): Boolean = when (activeSender.sendTelemetry(body)) {
        TelemetryDelivery.RETRY_LATER -> false

        TelemetryDelivery.REJECTED -> {
            log.notice("telemetry batch rejected", LogDetail.Count(events.size))
            removeSent(events)
            true
        }

        TelemetryDelivery.ACCEPTED -> {
            removeSent(events)
            true
        }
    }

    private fun removeSent(events: List<TelemetryEvent>) {
        val sentIds = events.mapTo(HashSet(events.size)) { it.id }
        if (queue.removeAll { it.id in sentIds }) {
            queueDirty = true
        }
    }

    private fun appendUnsavedInternal() {
        val count = minOf(unsaved, queue.size)
        unsaved = 0
        if (count <= 0) return
        val startIndex = queue.size - count
        val newEvents = ArrayList<TelemetryEvent>(count)
        for (index in startIndex until queue.size) {
            newEvents.add(queue[index])
        }
        val stillUncompacted = store.append(newEvents) { queue.toList() }
        queueDirty = false
        persistedNonEmpty = true
        hasUncompactedDelta = stillUncompacted
    }

    private fun persistInternal() {
        if (queue.isEmpty()) {
            unsaved = 0
            queueDirty = false
            hasUncompactedDelta = false
            if (persistedNonEmpty) {
                persistedNonEmpty = false
                store.save(emptyList())
            }
            return
        }
        if (!queueDirty && !hasUncompactedDelta && persistedNonEmpty) return
        unsaved = 0
        queueDirty = false
        hasUncompactedDelta = false
        persistedNonEmpty = true
        store.save(queue.toList())
    }

    companion object {
        const val QUEUE_LIMIT = 500
        const val BATCH_LIMIT = 50
        const val FLUSH_INTERVAL_MS = 30_000L
        const val HEARTBEAT_INTERVAL_MS = 300_000L
        const val PERSIST_EVERY = 10
        private const val MILLIS_PER_SECOND = 1000.0
        private val SAFE_TOKEN = Regex("^[a-z][a-z0-9_]{0,63}$")
    }
}
