package com.memrynote.app.features.sync

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.BodyDrainSummary
import com.memrynote.core.SyncPhase
import com.memrynote.core.SyncProgress
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Suppress("LongParameterList", "TooManyFunctions")
class VaultFillStore(
    val filler: VaultFilling,
    private val telemetry: SyncTelemetry,
    private val mapping: ErrorMapping,
    private val scope: CoroutineScope,
    initialRegistryOutage: Boolean = false,
    initialForeground: Boolean = true,
    private val pause: suspend (Long) -> Unit = { durationMs -> delay(durationMs) },
    private val elapsedMs: () -> Long = { System.nanoTime() / NANOS_PER_MILLI },
    private val log: Log = Log.sync
) : AutoCloseable {
    private val _phase = MutableStateFlow<FillPhase>(FillPhase.Checking)
    val phase: StateFlow<FillPhase> = _phase.asStateFlow()

    private val _landed = MutableStateFlow(0)
    val landed: StateFlow<Int> = _landed.asStateFlow()

    private val _isPending = MutableStateFlow(true)
    val isPending: StateFlow<Boolean> = _isPending.asStateFlow()

    private val _strip = MutableStateFlow<SyncProgress?>(null)
    val strip: StateFlow<SyncProgress?> = _strip.asStateFlow()

    private val _isQuiet = MutableStateFlow(false)
    val isQuiet: StateFlow<Boolean> = _isQuiet.asStateFlow()

    private val _banner = MutableStateFlow<FillBanner>(FillBanner.None)
    val banner: StateFlow<FillBanner> = _banner.asStateFlow()

    private var registryOutage: Boolean = initialRegistryOutage
    private var retryOnTransientFailure = false
    private var hasRun = false
    private var isForeground: Boolean = initialForeground
    private var drained = false
    private var closed = false
    private var landedThrough: ULong = 0UL
    private var heard = 0
    private var quietAt: Int? = null
    private var quietJob: Job? = null
    private var drainJob: Job? = null

    fun begin() {
        if (hasRun || closed) return
        scope.launch { runBegin() }
    }

    fun retry() {
        if (closed || _phase.value !is FillPhase.Failed) return
        scope.launch { runRetry() }
    }

    fun setRegistryOutage(active: Boolean) {
        if (closed) return
        scope.launch { applyRegistryOutage(active) }
    }

    fun setForeground(active: Boolean) {
        if (closed) return
        scope.launch { applyForeground(active) }
    }

    @Suppress("TooGenericExceptionCaught")
    internal suspend fun runBegin() {
        if (hasRun || closed) return
        hasRun = true
        val complete =
            try {
                filler.isFirstSyncComplete()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                val mapped = mapping.userFacing(error)
                log.error("could not tell whether this vault has been synced", LogDetail.Code(mapped.code))
                updatePhase(FillPhase.Failed(mapped))
                null
            }
        when (complete) {
            null -> Unit

            true -> {
                log.info("this vault has already had its first sync")
                updatePhase(FillPhase.Filled)
                drain(showing = null)
            }

            false -> runFirstSync()
        }
    }

    internal suspend fun runRetry() {
        if (closed || _phase.value !is FillPhase.Failed) return
        runFirstSync()
    }

    internal suspend fun applyRegistryOutage(active: Boolean) {
        val cleared = registryOutage && !active
        registryOutage = active
        refreshDerived()
        if (active) {
            retryOnTransientFailure = false
        } else if (cleared) {
            when (val current = _phase.value) {
                is FillPhase.Filling -> retryOnTransientFailure = true

                is FillPhase.Failed -> if (isTransientOutage(current.error)) runRetry()

                FillPhase.Checking,
                is FillPhase.Draining,
                FillPhase.Filled -> Unit
            }
        }
    }

    internal suspend fun applyForeground(active: Boolean) {
        isForeground = active
        if (!active) {
            drainJob?.cancel()
            return
        }
        if (!hasRun || closed) return
        drain(showing = null)
    }

    override fun close() {
        closed = true
        drainJob?.cancel()
        drainJob = null
        quietJob?.cancel()
        quietJob = null
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun runFirstSync() {
        retryOnTransientFailure = false
        updatePhase(FillPhase.Filling(null))
        hear()
        val started = elapsedMs()
        log.notice("a first sync started")
        var carried: SyncProgress? = null
        try {
            val summary = filler.firstSync { progress -> report(progress) }
            val durationMs = (elapsedMs() - started).coerceAtLeast(0L)
            telemetry.bootstrapInteractive(summary, durationMs = durationMs)
            log.notice("a first sync finished", LogDetail.Count(summary.recordsApplied.toInt()))
            carried = _strip.value
            updatePhase(FillPhase.Filled)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping.userFacing(error)
            log.error("a first sync did not finish", LogDetail.Code(mapped.code))
            if (retryOnTransientFailure && !registryOutage && isTransientOutage(mapped)) {
                retryOnTransientFailure = false
                runFirstSync()
                return
            }
            updatePhase(FillPhase.Failed(mapped))
            cancelQuiet()
        }
        val elapsed = (elapsedMs() - started).coerceAtLeast(0L)
        log.notice("the first sync ran for", LogDetail.Milliseconds(elapsed))
        _landed.value += 1
        drain(showing = carried)
    }

    private fun canStartDrain(): Boolean = !closed && _phase.value is FillPhase.Filled && isForeground && !drained

    private suspend fun drain(showing: SyncProgress?) {
        while (true) {
            val running = drainJob
            if (running != null && running.isCancelled) {
                running.join()
            } else {
                break
            }
        }
        if (drainJob == null) {
            if (!canStartDrain()) return
            updatePhase(FillPhase.Draining(showing))
            hear()
            drainJob = scope.launch { drainRounds() }
        }
        drainJob?.join()
    }

    private suspend fun shouldContinueDrain(keepGoing: Boolean): Boolean =
        keepGoing && isForeground && !closed && currentCoroutineContext().isActive

    private suspend fun drainRounds() {
        var pulled = 0
        var idleMs = 0L
        var keepGoing = true
        try {
            while (shouldContinueDrain(keepGoing)) {
                val round = fetchDrainRound()
                if (round == null) {
                    keepGoing = false
                } else {
                    pulled += round.documents.toInt()
                    val nextIdle = handleDrainRound(round.documents, round.remaining, idleMs)
                    if (nextIdle == null) {
                        keepGoing = false
                    } else {
                        idleMs = nextIdle
                    }
                }
            }
        } finally {
            if (pulled > 0) {
                log.notice("the body drain pulled", LogDetail.Count(pulled))
            }
            if (_phase.value is FillPhase.Draining) {
                updatePhase(FillPhase.Filled)
            }
            cancelQuiet()
            drainJob = null
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun fetchDrainRound(): BodyDrainSummary? = try {
        filler.drainBodies { progress -> reportDrain(progress) }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping.userFacing(error)
        log.error("a body drain round did not finish", LogDetail.Code(mapped.code))
        null
    }

    private suspend fun handleDrainRound(documents: UInt, remaining: UInt, idleMs: Long): Long? = when {
        remaining == 0u -> {
            drained = true
            log.notice("the body drain ended")
            null
        }

        documents > 0u -> 0L

        idleMs > LONGEST_HOLD_MS -> {
            log.notice("the body drain paused", LogDetail.Count(remaining.toInt()))
            null
        }

        else -> waitAfterEmptyDrain(idleMs)
    }

    private suspend fun waitAfterEmptyDrain(idleMs: Long): Long? {
        val waitMs = idleMs.coerceAtLeast(FIRST_RETRY_MS).coerceAtMost(LONGEST_RETRY_MS)
        updatePhase(FillPhase.Filled)
        pause(waitMs)
        return if (!isForeground || closed) {
            null
        } else {
            updatePhase(FillPhase.Draining(null))
            idleMs + waitMs
        }
    }

    private fun report(progress: SyncProgress) {
        val current = _phase.value as? FillPhase.Filling ?: return
        val previous = current.progress
        if (previous?.phase != progress.phase) {
            logReached(progress)
        }
        val landedAgain = shouldBumpLanded(previous, progress)
        updatePhase(FillPhase.Filling(if (progress.phase == SyncPhase.DONE) previous else progress))
        hear()
        if (landedAgain) {
            _landed.value += 1
        }
    }

    private fun reportDrain(progress: SyncProgress) {
        if (_phase.value !is FillPhase.Draining) return
        updatePhase(FillPhase.Draining(progress))
        hear()
    }

    private fun logReached(progress: SyncProgress) {
        val count = (progress.total ?: progress.completed).toInt()
        when (progress.phase) {
            SyncPhase.RECORDS -> log.notice("the first sync is pulling records", LogDetail.Count(count))
            SyncPhase.BODIES -> log.notice("the first sync is pulling bodies", LogDetail.Count(count))
            SyncPhase.DONE -> log.notice("the first sync is finishing", LogDetail.Count(count))
        }
    }

    private fun shouldBumpLanded(previous: SyncProgress?, progress: SyncProgress): Boolean {
        val bumped: Boolean
        if (previous?.phase != progress.phase) {
            landedThrough = 0UL
            bumped = true
        } else {
            val reachedStride =
                progress.phase == SyncPhase.RECORDS &&
                    (progress.completed >= landedThrough + LANDED_STRIDE || progress.completed == progress.total)
            if (reachedStride) {
                landedThrough = progress.completed
            }
            bumped = reachedStride
        }
        return bumped
    }

    private fun hear() {
        heard += 1
        quietJob?.cancel()
        val mark = heard
        refreshDerived()
        quietJob =
            scope.launch {
                pause(QUIET_AFTER_MS)
                quietAt = mark
                refreshDerived()
            }
    }

    private fun cancelQuiet() {
        quietJob?.cancel()
        quietJob = null
        quietAt = null
        refreshDerived()
    }

    private fun updatePhase(next: FillPhase) {
        _phase.value = next
        refreshDerived()
    }

    private fun refreshDerived() {
        val current = _phase.value
        _isPending.value =
            when (current) {
                FillPhase.Checking,
                is FillPhase.Filling -> true

                is FillPhase.Draining,
                FillPhase.Filled,
                is FillPhase.Failed -> false
            }
        val nextStrip =
            when (current) {
                is FillPhase.Filling -> current.progress?.takeIf { it.phase != SyncPhase.DONE }

                is FillPhase.Draining -> current.progress?.takeIf { it.phase != SyncPhase.DONE }

                FillPhase.Checking,
                FillPhase.Filled,
                is FillPhase.Failed -> null
            }
        _strip.value = nextStrip
        _isQuiet.value = nextStrip != null && quietAt == heard
        _banner.value = FillBanner.resolve(phase = current, registryOutage = registryOutage)
    }

    companion object {
        const val QUIET_AFTER_MS = 10_000L
        const val FIRST_RETRY_MS = 3_000L
        const val LONGEST_RETRY_MS = 60_000L
        const val LONGEST_HOLD_MS = 600_000L
        const val LANDED_STRIDE: ULong = 500UL
        private const val NANOS_PER_MILLI = 1_000_000L

        fun isTransientOutage(error: UserFacingError): Boolean = FillBanner.isTransientOutage(error)
    }
}
