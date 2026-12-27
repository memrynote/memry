package com.memrynote.app.app.shell

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

data class VaultTabLayout(val bar: List<VaultTab>, val menu: List<VaultTab>) {
    val commandPages: List<VaultTab>
        get() = bar + menu

    fun barSelection(page: VaultTab): VaultTab = if (page in bar) page else VaultTab.MORE

    fun menuContent(page: VaultTab): VaultTab = if (page in menu) page else VaultTab.MORE

    companion object {
        val PINNED: List<VaultTab> = listOf(VaultTab.NOTES)
        const val ORDERED_SLOTS: Int = 3
        val DEFAULT_ORDER: List<VaultTab> =
            listOf(VaultTab.TASKS, VaultTab.JOURNAL, VaultTab.INBOX, VaultTab.CALENDAR)
        private val DESKTOP_RAIL: List<String> =
            listOf("home", "inbox", "journal", "calendar", "tasks", "graph")

        fun compact(savedOrder: List<String>, isShown: (VaultTab) -> Boolean): VaultTabLayout {
            val shown = compactOrder(savedOrder).filter(isShown)
            return VaultTabLayout(
                bar = PINNED + shown.take(ORDERED_SLOTS),
                menu = shown.drop(ORDERED_SLOTS)
            )
        }

        fun compactOrder(savedOrder: List<String>): List<VaultTab> {
            val ordered = ArrayList<VaultTab>(DEFAULT_ORDER.size)
            for (id in savedOrder) {
                val page = VaultTab.fromId(id) ?: continue
                if (page in DEFAULT_ORDER && page !in ordered) {
                    ordered.add(page)
                }
            }
            for (page in DEFAULT_ORDER) {
                if (page !in ordered) {
                    ordered.add(page)
                }
            }
            return ordered
        }

        fun reordering(savedOrder: List<String>, to: List<VaultTab>): List<String> {
            val moving = to.mapTo(HashSet(to.size)) { it.id }
            val queue = ArrayDeque(to.map { it.id })
            return resolvedRail(savedOrder).map { id ->
                if (id in moving) queue.removeFirstOrNull() ?: id else id
            }
        }

        private fun resolvedRail(savedOrder: List<String>): List<String> {
            val result = ArrayList<String>(savedOrder.size + DESKTOP_RAIL.size)
            for (id in savedOrder) {
                if (id !in result) {
                    result.add(id)
                }
            }
            for ((index, id) in DESKTOP_RAIL.withIndex()) {
                if (id in result) continue
                var anchorIndex: Int? = null
                for (before in index - 1 downTo 0) {
                    val found = result.indexOf(DESKTOP_RAIL[before])
                    if (found >= 0) {
                        anchorIndex = found
                        break
                    }
                }
                val insertAt = if (anchorIndex != null) anchorIndex + 1 else 0
                result.add(insertAt, id)
            }
            return result
        }
    }
}

class VaultTabOrder(private val prefs: DevicePrefs, private val log: Log = Log.app) {
    private val _saved = MutableStateFlow(read())
    val saved: StateFlow<List<String>> = _saved.asStateFlow()

    fun reload() {
        _saved.value = read()
    }

    fun update(order: List<String>) {
        if (order == _saved.value) return
        _saved.value = order
        prefs.set(DevicePrefs.Keys.shellRailOrder, ORDER_JSON.encodeToString(order))
    }

    private fun read(): List<String> {
        val raw = prefs.get(DevicePrefs.Keys.shellRailOrder) ?: return emptyList()
        return try {
            ORDER_JSON.decodeFromString<List<String>>(raw)
        } catch (_: SerializationException) {
            log.notice("the saved rail order could not be read")
            emptyList()
        } catch (_: IllegalArgumentException) {
            log.notice("the saved rail order could not be read")
            emptyList()
        }
    }

    companion object {
        private val ORDER_JSON = Json { ignoreUnknownKeys = true }
    }
}
