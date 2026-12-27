package com.memrynote.app.seams

import android.content.Context
import java.io.File

class StoragePaths(val noBackupDir: File) {
    constructor(context: Context) : this(context.noBackupFilesDir)

    val root: File = File(noBackupDir, ROOT_DIR)
    val vaults: File = File(root, VAULTS_DIR)
    val secureStore: File = File(noBackupDir, SECURE_STORE_DIR)
    val telemetry: File = File(noBackupDir, TELEMETRY_DIR)

    fun dataStore(name: String): File = File(File(noBackupDir, DATASTORE_DIR), name)

    companion object {
        const val ROOT_DIR = "memry"
        const val VAULTS_DIR = "vault"
        const val SECURE_STORE_DIR = "secure-store"
        const val DATASTORE_DIR = "datastore"
        const val TELEMETRY_DIR = "telemetry"
    }
}
