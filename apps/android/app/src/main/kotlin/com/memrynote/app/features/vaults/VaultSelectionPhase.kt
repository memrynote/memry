package com.memrynote.app.features.vaults

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.features.sync.SyncTelemetry
import com.memrynote.app.features.sync.VaultFillerMinting
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.SecureStore
import com.memrynote.core.VaultSummary

enum class VaultOpenSource {
    AUTO,
    SELECT
}

internal fun Telemetry.trackVaultOpened(source: VaultOpenSource) {
    when (source) {
        VaultOpenSource.AUTO ->
            track(
                name = TelemetryEventName.VAULT_OPENED,
                surface = TelemetrySurface.VAULT,
                action = "opened",
                source = "auto",
                result = TelemetryResult.SUCCESS
            )

        VaultOpenSource.SELECT ->
            track(
                name = TelemetryEventName.VAULT_OPENED,
                surface = TelemetrySurface.VAULT,
                action = "opened",
                source = "select",
                result = TelemetryResult.SUCCESS
            )
    }
}

sealed interface VaultSelectionPhase {
    data object Loading : VaultSelectionPhase

    data class Choosing(val vaults: List<VaultSummary>) : VaultSelectionPhase

    data object Empty : VaultSelectionPhase

    data class Unreadable(val error: UserFacingError) : VaultSelectionPhase

    data object Offline : VaultSelectionPhase

    data class Opening(val vault: VaultSummary) : VaultSelectionPhase

    data class Opened(val vault: VaultSummary) : VaultSelectionPhase

    data class FailedToOpen(val vault: VaultSummary, val error: UserFacingError) : VaultSelectionPhase
}

data class VaultAccountSupport(
    val session: AuthSessionInterface? = null,
    val executor: CoreExecutor? = null,
    val secureStore: SecureStore? = null,
    val syncablePredicate: (String) -> Boolean = { true },
    val localMerge: LocalVaultMerge? = null,
    val deriveVerifier: (suspend (String) -> String?)? = null,
    val lookupAccountVault: (suspend () -> VaultSummary?)? = null,
    val fillerMint: VaultFillerMinting? = null,
    val syncTelemetry: SyncTelemetry? = null
) {
    suspend fun currentAuthState(): AuthState? {
        val current = session ?: return null
        return if (executor == null) current.state() else executor.run { current.state() }
    }
}

internal object VaultRegistryFaults {
    val OFFLINE_CODE: ErrorCode = ErrorCode("transport.offline")

    val LOCAL_FIRST_CODES: Set<ErrorCode> =
        setOf(
            OFFLINE_CODE,
            ErrorCode("transport.timeout"),
            ErrorCode("transport.failed"),
            ErrorCode("api.statusServerFault"),
            ErrorCode("api.rateLimited")
        )
}
