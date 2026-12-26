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

    private val lock = Any()
    private var stored: Stored = decode(prefs.get(DevicePrefs.Keys.launchSnapshot))
    private var dirty = false
    private var currentVaultId: String? = null

    val lastVault: String?
        get() = synchronized(lock) { stored.lastVault }

    val tab: String?
        get() = synchronized(lock) { currentState()?.tab }

    fun reload() {
        synchronized(lock) {
            if (!dirty && currentVaultId == null) {
                stored = decode(prefs.get(DevicePrefs.Keys.launchSnapshot))
            }
        }
    }

    fun vaultOpened(id: String) {
        val payload =
            synchronized(lock) {
                currentVaultId = id
                stored = stored.copy(lastVault = id)
                dirty = false
                encode(stored)
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun vaultClosed() {
        val payload =
            synchronized(lock) {
                currentVaultId = null
                stored = stored.copy(lastVault = null)
                dirty = false
                encode(stored)
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun prune(keeping: Set<String>) {
        val payload =
            synchronized(lock) {
                val keptVaults = stored.vaults.filterKeys { it in keeping }
                val keptLast = stored.lastVault?.takeIf { it in keeping }
                if (currentVaultId !in keeping) {
                    currentVaultId = null
                }
                stored = stored.copy(lastVault = keptLast, vaults = keptVaults)
                dirty = false
                encode(stored)
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun clear() {
        synchronized(lock) {
            currentVaultId = null
            stored = Stored()
            dirty = false
        }
        prefs.set(DevicePrefs.Keys.launchSnapshot, null)
    }

    fun setTab(tab: String) {
        val payload = updateAndEncodeIfChanged { state -> state.copy(tab = tab) } ?: return
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun stack(name: String): String? = synchronized(lock) { currentState()?.stacks?.get(name) }

    fun setStack(name: String, encoded: String?) {
        val payload =
            updateAndEncodeIfChanged { state ->
                val updated = state.stacks.toMutableMap()
                if (encoded == null) {
                    updated.remove(name)
                } else {
                    updated[name] = encoded
                }
                state.copy(stacks = updated)
            } ?: return
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun scroll(name: String): ScrollAnchor? = synchronized(lock) { currentState()?.scroll?.get(name) }

    fun setScroll(name: String, anchor: ScrollAnchor?) {
        synchronized(lock) {
            val id = currentVaultId ?: return
            val existing = stored.vaults[id] ?: VaultState()
            val updatedScroll = existing.scroll.toMutableMap()
            val normalized = anchor?.takeUnless { it.index <= 0 && it.offset <= 0 }
            if (normalized == null) {
                updatedScroll.remove(name)
            } else {
                if (name !in updatedScroll && updatedScroll.size >= SCROLL_LIMIT) {
                    updatedScroll.keys.removeAll { it.startsWith(NOTE_SCROLL_PREFIX) }
                }
                updatedScroll[name] = normalized
            }
            val updatedVault = existing.copy(scroll = updatedScroll)
            if (updatedVault != existing) {
                val vaults = stored.vaults.toMutableMap()
                vaults[id] = updatedVault
                stored = stored.copy(vaults = vaults)
                dirty = true
            }
        }
    }

    fun flush() {
        val payload =
            synchronized(lock) {
                if (!dirty) return
                dirty = false
                encode(stored)
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    private fun currentState(): VaultState? {
        val id = currentVaultId ?: return null
        return stored.vaults[id] ?: VaultState()
    }

    private fun updateAndEncodeIfChanged(transform: (VaultState) -> VaultState): String? = synchronized(lock) {
        val id = currentVaultId ?: return@synchronized null
        val existing = stored.vaults[id] ?: VaultState()
        val updated = transform(existing)
        if (updated == existing) return@synchronized null
        val vaults = stored.vaults.toMutableMap()
        vaults[id] = updated
        stored = stored.copy(vaults = vaults)
        dirty = false
        encode(stored)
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

    private fun encode(value: Stored): String = SNAPSHOT_JSON.encodeToString(value)

    companion object {
        const val SCROLL_LIMIT = 32
        private const val NOTE_SCROLL_PREFIX = "note."
        private val SNAPSHOT_JSON = Json { ignoreUnknownKeys = true }
    }
}
