package com.memrynote.app.app

import com.memrynote.app.core.DevicePrefs
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class ScrollAnchor(val index: Int, val offset: Int)

@Suppress("TooManyFunctions")
class LaunchSnapshot(private val prefs: DevicePrefs) {
    @Serializable
    private data class VaultState(
        val tab: String? = null,
        val stacks: Map<String, String> = emptyMap(),
        val scroll: Map<String, ScrollAnchor> = emptyMap()
    )

    @Serializable
    private data class Stored(val lastVault: String? = null, val vaults: Map<String, VaultState> = emptyMap())

    private class MutableVaultState(
        var tab: String? = null,
        val stacks: LinkedHashMap<String, String> = LinkedHashMap(),
        val scroll: LinkedHashMap<String, ScrollAnchor> = LinkedHashMap()
    ) {
        fun toSerializable(): VaultState = VaultState(
            tab = tab,
            stacks = LinkedHashMap(stacks),
            scroll = LinkedHashMap(scroll)
        )
    }

    private val lock = Any()
    private var lastVaultId: String? = null
    private val vaults: LinkedHashMap<String, MutableVaultState> = LinkedHashMap()
    private var dirty = false
    private var currentVaultId: String? = null

    init {
        loadFromLocked(decode(prefs.get(DevicePrefs.Keys.launchSnapshot)))
    }

    val lastVault: String?
        get() = synchronized(lock) { lastVaultId }

    val tab: String?
        get() = synchronized(lock) { currentStateLocked()?.tab }

    fun reload() {
        synchronized(lock) {
            if (!dirty && currentVaultId == null) {
                loadFromLocked(decode(prefs.get(DevicePrefs.Keys.launchSnapshot)))
            }
        }
    }

    fun vaultOpened(id: String) {
        val payload =
            synchronized(lock) {
                currentVaultId = id
                lastVaultId = id
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun vaultClosed() {
        val payload =
            synchronized(lock) {
                currentVaultId = null
                lastVaultId = null
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun prune(keeping: Set<String>) {
        val payload =
            synchronized(lock) {
                vaults.keys.retainAll(keeping)
                if (lastVaultId !in keeping) {
                    lastVaultId = null
                }
                if (currentVaultId !in keeping) {
                    currentVaultId = null
                }
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun clear() {
        synchronized(lock) {
            currentVaultId = null
            lastVaultId = null
            vaults.clear()
            dirty = false
        }
        prefs.set(DevicePrefs.Keys.launchSnapshot, null)
    }

    fun setTab(tab: String) {
        val payload =
            synchronized(lock) {
                val id = currentVaultId ?: return
                val state = vaults.getOrPut(id) { MutableVaultState() }
                if (state.tab == tab) return
                state.tab = tab
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun stack(name: String): String? = synchronized(lock) { currentStateLocked()?.stacks?.get(name) }

    fun setStack(name: String, encoded: String?) {
        val payload =
            synchronized(lock) {
                val id = currentVaultId ?: return
                val existing = vaults[id]
                val changed =
                    if (encoded == null) {
                        existing != null && existing.stacks.remove(name) != null
                    } else {
                        val target = existing ?: MutableVaultState().also { vaults[id] = it }
                        target.stacks.put(name, encoded) != encoded
                    }
                if (!changed) return
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun scroll(name: String): ScrollAnchor? = synchronized(lock) { currentStateLocked()?.scroll?.get(name) }

    fun setScroll(name: String, anchor: ScrollAnchor?) {
        synchronized(lock) {
            val id = currentVaultId ?: return
            val normalized = anchor?.takeUnless { it.index <= 0 && it.offset <= 0 }
            val existing = vaults[id]
            if (normalized == null) {
                if (existing != null && existing.scroll.remove(name) != null) {
                    dirty = true
                }
                return
            }
            val target = existing ?: MutableVaultState().also { vaults[id] = it }
            val previous = target.scroll[name]
            if (previous != normalized) {
                if (previous == null && target.scroll.size >= SCROLL_LIMIT) {
                    target.scroll.keys.removeAll { it.startsWith(NOTE_SCROLL_PREFIX) }
                }
                target.scroll[name] = normalized
                dirty = true
            }
        }
    }

    fun flush() {
        val payload =
            synchronized(lock) {
                if (!dirty) return
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    private fun currentStateLocked(): MutableVaultState? {
        val id = currentVaultId ?: return null
        return vaults[id]
    }

    private fun loadFromLocked(decoded: Stored) {
        lastVaultId = decoded.lastVault
        vaults.clear()
        for ((id, state) in decoded.vaults) {
            vaults[id] =
                MutableVaultState(
                    tab = state.tab,
                    stacks = LinkedHashMap(state.stacks),
                    scroll = LinkedHashMap(state.scroll)
                )
        }
    }

    private fun encodeLocked(): String {
        val snapshotVaults = LinkedHashMap<String, VaultState>(vaults.size)
        for ((id, state) in vaults) {
            snapshotVaults[id] = state.toSerializable()
        }
        return SNAPSHOT_JSON.encodeToString(Stored(lastVault = lastVaultId, vaults = snapshotVaults))
    }

    private fun decode(raw: String?): Stored {
        if (raw.isNullOrEmpty()) return Stored()
        return try {
            SNAPSHOT_JSON.decodeFromString<Stored>(raw)
        } catch (_: SerializationException) {
            Stored()
        } catch (_: IllegalArgumentException) {
            Stored()
        }
    }

    companion object {
        const val SCROLL_LIMIT = 32
        private const val NOTE_SCROLL_PREFIX = "note."
        private val SNAPSHOT_JSON = Json { ignoreUnknownKeys = true }
    }
}
