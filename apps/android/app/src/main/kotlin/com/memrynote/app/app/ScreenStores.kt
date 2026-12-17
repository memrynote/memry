package com.memrynote.app.app

import androidx.annotation.MainThread
import androidx.compose.runtime.staticCompositionLocalOf
import java.util.IdentityHashMap

val LocalScreenStoreOwner = staticCompositionLocalOf<Any> { error("screenStore called outside a navigation entry") }

class ScreenStores : AutoCloseable {
    private val stores = IdentityHashMap<Any, MutableMap<String, Any>>()
    private var closed = false

    @MainThread
    fun <T : Any> get(owner: Any, key: String, create: () -> T): T {
        check(!closed) { "screen stores closed" }
        val store = stores.getOrPut(owner) { mutableMapOf() }.getOrPut(key, create)
        // Every key prefix is reserved for its one store type.
        @Suppress("UNCHECKED_CAST")
        return store as T
    }

    @MainThread
    fun release(owner: Any) {
        stores.remove(owner)?.values?.let(::closeAll)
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
            } catch (error: Exception) {
                val first = failure
                if (first == null) failure = error else if (first !== error) first.addSuppressed(error)
            }
        }
        failure?.let { throw it }
    }
}
