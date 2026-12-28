package com.memrynote.app.features.sync

import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.vaults.VaultRegistryFaults
import com.memrynote.core.SyncProgress

sealed interface FillPhase {
    data object Checking : FillPhase

    data class Filling(val progress: SyncProgress?) : FillPhase

    data class Draining(val progress: SyncProgress?) : FillPhase

    data object Filled : FillPhase

    data class Failed(val error: UserFacingError) : FillPhase
}

sealed interface FillBanner {
    data object None : FillBanner

    data class Failure(val error: UserFacingError) : FillBanner

    companion object {
        fun isTransientOutage(error: UserFacingError): Boolean = error.code in VaultRegistryFaults.LOCAL_FIRST_CODES

        fun resolve(phase: FillPhase, registryOutage: Boolean): FillBanner = when (phase) {
            is FillPhase.Failed ->
                if (registryOutage && isTransientOutage(phase.error)) {
                    None
                } else {
                    Failure(phase.error)
                }

            FillPhase.Checking,
            is FillPhase.Filling,
            is FillPhase.Draining,
            FillPhase.Filled -> None
        }
    }
}
