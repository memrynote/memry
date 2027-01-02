package com.memrynote.app.seams

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventScope
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.FileProtection
import com.memrynote.core.ProtectionClass
import com.memrynote.core.StorageException
import java.io.File
import java.io.IOException

class VaultFiles(
    private val emitter: CoreEventEmitter,
    private val paths: StoragePaths,
    private val attributes: FileAttributes,
    private val log: Log = Log.storage
) : FileProtection {
    override fun applicationSupportDir(): String {
        hardenDirectory(paths.root)
        return paths.root.path
    }

    override fun setProtection(path: String, `class`: ProtectionClass) {
        val file = File(path)
        val failureMessage =
            when {
                !attributes.exists(file) -> "set a protection class on a path that does not exist"

                else ->
                    when (`class`) {
                        ProtectionClass.COMPLETE_UNTIL_FIRST_USER_AUTHENTICATION ->
                            if (attributes.isCredentialProtected(file)) {
                                null
                            } else {
                                "a path outside credential encrypted storage cannot be protected"
                            }

                        ProtectionClass.COMPLETE -> "the complete protection class does not exist on Android"
                    }
            }
        if (failureMessage != null) {
            throw failure(failureMessage)
        }
    }

    override fun excludeFromBackup(path: String) {
        val file = File(path)
        if (!attributes.exists(file)) {
            throw failure("cannot exclude a path that does not exist from backup")
        }
        if (!attributes.isExcludedFromBackup(file)) {
            throw failure("a path outside the no-backup directory cannot be excluded from backup")
        }
    }

    override fun availableBytes(): ULong {
        val target = if (attributes.exists(paths.root)) paths.root else paths.noBackupDir
        var cause: Throwable? = null
        val bytes =
            try {
                attributes.allocatableBytes(target)
            } catch (e: IOException) {
                cause = e
                null
            } catch (e: SecurityException) {
                cause = e
                null
            } catch (e: IllegalStateException) {
                cause = e
                null
            }
        if (bytes == null || bytes < 0L) {
            val message = "could not read the volume's available capacity"
            throw cause?.let { failure(message, it) } ?: failure(message)
        }
        return bytes.toULong()
    }

    fun prepareVault(vaultId: String): File {
        val directory = vaultDirectory(vaultId)
        val levels =
            listOf(
                paths.root,
                paths.vaults,
                directory,
                File(directory, IMAGES_DIRECTORY_NAME)
            )
        for (level in levels) {
            hardenDirectory(level)
        }
        return directory
    }

    fun vaultsDirectory(): File = paths.vaults

    fun signOutMarker(): File {
        hardenDirectory(paths.root)
        return File(paths.root, SIGN_OUT_MARKER_NAME)
    }

    fun vaultDirectory(vaultId: String): File {
        if (vaultId in INVALID_VAULT_IDS || '/' in vaultId || '\u0000' in vaultId) {
            throw failure("the vault identifier is not a usable path component")
        }
        return File(paths.vaults, vaultId)
    }

    suspend fun <T> openingVault(vaultId: String, create: (suspend (File) -> T)? = null, open: suspend (File) -> T): T {
        val directory = vaultDirectory(vaultId)
        val opened = if (create != null && !attributes.exists(directory)) {
            hardenDirectory(paths.root)
            hardenDirectory(paths.vaults)
            // Rust creates the leaf exclusively; an existing folder must never acquire creation proof.
            create(directory).also { prepareVault(vaultId) }
        } else {
            open(prepareVault(vaultId))
        }
        val dataDb = File(directory, DATA_DATABASE_NAME)
        val indexDb = File(directory, INDEX_DATABASE_NAME)
        val hasDataDb = attributes.exists(dataDb)
        val hasIndexDb = attributes.exists(indexDb)
        if (!hasDataDb && !hasIndexDb) {
            throw failure("the open created no database")
        }
        val confirmed = buildList {
            add(directory)
            val images = File(directory, IMAGES_DIRECTORY_NAME)
            if (attributes.exists(images)) add(images)
            if (hasDataDb) add(dataDb)
            if (hasIndexDb) add(indexDb)
            val vectorsDb = File(directory, VECTOR_DATABASE_NAME)
            if (attributes.exists(vectorsDb)) add(vectorsDb)
        }
        for (item in confirmed) {
            verifyProtectedAndExcluded(item)
        }
        log.info("vault storage confirmed", LogDetail.Count(confirmed.size))
        emitter.emit(CoreEvent(CoreEventTopic.STORAGE, CoreEventScope.Vault(vaultId)))
        return opened
    }

    private fun hardenDirectory(directory: File) {
        if (!attributes.isDirectory(directory)) {
            var cause: Throwable? = null
            try {
                attributes.createDirectory(directory)
            } catch (e: IOException) {
                cause = e
            } catch (e: SecurityException) {
                cause = e
            }
            if (cause != null) {
                throw failure("could not create a directory", cause)
            }
            if (!attributes.isDirectory(directory)) {
                throw failure("a directory reported as created is not there")
            }
        }
        verifyProtectedAndExcluded(directory)
    }

    private fun verifyProtectedAndExcluded(file: File) {
        if (!attributes.isCredentialProtected(file)) {
            throw failure("a path outside credential encrypted storage cannot be protected")
        }
        if (!attributes.isExcludedFromBackup(file)) {
            throw failure("a path outside the no-backup directory cannot be excluded from backup")
        }
    }

    companion object {
        const val VAULTS_DIRECTORY_NAME = StoragePaths.VAULTS_DIR
        const val DATA_DATABASE_NAME = "data.db"
        const val INDEX_DATABASE_NAME = "index.db"
        const val VECTOR_DATABASE_NAME = "vectors.db"
        const val IMAGES_DIRECTORY_NAME = "images"
        const val SIGN_OUT_MARKER_NAME = "signed-out"
        private val INVALID_VAULT_IDS = setOf("", ".", "..")

        private fun failure(what: String): StorageException.Failed = StorageException.Failed(what)

        private fun failure(what: String, cause: Throwable): StorageException.Failed {
            val name = cause::class.java.simpleName.ifEmpty { "Throwable" }
            return StorageException.Failed("$what ($name)")
        }
    }
}
