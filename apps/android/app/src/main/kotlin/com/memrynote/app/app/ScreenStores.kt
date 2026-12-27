package com.memrynote.app.app

import androidx.annotation.MainThread
import androidx.compose.runtime.staticCompositionLocalOf

val LocalScreenStoreOwner =
    staticCompositionLocalOf<Any> {
        error("screenStore called outside a navigation entry")
    }

class ScreenStores : AutoCloseable {
    private val stores = mutableMapOf<Any, MutableMap<String, Any>>()
    private var closed = false

    @MainThread
    fun <T : Any> get(owner: Any, key: String, create: () -> T): T {
        check(!closed) { "screen stores closed" }
        val store = stores.getOrPut(owner) { mutableMapOf() }.getOrPut(key, create)
        // Each key prefix names one store class.
        @Suppress("UNCHECKED_CAST")
        return store as T
    }

    @MainThread
    fun release(owner: Any) {
        val held = stores.remove(owner)?.values ?: return
        closeAll(held)
    }

    @MainThread
    override fun close() {
        if (closed) return
        closed = true
        val held = stores.values.flatMap { it.values }
        stores.clear()
        closeAll(held)
    }

    private fun closeAll(held: Collection<Any>) {
        var failure: Exception? = null
        for (store in held) {
            if (store !is AutoCloseable) continue
            try {
                store.close()
            } catch (
                // Every remaining store must still close even if one store throws an arbitrary Exception.
                @Suppress("TooGenericExceptionCaught")
                error: Exception
            ) {
                val first = failure
                if (first == null) {
                    failure = error
                } else if (first !== error) {
                    first.addSuppressed(error)
                }
            }
        }
        failure?.let { throw it }
    }
}
