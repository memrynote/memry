package com.memrynote.app.app

import androidx.annotation.MainThread
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.memrynote.app.app.shell.ShellContributions
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.VaultTabLayout
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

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
    val shell: ShellContributions = ShellContributions()

    private val _vaultReady = MutableStateFlow(true)
    val vaultReady: StateFlow<Boolean> = _vaultReady.asStateFlow()

    val tabLayout: StateFlow<VaultTabLayout> by lazy {
        val initial =
            VaultTabLayout.compact(app.tabOrder.saved.value) { tab ->
                tab.isShown(app.localSettings.enabledFeatures.value)
            }
        combine(app.tabOrder.saved, app.localSettings.enabledFeatures) { savedOrder, enabled ->
            VaultTabLayout.compact(savedOrder) { tab -> tab.isShown(enabled) }
        }.stateIn(scope = scope, started = SharingStarted.Eagerly, initialValue = initial)
    }

    val navigator: ShellNavigator by lazy {
        ShellNavigator(
            snapshot = app.launchSnapshot,
            contributions = shell,
            layout = tabLayout,
            isShown = { tab -> tab.isShown(app.localSettings.enabledFeatures.value) },
            telemetry = app.telemetry,
            scope = scope
        )
    }

    fun setVaultReady(ready: Boolean) {
        _vaultReady.value = ready
    }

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
        var failure: Exception? = null
        try {
            shell.runCloseActions()
        } catch (
            @Suppress("TooGenericExceptionCaught")
            error: Exception
        ) {
            failure = error
        }
        try {
            screenStores.close()
        } catch (
            @Suppress("TooGenericExceptionCaught")
            error: Exception
        ) {
            val first = failure
            if (first == null) {
                failure = error
            } else if (first !== error) {
                first.addSuppressed(error)
            }
        } finally {
            scope.cancel()
            vault.close()
        }
        failure?.let { throw it }
    }
}
