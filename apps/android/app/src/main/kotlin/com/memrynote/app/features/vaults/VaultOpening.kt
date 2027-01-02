package com.memrynote.app.features.vaults

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.SecureStore
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import com.memrynote.core.decryptVaultName
import java.io.File
import kotlinx.coroutines.CancellationException

sealed interface VaultLabel {
    data class Named(val name: String) : VaultLabel

    data object Unnamed : VaultLabel

    data object BlankName : VaultLabel

    val isPlaceholder: Boolean
        get() = this !is Named

    val fallbackText: String
        get() =
            when (this) {
                is Named -> name
                Unnamed -> FALLBACK_UNNAMED
                BlankName -> FALLBACK_BLANK_NAME
            }

    @Composable
    fun localizedText(): String = when (this) {
        is Named -> name
        Unnamed -> stringResource(R.string.vaults_unnamed)
        BlankName -> stringResource(R.string.vaults_blank_name)
    }

    companion object {
        private const val FALLBACK_UNNAMED = "Unnamed vault"
        private const val FALLBACK_BLANK_NAME = "Vault with a blank name"

        fun of(summary: VaultSummary): VaultLabel = when (val raw = summary.name) {
            null -> Unnamed
            "" -> BlankName
            else -> Named(raw)
        }
    }
}

interface VaultRegistry {
    suspend fun vaults(): List<VaultSummary>

    suspend fun named(row: VaultSummary): VaultSummary = row
}

class CoreVaultRegistry(
    private val session: AuthSessionInterface,
    private val executor: CoreExecutor,
    private val readMasterKey: suspend () -> ByteArray? = { null },
    private val decryptName: (ByteArray, String, String, String) -> String? = ::decryptVaultName
) : VaultRegistry {
    override suspend fun vaults(): List<VaultSummary> {
        val rows = executor.await { session.vaults() }
        return openSealedNames(rows)
    }

    override suspend fun named(row: VaultSummary): VaultSummary = openSealedNames(listOf(row)).firstOrNull() ?: row

    @Suppress("TooGenericExceptionCaught")
    private suspend fun openSealedNames(rows: List<VaultSummary>): List<VaultSummary> {
        val needsDecrypt =
            rows.any { row ->
                row.name == null && row.encryptedName != null && row.nameNonce != null
            }
        val masterKey = if (needsDecrypt) safeReadMasterKey() else null
        return if (masterKey == null) {
            rows
        } else {
            try {
                executor.run {
                    rows.map { row ->
                        val sealed = row.encryptedName
                        val nonce = row.nameNonce
                        if (row.name != null || sealed == null || nonce == null) {
                            row
                        } else {
                            val opened = decryptName(masterKey, row.id, sealed, nonce)
                            if (opened != null) row.copy(name = opened) else row
                        }
                    }
                }
            } finally {
                masterKey.fill(0)
            }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun safeReadMasterKey(): ByteArray? = try {
        readMasterKey()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        null
    }
}

data class OpenedVault(val vault: Vault, val directory: File)

interface VaultOpening {
    suspend fun open(vaultId: String): OpenedVault

    fun hasLocalData(vaultId: String): Boolean = true
}

class CoreVaultOpener(
    private val files: VaultFiles,
    private val executor: CoreExecutor,
    private val localStore: (String) -> SecureStore? = { null }
) : VaultOpening {
    override suspend fun open(vaultId: String): OpenedVault {
        val create: (suspend (File) -> OpenedVault)? = localStore(vaultId)?.let { store ->
            { directory ->
                val vault = executor.run { Vault.createLocalWithStore(vaultId, directory.path, store) }
                OpenedVault(vault, directory)
            }
        }
        return files.openingVault(vaultId, create) { directory ->
            OpenedVault(executor.run { Vault.open(vaultId, directory.path) }, directory)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    override fun hasLocalData(vaultId: String): Boolean = try {
        File(files.vaultDirectory(vaultId), VaultFiles.DATA_DATABASE_NAME).exists()
    } catch (_: Throwable) {
        false
    }
}

interface OpenVaultHost {
    fun openVaultGraph(summary: VaultSummary, vault: Vault, directory: File, filler: VaultFilling? = null): VaultGraph?

    fun pauseVaultSync() = Unit

    fun closeVaultGraph()
}
