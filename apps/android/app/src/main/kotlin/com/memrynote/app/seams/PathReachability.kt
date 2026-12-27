package com.memrynote.app.seams

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.Log
import com.memrynote.core.Reachability
import com.memrynote.core.ReachabilityObserver
import com.memrynote.core.Reachable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class PathReachability(
    private val emitter: CoreEventEmitter,
    private val source: NetworkPathSource,
    private val log: Log = Log.transport
) : Reachability {
    private val lock = Any()
    private var currentReachable: Reachable = classify(source.current())
    private var observer: ReachabilityObserver? = null

    private val stateFlow = MutableStateFlow(currentReachable)
    val state: StateFlow<Reachable> = stateFlow.asStateFlow()

    init {
        source.start { path -> pathChanged(path) }
    }

    override fun current(): Reachable = synchronized(lock) { currentReachable }

    override fun observe(observer: ReachabilityObserver) {
        synchronized(lock) {
            this.observer = observer
        }
    }

    fun close() {
        source.cancel()
        synchronized(lock) {
            observer = null
        }
    }

    private fun pathChanged(path: ObservedPath?) {
        val next = classify(path)
        val activeObserver: ReachabilityObserver?
        val changed =
            synchronized(lock) {
                if (currentReachable == next) {
                    activeObserver = null
                    false
                } else {
                    currentReachable = next
                    activeObserver = observer
                    true
                }
            }
        if (!changed) return

        logTransition(next)
        activeObserver?.onChange(next)
        stateFlow.value = next
        emitter.emit(CoreEvent(CoreEventTopic.REACHABILITY))
    }

    private fun logTransition(next: Reachable) {
        when (next) {
            Reachable.OFFLINE -> log.notice("network path became offline")
            Reachable.WIFI -> log.notice("network path became unmetered")
            Reachable.CELLULAR -> log.notice("network path became metered")
        }
    }

    companion object {
        val UNKNOWN_PATH: Reachable = Reachable.CELLULAR

        fun classify(path: ObservedPath?): Reachable = when {
            path == null || !path.hasInternet -> Reachable.OFFLINE
            path.isMetered -> Reachable.CELLULAR
            path.hasUnmeteredTransport -> Reachable.WIFI
            else -> UNKNOWN_PATH
        }
    }
}
