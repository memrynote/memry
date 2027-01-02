package com.memrynote.app.seams

import android.content.Context
import com.memrynote.core.ServerIdentity
import java.io.File
import java.security.MessageDigest
import java.util.Base64

class StoragePaths(val noBackupDir: File) {
    constructor(context: Context) : this(context.noBackupFilesDir)

    val root: File = File(noBackupDir, ROOT_DIR)
    val vaults: File = File(root, VAULTS_DIR)
    val secureStore: File = File(noBackupDir, SECURE_STORE_DIR)
    val telemetry: File = File(noBackupDir, TELEMETRY_DIR)
    val notifications: File = File(noBackupDir, NOTIFICATIONS_DIR)
    val notificationLedger: File = File(notifications, NOTIFICATION_LEDGER_FILE)
    val pendingNotificationActions: File = File(notifications, PENDING_NOTIFICATION_ACTIONS_FILE)

    fun privateServer(server: ServerIdentity): StoragePaths {
        val identity = "${server.origin}/${server.instanceId}"
        val digest = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray())
        val scope = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        return StoragePaths(File(root, "private/$scope"))
    }

    fun dataStore(name: String): File = File(File(noBackupDir, DATASTORE_DIR), name)

    companion object {
        const val ROOT_DIR = "memry"
        const val VAULTS_DIR = "vault"
        const val SECURE_STORE_DIR = "secure-store"
        const val DATASTORE_DIR = "datastore"
        const val TELEMETRY_DIR = "telemetry"
        const val NOTIFICATIONS_DIR = "notifications"
        const val NOTIFICATION_LEDGER_FILE = "armed.json"
        const val PENDING_NOTIFICATION_ACTIONS_FILE = "pending_actions.json"
    }
}
