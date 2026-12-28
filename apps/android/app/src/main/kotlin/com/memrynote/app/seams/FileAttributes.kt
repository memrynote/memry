package com.memrynote.app.seams

import android.content.Context
import android.os.storage.StorageManager
import java.io.File
import java.io.IOException

interface FileAttributes {
    fun exists(file: File): Boolean

    fun isDirectory(file: File): Boolean

    fun createDirectory(file: File)

    fun isCredentialProtected(file: File): Boolean

    fun isExcludedFromBackup(file: File): Boolean

    fun allocatableBytes(file: File): Long?
}

class SystemFileAttributes(private val context: Context) : FileAttributes {
    override fun exists(file: File): Boolean = file.exists()

    override fun isDirectory(file: File): Boolean = file.isDirectory

    override fun createDirectory(file: File) {
        if (!file.mkdirs() && !file.isDirectory) {
            throw IOException("mkdirs failed")
        }
    }

    override fun isCredentialProtected(file: File): Boolean = isWithin(file, context.dataDir)

    override fun isExcludedFromBackup(file: File): Boolean = isWithin(file, context.noBackupFilesDir)

    override fun allocatableBytes(file: File): Long? {
        val manager = context.getSystemService(StorageManager::class.java) ?: return null
        return try {
            val uuid = manager.getUuidForPath(file)
            val bytes = manager.getAllocatableBytes(uuid)
            if (bytes < 0L) null else bytes
        } catch (_: IOException) {
            null
        } catch (_: SecurityException) {
            null
        }
    }

    companion object {
        internal fun isWithin(candidate: File, ancestor: File): Boolean = try {
            val childPath = candidate.canonicalFile.toPath()
            val parentPath = ancestor.canonicalFile.toPath()
            childPath.startsWith(parentPath)
        } catch (_: IOException) {
            false
        }
    }
}
