package com.memrynote.app.app.shell

import androidx.navigation3.runtime.NavKey
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.polymorphic
import kotlinx.serialization.modules.subclass

interface ShellRoute : NavKey {
    val hidesNavigationBar: Boolean
        get() = false
}

@Serializable
data class PageRoot(val tab: VaultTab) : ShellRoute

object ShellRoutes {
    val module: SerializersModule =
        SerializersModule {
            polymorphic(ShellRoute::class) {
                subclass(PageRoot::class)
            }
        }

    val json: Json = jsonWith(module)

    fun jsonWith(serializersModule: SerializersModule): Json = Json {
        this.serializersModule = serializersModule
        ignoreUnknownKeys = true
    }

    fun encodeStack(routes: List<ShellRoute>, json: Json = this.json): String = json.encodeToString(routes)

    @Suppress("SwallowedException")
    fun decodeStack(encoded: String, json: Json = this.json): List<ShellRoute>? = try {
        json.decodeFromString<List<ShellRoute>>(encoded).takeIf { it.isNotEmpty() }
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}
