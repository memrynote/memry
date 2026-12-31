package com.memrynote.app.features.vaults

import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CancellationException

sealed interface LocalVaultAttachOutcome {
    data object None : LocalVaultAttachOutcome

    data object Attached : LocalVaultAttachOutcome

    data object Dropped : LocalVaultAttachOutcome

    data object NeedsPlan : LocalVaultAttachOutcome

    data class Failed(val error: UserFacingError) : LocalVaultAttachOutcome
}

class LocalVaultContent(
    private val files: VaultFiles,
    private val session: AuthSession,
    private val executor: CoreExecutor
) {
    suspend fun isEmpty(vaultId: String): Boolean = files.openingVault(vaultId) { directory ->
        executor.run {
            Vault.open(vaultId = vaultId, directory = directory.path).use { vault ->
                vault.sync(session = session).use { sync ->
                    sync.pendingChanges() == 0u
                }
            }
        }
    }
}

@Suppress("LongParameterList")
class LocalVaultAttach(
    private val session: AuthSessionInterface,
    private val executor: CoreExecutor,
    val store: LocalVaultStore,
    private val snapshot: LaunchSnapshot,
    private val mapping: ErrorMapping,
    private val deriveVerifier: suspend (String) -> String? = { null },
    private val isEmpty: suspend (String) -> Boolean,
    private val log: Log = Log.sync
) {
    @Suppress("TooGenericExceptionCaught")
    suspend fun run(accountVaults: List<VaultSummary>): LocalVaultAttachOutcome {
        val id = store.id
        return if (id == null || store.isAttached) {
            LocalVaultAttachOutcome.None
        } else {
            val emptyOutcome = if (accountVaults.any { it.id != id }) checkEmpty(id) else null
            emptyOutcome ?: registerLocal(id)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun checkEmpty(id: String): LocalVaultAttachOutcome? = try {
        if (isEmpty(id)) {
            store.forget()
            log.notice("the empty local vault was dropped: the account already has vaults")
            LocalVaultAttachOutcome.Dropped
        } else {
            null
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (t: Throwable) {
        val mapped = mapping.userFacing(t)
        log.error("could not tell whether the local vault is empty", LogDetail.Code(mapped.code))
        LocalVaultAttachOutcome.Failed(mapped)
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun registerLocal(id: String): LocalVaultAttachOutcome = try {
        val verifier = deriveVerifier(id)
        store.membership = executor.await {
            session.registerMobileVault(vaultId = id, name = store.name, history = store.membership)
        }
        if (verifier != null) {
            snapshot.vaultRegistered(id, verifier)
        }
        store.markAttached()
        log.notice("the local vault was added to the account")
        LocalVaultAttachOutcome.Attached
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (t: Throwable) {
        handleRegisterFailure(t)
    }

    private fun handleRegisterFailure(error: Throwable): LocalVaultAttachOutcome = when {
        isVaultLimit(error) -> {
            store.markRefusedByLimit()
            log.notice("the local vault stays local: the plan's synced vaults are used")
            LocalVaultAttachOutcome.NeedsPlan
        }

        isPaymentRequired(error) -> {
            log.notice("the local vault stays local: the account has no sync plan")
            LocalVaultAttachOutcome.NeedsPlan
        }

        else -> {
            val mapped = mapping.userFacing(error)
            log.error("the local vault could not be added to the account", LogDetail.Code(mapped.code))
            LocalVaultAttachOutcome.Failed(mapped)
        }
    }

    companion object {
        private const val SYNC_VAULT_LIMIT_EXCEEDED = "SYNC_VAULT_LIMIT_EXCEEDED"

        fun isVaultLimit(error: Throwable): Boolean {
            val api = unwrapApi(error)
            return api is ApiException.PaymentRequired && api.code == SYNC_VAULT_LIMIT_EXCEEDED
        }

        fun isPaymentRequired(error: Throwable): Boolean = unwrapApi(error) is ApiException.PaymentRequired

        private fun unwrapApi(error: Throwable): ApiException? = when (error) {
            is ApiException -> error
            is AuthException.Api -> error.source
            else -> null
        }
    }
}

class AttachingVaultRegistry(
    private val inner: VaultRegistry,
    private val attach: LocalVaultAttach,
    private val copies: ResetVaultCopies? = null
) : VaultRegistry {
    override suspend fun vaults(): List<VaultSummary> {
        val rows = inner.vaults().toMutableList()
        val afterReset = copies?.afterReset == true
        if (rows.isEmpty() && !afterReset) {
            attach.store.create()
        }
        val outcome = if (afterReset) LocalVaultAttachOutcome.None else attach.run(accountVaults = rows)
        val local = attach.store.summary
        if (local != null && shouldAppendLocal(rows, local, outcome)) {
            rows.add(local)
        }
        return rows
    }

    private fun shouldAppendLocal(
        rows: List<VaultSummary>,
        local: VaultSummary,
        outcome: LocalVaultAttachOutcome
    ): Boolean {
        val missing = rows.none { it.id == local.id }
        val eligible = !attach.store.isAttached || outcome is LocalVaultAttachOutcome.Attached
        return missing && eligible
    }

    override suspend fun named(row: VaultSummary): VaultSummary {
        val local = attach.store.summary
        return if (local != null && local.id == row.id) local else inner.named(row)
    }
}
