package com.memrynote.app.features.vaults

import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CancellationException

@Suppress("TooGenericExceptionCaught")
internal suspend fun VaultSelectionStore.runFetchBillingForPrompt(): BillingStatus? {
    val currentSession = accountSupport.session
    val currentExecutor = accountSupport.executor
    return if (currentSession == null || currentExecutor == null) {
        null
    } else {
        try {
            currentExecutor.await { currentSession.billing() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            val mapped = errorMapping.userFacing(t)
            syncLogger.error("the plan could not be read for the vault prompt", LogDetail.Code(mapped.code))
            null
        }
    }
}

internal suspend fun VaultSelectionStore.mintFillerFor(
    opened: OpenedVault,
    summary: VaultSummary,
    canSync: Boolean
): VaultFilling? {
    val mint = if (canSync) fillerMint else null
    return if (mint == null) {
        null
    } else {
        try {
            mint.filler(
                vault = opened.vault,
                vaultId = summary.id,
                vaultName = VaultLabel.of(summary).fallbackText
            )
        } catch (cancelled: CancellationException) {
            opened.vault.close()
            throw cancelled
        } catch (
            @Suppress("TooGenericExceptionCaught")
            error: Throwable
        ) {
            opened.vault.close()
            throw error
        }
    }
}

@Suppress("TooGenericExceptionCaught")
internal suspend fun VaultSelectionStore.runRegistryRecheck() {
    val openedPhase = phase.value as? VaultSelectionPhase.Opened
    val eligible =
        openedPhase != null &&
            readCurrentAuthState() !is AuthState.SessionExpired &&
            !isRecheckingRegistry.value &&
            registryNotice.value != null
    if (!eligible) return
    setRecheckingRegistry(true)
    try {
        val generation = currentLoadGeneration()
        val summaries =
            try {
                readRegistrySerialized()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                if (generation == currentLoadGeneration()) recordRecheckFailure(t)
                return
            }
        if (generation == currentLoadGeneration()) {
            applyRecheckSuccess(openedPhase.vault, summaries)
        }
    } finally {
        setRecheckingRegistry(false)
    }
}

private fun VaultSelectionStore.recordRecheckFailure(error: Throwable) {
    val mapped = errorMapping.userFacing(error)
    if (mapped.code in VaultRegistryFaults.LOCAL_FIRST_CODES) {
        updateRegistryNotice(mapped)
        syncLogger.info("the vault registry is still unreachable", LogDetail.Code(mapped.code))
    } else {
        syncLogger.error("a vault registry re-read was refused", LogDetail.Code(mapped.code))
    }
}
