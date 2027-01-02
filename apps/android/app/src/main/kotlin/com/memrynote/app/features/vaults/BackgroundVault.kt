package com.memrynote.app.features.vaults

import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.features.auth.AuthPhase
import com.memrynote.app.features.sync.VaultFillerMinting
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.EncryptionGateState
import com.memrynote.app.features.unlock.readPendingRecoveryFlag
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

@Suppress("LongParameterList")
internal class BackgroundVault(
    private val app: AppGraph,
    private val opener: VaultOpening,
    private val snapshot: LaunchSnapshot,
    private val local: LocalVaultStore,
    private val store: SecureStore,
    private val confirmation: AccountKeyConfirmationStore,
    private val unlocked: () -> Boolean,
    private val restore: suspend () -> AuthSessionInterface?
) {
    private val owner = app.vaultOwner
    private val executor = app.executor

    suspend fun use(expectedId: String? = null, work: suspend (VaultGraph) -> Unit): Boolean =
        withContext(Dispatchers.Main.immediate) {
            val generation = owner.generation
            if (!unlocked()) throw SecureStoreException.Locked()
            val last = snapshot.lastVaultSummary ?: return@withContext false
            if (expectedId != null && expectedId != last.id) return@withContext false
            val canOpen = executor.run { !store.readPendingRecoveryFlag() && opener.hasLocalData(last.id) }
            if (!canOpen) return@withContext false
            val target = resolve(last, expectedId == null) ?: return@withContext false
            val valid = suspend { isCurrent(target, generation) }
            owner.background(app, opener, target, valid) { graph ->
                if (graph.filler?.isFirstSyncComplete() != false && valid()) {
                    work(graph)
                }
            }
        }

    internal data class Target(
        val summary: VaultSummary,
        val session: AuthSessionInterface? = null,
        val mint: VaultFillerMinting? = null
    )

    private suspend fun isCurrent(target: Target, generation: Long): Boolean {
        val id = target.summary.id
        val permitted = executor.run {
            !store.readPendingRecoveryFlag() &&
                (target.session == null || target.session.state() is AuthState.Registered)
        }
        currentCoroutineContext().ensureActive()
        return permitted && generation == owner.generation && snapshot.lastVault == id &&
            local.isUnattached(id) == (target.session == null) && unlocked() &&
            (target.session == null || !confirmation.awaitingVerification) &&
            (target.mint == null || (!local.isOfflineCopy(id) && confirmation.isConfirmed && gateAllowsSync()))
    }

    @Suppress("ReturnCount")
    private suspend fun resolve(last: VaultSummary, refresh: Boolean): Target? {
        val key = executor.run { store.get(SecureStoreKey.MASTER_KEY) }
        try {
            if (local.isUnattached(last.id)) return Target(last)
            if (key == null || confirmation.awaitingVerification) return null
            val session = restore() ?: return null
            val verified = executor.run {
                if (session.state() is AuthState.Registered) snapshot.accountVault(store) else null
            } ?: return null
            if (verified.id != last.id) return null
            if (local.isOfflineCopy(last.id) || (!refresh && app.openVault.value?.filler == null)) {
                return Target(verified, session)
            }
            return accountTarget(verified, session, key)
        } finally {
            key?.fill(0)
        }
    }

    private suspend fun accountTarget(summary: VaultSummary, session: AuthSessionInterface, key: ByteArray): Target? {
        if (!gateAllowsSync() || !executor.run { confirmation.isConfirmed(key) }) return Target(summary, session)
        val gate = app.authStartup.unlock.value?.gate
        val billing = gate?.lastBilling?.value ?: executor.await { session.billing() }
        val confirmed = executor.run { confirmation.isConfirmed(key, billing.email) }
        val permission = EncryptionGateState.resolve(billing, hasMasterKey = true, isMasterKeyConfirmed = confirmed)
        return if (confirmed) Target(summary, session, if (permission.allowsSync) app.fillerMint() else null) else null
    }

    private fun gateAllowsSync(): Boolean = !confirmation.requiresLiveCheck && when (app.authStartup.phase.value) {
        AuthPhase.Starting -> true
        is AuthPhase.Ready -> app.authStartup.unlock.value?.gate?.allowsSync == true
        is AuthPhase.Unavailable -> false
    }
}
