package com.memrynote.app.features.notes.portal

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

sealed interface PortalTarget {
    sealed interface Source : PortalTarget {
        val id: String
    }

    data class Note(override val id: String, val hide: List<String> = emptyList()) : Source

    data class Blocks(override val id: String, val roots: List<String>) : Source

    data class Search(val text: String?, val tag: String?) : PortalTarget
}

internal object PortalFence {
    const val LANGUAGE = "memry-portal"
    private val anchor = Regex("[a-z0-9][a-z0-9-]{3,31}")

    fun isAnchor(value: String): Boolean = anchor.matches(value)

    fun read(text: String): PortalTarget? {
        val json =
            try {
                Json.parseToJsonElement(text) as? JsonObject
            } catch (_: SerializationException) {
                null
            } ?: return null
        val search = json["search"] as? JsonObject
        return if (search != null) {
            val query = search["text"].nonBlank()
            val tag = search["tag"].nonBlank()
            if (query == null && tag == null) null else PortalTarget.Search(query, tag)
        } else {
            json["note"].nonBlank()?.let { id ->
                val roots = json.anchors("blocks")
                if (roots.isEmpty()) PortalTarget.Note(id, json.anchors("hide")) else PortalTarget.Blocks(id, roots)
            }
        }
    }

    private fun JsonElement?.nonBlank(): String? =
        (this as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }

    private fun JsonObject.anchors(name: String): List<String> =
        (this[name] as? JsonArray).orEmpty().mapNotNull { it.nonBlank() }.filter(::isAnchor).distinct()
}

data class PortalAncestry(
    private val hosts: Set<String> = emptySet(),
    private val windows: List<PortalTarget.Source> = emptyList()
) {
    enum class Refusal { CYCLE, TOO_DEEP }

    fun withHost(note: String): PortalAncestry =
        if (windows.lastOrNull()?.id == note) this else copy(hosts = hosts + note)

    fun descending(target: PortalTarget): PortalAncestry = when (target) {
        is PortalTarget.Source -> copy(windows = windows + target)
        is PortalTarget.Search -> this
    }

    fun refusal(target: PortalTarget): Refusal? {
        val cycle =
            when (target) {
                is PortalTarget.Search -> return null

                is PortalTarget.Note -> target.id in hosts || windows.any { it.id == target.id }

                is PortalTarget.Blocks ->
                    windows.any { prior ->
                        prior is PortalTarget.Blocks && prior.id == target.id && target.roots.any { it in prior.roots }
                    }
            }
        return when {
            cycle -> Refusal.CYCLE
            windows.size >= MAX_DEPTH -> Refusal.TOO_DEEP
            else -> null
        }
    }

    companion object {
        const val MAX_DEPTH = 3
    }
}
