package com.memrynote.app.app

import android.app.Application
import android.content.Context
import androidx.annotation.MainThread
import com.memrynote.app.BuildConfig
import com.memrynote.app.app.scaffold.ScaffoldStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File

class AppGraph(application: Application) {
    val appContext: Context = application.applicationContext
    val syncEnvironmentName: String = BuildConfig.MEMRY_SYNC_ENVIRONMENT
    val scaffoldStore = ScaffoldStore()

    private val processScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var scaffoldRequested = false

    @MainThread
    fun loadScaffoldOnce() {
        if (scaffoldRequested) return
        scaffoldRequested = true
        processScope.launch { scaffoldStore.load() }
    }

    fun openVaultGraph(vaultId: String, directory: File): VaultGraph = VaultGraph(this, vaultId, directory)
}
