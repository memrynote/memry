package com.memrynote.app.app

import androidx.annotation.MainThread
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

class VaultGraph(val app: AppGraph, val summary: VaultSummary, val vault: Vault, val directory: File) : AutoCloseable {
    val vaultId: String
        get() = summary.id

    val scope: CoroutineScope =
        CoroutineScope(
            SupervisorJob(app.scope.coroutineContext[Job]) +
                Dispatchers.Main.immediate +
                app.exceptionHandler
        )
    internal val screenStores = ScreenStores()

    @Composable
    fun <T : Any> screenStore(key: String, create: () -> T): T {
        val owner = LocalScreenStoreOwner.current
        return remember(owner, key) { screenStores.get(owner, key, create) }
    }

    @MainThread
    fun releaseScreenStores(owner: Any) {
        screenStores.release(owner)
    }

    @MainThread
    override fun close() {
        try {
            screenStores.close()
        } finally {
            scope.cancel()
            vault.close()
        }
    }
}
