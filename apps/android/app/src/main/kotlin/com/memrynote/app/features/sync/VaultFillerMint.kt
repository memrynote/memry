package com.memrynote.app.features.sync

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.vaults.LocalVaultStore
import com.memrynote.core.AuthSession
import com.memrynote.core.Vault

interface VaultFillerMinting {
    suspend fun filler(vault: Vault, vaultId: String, vaultName: String): VaultFilling
}

class CoreVaultFillerMint(
    private val session: AuthSession,
    private val executor: CoreExecutor,
    private val signalsFactory: () -> VaultSignals,
    private val telemetry: SyncTelemetry,
    private val refusals: AttachmentRefusals
) : VaultFillerMinting {
    override suspend fun filler(vault: Vault, vaultId: String, vaultName: String): VaultFilling {
        val sync = executor.run { vault.sync(session) }
        return CoreVaultFilling(
            sync = sync,
            executor = executor,
            signals = signalsFactory(),
            telemetry = telemetry,
            refusals = refusals,
            vaultId = vaultId,
            vaultName = vaultName
        )
    }
}

class LocalSeedingMint(
    private val inner: VaultFillerMinting,
    private val local: LocalVaultStore,
    private val prefs: DevicePrefs,
    private val executor: CoreExecutor,
    private val seedUnsynced: (Vault) -> ULong = { it.seedUnsynced() },
    private val log: Log = Log.sync
) : VaultFillerMinting {
    override suspend fun filler(vault: Vault, vaultId: String, vaultName: String): VaultFilling {
        val needsSeed =
            vaultId == local.id &&
                local.isAttached &&
                prefs.get(DevicePrefs.Keys.localVaultSeeded) != true
        if (needsSeed) {
            val seeded = executor.run { seedUnsynced(vault) }
            prefs.set(DevicePrefs.Keys.localVaultSeeded, true)
            log.info("queued the local vault for its first push", LogDetail.Count(seeded.toInt()))
        }
        return inner.filler(vault, vaultId, vaultName)
    }
}
