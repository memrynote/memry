package com.memrynote.app.core

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow

enum class CoreEventTopic {
    SECURE_STORE_LOCKED,
    STORAGE,
    REALTIME_SOCKET,
    REACHABILITY,
    CAPTURE_PERMISSION,
    PROCESS_LIFECYCLE
}

sealed interface CoreEventScope {
    data object App : CoreEventScope

    data class Vault(val id: String) : CoreEventScope

    data class Document(val id: String) : CoreEventScope
}

data class CoreEvent(val topic: CoreEventTopic, val scope: CoreEventScope = CoreEventScope.App)

fun interface CoreEventEmitter {
    fun emit(event: CoreEvent)
}

class CoreEvents {
    private val channel =
        Channel<CoreEvent>(
            capacity = BUFFER_CAPACITY,
            onBufferOverflow = BufferOverflow.DROP_OLDEST
        )
    private val consumed = AtomicBoolean(false)

    val emitter: CoreEventEmitter = CoreEventEmitter { event ->
        channel.trySend(event)
    }

    fun consume(): Flow<CoreEvent>? = if (consumed.compareAndSet(false, true)) {
        channel.receiveAsFlow()
    } else {
        null
    }

    fun finish() {
        channel.close()
    }

    companion object {
        const val BUFFER_CAPACITY = 256
    }
}
