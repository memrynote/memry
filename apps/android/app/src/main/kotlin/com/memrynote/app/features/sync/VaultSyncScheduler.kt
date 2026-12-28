package com.memrynote.app.features.sync

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

@Suppress("LongParameterList", "TooManyFunctions")
class VaultSyncScheduler(
    private val filler: VaultFilling?,
    private val redriver: AttachmentRedriver?,
    private val signals: VaultSignals,
    private val mapping: () -> ErrorMapping,
    private val scope: CoroutineScope,
    private val debounceMs: Long = DEFAULT_DEBOUNCE_MS,
    private val onRemoteChanges: () -> Unit = {},
    private val syncLog: Log = Log.sync,
    private val coreLog: Log = Log.core
) : AutoCloseable {
    private val stateLock = Any()
    private val wake = Channel<Unit>(capacity = Channel.CONFLATED)
    private val nextPassWaiters = mutableListOf<CompletableDeferred<Unit>>()
    private val drainWaiters = mutableListOf<CompletableDeferred<Unit>>()

    private var started = false
    private var closed = false
    private var running = false
    private var immediatePending = false
    private var debouncedPending = false
    private var debounceGeneration = 0L
    private var loopJob: Job? = null
    private var debounceJob: Job? = null

    private val _passes = MutableStateFlow(0)
    val passes: StateFlow<Int> = _passes.asStateFlow()

    private val _remoteChanges = MutableStateFlow(0)
    val remoteChanges: StateFlow<Int> = _remoteChanges.asStateFlow()

    private val _isSyncing = MutableStateFlow(false)
    val isSyncing: StateFlow<Boolean> = _isSyncing.asStateFlow()

    private val _finished =
        MutableSharedFlow<Boolean>(
            extraBufferCapacity = SIGNAL_BUFFER_CAPACITY,
            onBufferOverflow = BufferOverflow.DROP_OLDEST
        )
    val finished: SharedFlow<Boolean> = _finished.asSharedFlow()

    private val _failures =
        MutableSharedFlow<UserFacingError>(
            extraBufferCapacity = SIGNAL_BUFFER_CAPACITY,
            onBufferOverflow = BufferOverflow.DROP_OLDEST
        )
    val failures: SharedFlow<UserFacingError> = _failures.asSharedFlow()

    fun hasPendingWork(): Boolean = synchronized(stateLock) {
        !closed && (running || immediatePending || debouncedPending)
    }

    fun start() {
        if (filler == null) return
        val shouldStart =
            synchronized(stateLock) {
                if (started || closed) {
                    false
                } else {
                    started = true
                    immediatePending = true
                    debouncedPending = false
                    debounceGeneration += 1
                    true
                }
            }
        if (!shouldStart) return
        ensureLoopStarted()
        wake.trySend(Unit)
    }

    fun request() {
        if (filler == null) return
        val generation: Long? =
            synchronized(stateLock) {
                when {
                    closed -> null

                    !started -> {
                        debouncedPending = true
                        null
                    }

                    running -> {
                        debouncedPending = true
                        null
                    }

                    else -> {
                        debouncedPending = true
                        debounceGeneration += 1
                        debounceGeneration
                    }
                }
            }
        if (generation != null) {
            scheduleDebounce(generation)
        }
    }

    suspend fun syncNow() {
        if (filler == null) return
        val waiter = CompletableDeferred<Unit>()
        val accepted =
            synchronized(stateLock) {
                if (closed) {
                    false
                } else {
                    started = true
                    immediatePending = true
                    debouncedPending = false
                    debounceGeneration += 1
                    nextPassWaiters.add(waiter)
                    true
                }
            }
        if (!accepted) return
        debounceJob?.cancel()
        ensureLoopStarted()
        wake.trySend(Unit)
        waiter.await()
    }

    private fun isIdleLocked(): Boolean = !running && !immediatePending && !debouncedPending

    private fun shouldFireDebouncedLocked(generation: Long): Boolean =
        !closed && started && generation == debounceGeneration && debouncedPending

    suspend fun drain() {
        if (filler == null) return
        val waiter: CompletableDeferred<Unit>?
        var shouldWake = false
        synchronized(stateLock) {
            if (closed || isIdleLocked()) {
                waiter = null
            } else {
                if (debouncedPending) {
                    started = true
                    debouncedPending = false
                    immediatePending = true
                    debounceGeneration += 1
                    shouldWake = true
                }
                waiter = CompletableDeferred<Unit>().also { drainWaiters.add(it) }
            }
        }
        if (shouldWake) {
            debounceJob?.cancel()
            ensureLoopStarted()
            wake.trySend(Unit)
        }
        waiter?.await()
    }

    override fun close() {
        val pendingWaiters: List<CompletableDeferred<Unit>>
        synchronized(stateLock) {
            if (closed) return
            closed = true
            immediatePending = false
            debouncedPending = false
            debounceGeneration += 1
            pendingWaiters = nextPassWaiters.toList() + drainWaiters.toList()
            nextPassWaiters.clear()
            drainWaiters.clear()
        }
        debounceJob?.cancel()
        debounceJob = null
        loopJob?.cancel()
        loopJob = null
        wake.close()
        for (waiter in pendingWaiters) {
            waiter.complete(Unit)
        }
    }

    private fun ensureLoopStarted() {
        synchronized(stateLock) {
            if (loopJob != null || closed) return
            loopJob = scope.launch { runLoop() }
        }
    }

    private fun scheduleDebounce(generation: Long) {
        debounceJob?.cancel()
        debounceJob =
            scope.launch {
                delay(debounceMs)
                val shouldRun =
                    synchronized(stateLock) {
                        if (!shouldFireDebouncedLocked(generation)) {
                            false
                        } else {
                            debouncedPending = false
                            immediatePending = true
                            true
                        }
                    }
                if (shouldRun) {
                    ensureLoopStarted()
                    wake.trySend(Unit)
                }
            }
    }

    private suspend fun runLoop() {
        while (true) {
            val activeWaiters = claimNextPass()
            if (activeWaiters != null) {
                executePass(activeWaiters)
            } else {
                val received = wake.receiveCatching()
                if (received.isClosed) return
            }
        }
    }

    private fun claimNextPass(): List<CompletableDeferred<Unit>>? = synchronized(stateLock) {
        if (closed || !immediatePending) {
            null
        } else {
            immediatePending = false
            running = true
            val claimed = nextPassWaiters.toList()
            nextPassWaiters.clear()
            claimed
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun executePass(waiters: List<CompletableDeferred<Unit>>) {
        val activeFiller = filler ?: return
        _isSyncing.value = true
        var reached = false
        var hadRemoteChanges = false
        try {
            val pass = activeFiller.syncNow()
            hadRemoteChanges = pass.pulled > 0u || pass.deleted > 0u || pass.bodies > 0u
            syncLog.info("task sync pass pulled", LogDetail.Count(pass.pulled.toInt()))
            syncLog.info("task sync pass pushed", LogDetail.Count(pass.pushed.toInt()))
            if (pass.rejected > 0u) {
                syncLog.error("task sync pass rejected", LogDetail.Count(pass.rejected.toInt()))
            }
            if (pass.pending > 0u) {
                syncLog.info("task sync pass left pending", LogDetail.Count(pass.pending.toInt()))
            }
            _finished.tryEmit(true)
            reached = true
        } catch (cancelled: CancellationException) {
            completePass(waiters)
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            coreLog.error("a task operation failed", LogDetail.Code(mapped.code))
            if (mapped.isUserVisible) {
                _failures.tryEmit(mapped)
            }
            _finished.tryEmit(false)
        }
        if (hadRemoteChanges) {
            _remoteChanges.value += 1
            onRemoteChanges()
        }
        _passes.value += 1
        signals.emitIndexRequested()
        completePass(waiters)
        if (reached && redriver != null) {
            scope.launch { redriver.redrive() }
        }
    }

    private fun completePass(waiters: List<CompletableDeferred<Unit>>) {
        val followUpGeneration: Long?
        val idleDrainWaiters: List<CompletableDeferred<Unit>>
        synchronized(stateLock) {
            running = false
            followUpGeneration =
                if (!closed && !immediatePending && debouncedPending) {
                    debounceGeneration += 1
                    debounceGeneration
                } else {
                    null
                }
            idleDrainWaiters =
                if (!immediatePending && !debouncedPending) {
                    drainWaiters.toList().also { drainWaiters.clear() }
                } else {
                    emptyList()
                }
        }
        _isSyncing.value = false
        for (waiter in waiters) {
            waiter.complete(Unit)
        }
        for (waiter in idleDrainWaiters) {
            waiter.complete(Unit)
        }
        if (followUpGeneration != null) {
            scheduleDebounce(followUpGeneration)
        }
    }

    companion object {
        const val DEFAULT_DEBOUNCE_MS = 400L
        private const val SIGNAL_BUFFER_CAPACITY = 16
    }
}
