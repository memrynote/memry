package com.memrynote.app.app

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.VaultSummary
import com.memrynote.core.accountKeyVerifierMatches
import com.memrynote.core.decryptVaultName
import com.memrynote.core.deriveVaultKey
import com.memrynote.core.localVaultKeyVerifier
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class ScrollAnchor(val index: Int, val offset: Int)

@Suppress("TooManyFunctions")
class LaunchSnapshot(private val prefs: DevicePrefs, private val secureStoreLog: Log = Log.secureStore) {
    @Serializable
    data class SealedName(val encryptedName: String, val nameNonce: String)

    @Serializable
    private data class VaultState(
        val tab: String? = null,
        val stacks: Map<String, String> = emptyMap(),
        val scroll: Map<String, ScrollAnchor> = emptyMap()
    )

    @Serializable
    private data class Stored(
        val lastVault: String? = null,
        val lastVaultName: SealedName? = null,
        val lastVaultVerifier: String? = null,
        val vaults: Map<String, VaultState> = emptyMap()
    )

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
    private var lastVaultName: SealedName? = null
    private var lastVaultVerifier: String? = null
    private val vaults: LinkedHashMap<String, MutableVaultState> = LinkedHashMap()
    private var dirty = false
    private var currentVaultId: String? = null

    init {
        loadFromLocked(decode(prefs.get(DevicePrefs.Keys.launchSnapshot)))
    }

    val lastVault: String?
        get() = synchronized(lock) { lastVaultId }

    val lastVaultSummary: VaultSummary?
        get() =
            synchronized(lock) {
                lastVaultId?.let { id ->
                    VaultSummary(
                        id = id,
                        name = null,
                        encryptedName = lastVaultName?.encryptedName,
                        nameNonce = lastVaultName?.nameNonce
                    )
                }
            }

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
        vaultOpened(
            summary = VaultSummary(id = id, name = null, encryptedName = null, nameNonce = null),
            verifier = null
        )
    }

    fun vaultOpened(summary: VaultSummary, verifier: String? = null) {
        val payload =
            synchronized(lock) {
                currentVaultId = summary.id
                if (lastVaultId != summary.id) {
                    lastVaultName = null
                    lastVaultVerifier = null
                }
                if (verifier != null) {
                    lastVaultVerifier = verifier
                }
                lastVaultId = summary.id
                val sealed = summary.encryptedName
                val nonce = summary.nameNonce
                if (sealed != null && nonce != null) {
                    lastVaultName = SealedName(encryptedName = sealed, nameNonce = nonce)
                }
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    fun vaultRegistered(id: String, verifier: String) {
        val payload =
            synchronized(lock) {
                if (lastVaultId != id) return
                lastVaultVerifier = verifier
                dirty = false
                encodeLocked()
            }
        prefs.set(DevicePrefs.Keys.launchSnapshot, payload)
    }

    @Suppress("TooGenericExceptionCaught")
    fun accountVault(
        secureStore: SecureStore?,
        deriveVerifier: (ByteArray, String) -> String? = Companion::localVerifierForMasterKey,
        decryptName: (ByteArray, VaultSummary) -> String? = Companion::decryptNameForMasterKey,
        verifierMatches: (String, String) -> Boolean = ::accountKeyVerifierMatches
    ): VaultSummary? {
        val (summary, storedVerifier) = readCachedSummaryAndVerifier()
        val masterKey =
            if (summary != null && secureStore != null) {
                readMasterKeyForVerification(secureStore)
            } else {
                null
            }
        return if (summary == null || masterKey == null) {
            null
        } else {
            verifyCachedSummary(summary, storedVerifier, masterKey, deriveVerifier, decryptName, verifierMatches)
        }
    }

    private fun readCachedSummaryAndVerifier(): Pair<VaultSummary?, String?> = synchronized(lock) {
        Pair(
            lastVaultId?.let { id ->
                VaultSummary(
                    id = id,
                    name = null,
                    encryptedName = lastVaultName?.encryptedName,
                    nameNonce = lastVaultName?.nameNonce
                )
            },
            lastVaultVerifier
        )
    }

    @Suppress("TooGenericExceptionCaught")
    private fun readMasterKeyForVerification(secureStore: SecureStore): ByteArray? = try {
        secureStore.get(SecureStoreKey.MASTER_KEY)
    } catch (_: Throwable) {
        secureStoreLog.error("could not verify the cached vault")
        null
    }

    @Suppress("TooGenericExceptionCaught", "LongParameterList")
    private fun verifyCachedSummary(
        summary: VaultSummary,
        storedVerifier: String?,
        masterKey: ByteArray,
        deriveVerifier: (ByteArray, String) -> String?,
        decryptName: (ByteArray, VaultSummary) -> String?,
        verifierMatches: (String, String) -> Boolean
    ): VaultSummary? = try {
        val matches =
            if (storedVerifier != null) {
                val candidate = deriveVerifier(masterKey, summary.id)
                candidate != null && verifierMatches(candidate, storedVerifier)
            } else {
                decryptName(masterKey, summary) != null
            }
        if (matches) summary else null
    } catch (_: Throwable) {
        secureStoreLog.error("could not verify the cached vault")
        null
    } finally {
        masterKey.fill(0)
    }

    fun vaultClosed() {
        val payload =
            synchronized(lock) {
                currentVaultId = null
                lastVaultId = null
                lastVaultName = null
                lastVaultVerifier = null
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
                    lastVaultName = null
                    lastVaultVerifier = null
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
            lastVaultName = null
            lastVaultVerifier = null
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
        lastVaultName = decoded.lastVaultName
        lastVaultVerifier = decoded.lastVaultVerifier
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
        return SNAPSHOT_JSON.encodeToString(
            Stored(
                lastVault = lastVaultId,
                lastVaultName = lastVaultName,
                lastVaultVerifier = lastVaultVerifier,
                vaults = snapshotVaults
            )
        )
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

        @Suppress("TooGenericExceptionCaught")
        fun deriveVerifier(vaultId: String, secureStore: SecureStore?, log: Log = Log.secureStore): String? {
            val masterKey =
                if (secureStore == null) {
                    null
                } else {
                    try {
                        secureStore.get(SecureStoreKey.MASTER_KEY)
                    } catch (_: Throwable) {
                        log.error("could not derive the local vault verifier")
                        null
                    }
                }
            return if (masterKey == null) {
                null
            } else {
                try {
                    localVerifierForMasterKey(masterKey, vaultId)
                } catch (_: Throwable) {
                    log.error("could not derive the local vault verifier")
                    null
                } finally {
                    masterKey.fill(0)
                }
            }
        }

        internal fun localVerifierForMasterKey(masterKey: ByteArray, vaultId: String): String {
            val vaultKey = deriveVaultKey(masterKey)
            return try {
                localVaultKeyVerifier(vaultKey = vaultKey, vaultId = vaultId)
            } finally {
                vaultKey.fill(0)
            }
        }

        internal fun decryptNameForMasterKey(masterKey: ByteArray, summary: VaultSummary): String? {
            val sealed = summary.encryptedName
            val nonce = summary.nameNonce
            return if (sealed != null && nonce != null) {
                decryptVaultName(
                    masterKey = masterKey,
                    vaultId = summary.id,
                    encryptedName = sealed,
                    nameNonce = nonce
                )
            } else {
                null
            }
        }
    }
}
