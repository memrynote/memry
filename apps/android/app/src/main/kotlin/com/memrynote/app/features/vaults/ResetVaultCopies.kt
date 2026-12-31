package com.memrynote.app.features.vaults

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.VaultSummary

private const val VAULT_ID_PREFIX_LENGTH = 8

class ResetVaultCopies(private val prefs: DevicePrefs, private val opener: VaultOpening, private val offline: String) {
    private var retired: Set<String> = emptySet()
    var afterReset: Boolean = false
        private set

    fun isLocalOnly(id: String): Boolean = id in retired

    suspend fun load(session: AuthSessionInterface, executor: CoreExecutor): List<VaultSummary> {
        val directory = executor.await { session.mobileVaults(prefs.get(DevicePrefs.Keys.vaultMembership)) }
        prefs.set(DevicePrefs.Keys.vaultMembership, directory.history)
        retired = directory.localOnlyIds.toSet()
        afterReset = directory.afterReset
        val downloaded = executor.run { retired.filter(opener::hasLocalData) }
        return directory.vaults + downloaded.map { id ->
            VaultSummary(
                id = id,
                name = "$offline · ${id.take(VAULT_ID_PREFIX_LENGTH)}",
                encryptedName = null,
                nameNonce = null
            )
        }
    }
}
