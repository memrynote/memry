package com.memrynote.app.app

import android.app.Application
import android.content.Context
import com.memrynote.app.BuildConfig
import com.memrynote.app.app.scaffold.ScaffoldStore
import java.io.File

class AppGraph(application: Application) {
    val appContext: Context = application.applicationContext
    val syncEnvironmentName: String = BuildConfig.MEMRY_SYNC_ENVIRONMENT
    val scaffoldStore: ScaffoldStore = ScaffoldStore()

    fun openVaultGraph(vaultId: String, directory: File): VaultGraph =
        VaultGraph(app = this, vaultId = vaultId, directory = directory)
}
