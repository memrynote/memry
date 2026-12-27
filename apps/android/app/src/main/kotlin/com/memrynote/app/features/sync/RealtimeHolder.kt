package com.memrynote.app.features.sync

import com.memrynote.app.core.Log
import com.memrynote.core.AppPhase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

class RealtimeHolder(
    private val filler: VaultFilling?,
    private val requestSync: () -> Unit,
    private val phase: StateFlow<AppPhase>,
    private val firstSyncPending: StateFlow<Boolean>,
    private val scope: CoroutineScope,
    private val log: Log = Log.sync
) : AutoCloseable {
    private val lock = Any()
    private var watchJob: Job? = null
    private var activeSession: VaultRealtimeSession? = null
    private var closed = false

    fun start() {
        if (filler == null) return
        synchronized(lock) {
            if (watchJob != null || closed) return
            watchJob =
                scope.launch {
                    combine(phase, firstSyncPending) { currentPhase, pending ->
                        currentPhase == AppPhase.FOREGROUND && !pending
                    }.distinctUntilChanged().collect { shouldRun ->
                        if (shouldRun) {
                            openSocket()
                        } else {
                            stopSocket()
                        }
                    }
                }
        }
    }

    private fun openSocket() {
        val activeFiller = filler ?: return
        var session: VaultRealtimeSession? = null
        var previous: VaultRealtimeSession? = null
        synchronized(lock) {
            if (!closed) {
                previous = activeSession
                session = activeFiller.realtime(onChanges = requestSync)
                activeSession = session
            }
        }
        previous?.stop()
        val opened = session ?: return
        // Never cancel this coroutine: cancelling a UniFFI future drops the socket without a close frame.
        // Leaving the foreground calls session.stop(), which causes session.run() to return false cleanly.
        scope.launch {
            val terminal =
                try {
                    opened.run()
                } finally {
                    synchronized(lock) {
                        if (activeSession === opened) {
                            activeSession = null
                        }
                    }
                }
            if (terminal) {
                log.notice("realtime socket stopped for good")
                requestSync()
            }
        }
    }

    private fun stopSocket() {
        val current =
            synchronized(lock) {
                val held = activeSession
                activeSession = null
                held
            }
        current?.stop()
    }

    override fun close() {
        val job: Job?
        val session: VaultRealtimeSession?
        synchronized(lock) {
            if (closed) return
            closed = true
            job = watchJob
            watchJob = null
            session = activeSession
            activeSession = null
        }
        job?.cancel()
        session?.stop()
    }
}
