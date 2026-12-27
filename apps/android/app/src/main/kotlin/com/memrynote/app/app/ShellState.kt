package com.memrynote.app.app

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.CoreEvents
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.SecureStoreException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

enum class SecureStoreAvailability {
    READABLE,
    LOCKED,
    UNDETERMINED
}

fun interface SecureStoreProbe {
    fun availability(): SecureStoreAvailability
}

class ShellState(
    private val probe: SecureStoreProbe,
    private val mapping: ErrorMapping,
    private val probeDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.app
) {
    enum class Outcome {
        FINISHED,
        CANCELLED,
        UNAVAILABLE
    }

    private val events = CoreEvents()

    val emitter: CoreEventEmitter
        get() = events.emitter

    private val availabilityState = MutableStateFlow(SecureStoreAvailability.UNDETERMINED)
    val secureStore: StateFlow<SecureStoreAvailability> = availabilityState.asStateFlow()

    private val noticeState = MutableStateFlow<UserFacingError?>(null)
    val secureStoreNotice: StateFlow<UserFacingError?> = noticeState.asStateFlow()

    suspend fun consume(): Outcome {
        val stream = events.consume()
        if (stream == null) {
            log.fault("the event hub was already consumed, so this instance publishes nothing")
            return Outcome.UNAVAILABLE
        }
        return try {
            stream.collect { event -> handle(event) }
            Outcome.FINISHED
        } catch (_: CancellationException) {
            Outcome.CANCELLED
        }
    }

    fun foregrounded() {
        emitter.emit(CoreEvent(CoreEventTopic.PROCESS_LIFECYCLE))
    }

    fun finish() {
        events.finish()
    }

    private suspend fun handle(event: CoreEvent) {
        when (event.topic) {
            CoreEventTopic.SECURE_STORE_LOCKED,
            CoreEventTopic.PROCESS_LIFECYCLE -> {
                val availability = withContext(probeDispatcher) { probe.availability() }
                log.debug("secure store probed")
                availabilityState.value = availability
                noticeState.value =
                    if (availability == SecureStoreAvailability.LOCKED) {
                        mapping.userFacing(SecureStoreException.Locked())
                    } else {
                        null
                    }
            }

            CoreEventTopic.STORAGE,
            CoreEventTopic.CAPTURE_PERMISSION,
            CoreEventTopic.REALTIME_SOCKET,
            CoreEventTopic.REACHABILITY -> Unit
        }
    }
}
