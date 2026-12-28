package com.memrynote.app.seams

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventScope
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.core.ProtectionClass
import com.memrynote.core.StorageException
import java.io.File
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VaultFilesTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class FakeFileAttributes(private val credentialRoot: File, private val noBackupRoot: File) :
        FileAttributes {
        var allocatable: Long? = 1024L * 1024L * 100L
        var allocatableError: Throwable? = null
        var createDirectoryError: Throwable? = null
        var hideCreatedDirectory = false

        override fun exists(file: File): Boolean = file.exists()

        override fun isDirectory(file: File): Boolean = !hideCreatedDirectory && file.isDirectory

        override fun createDirectory(file: File) {
            createDirectoryError?.let { throw it }
            if (!file.mkdirs() && !file.isDirectory) {
                throw IOException("mkdirs failed")
            }
        }

        override fun isCredentialProtected(file: File): Boolean = SystemFileAttributes.isWithin(file, credentialRoot)

        override fun isExcludedFromBackup(file: File): Boolean = SystemFileAttributes.isWithin(file, noBackupRoot)

        override fun allocatableBytes(file: File): Long? {
            allocatableError?.let { throw it }
            return allocatable
        }
    }

    @Test
    fun createsRootOnDemandAndFollowsContractedVaultLayout() {
        val dataDir = tempFolder.newFolder("app_data")
        val noBackupDir = File(dataDir, "no_backup").apply { mkdirs() }
        val paths = StoragePaths(noBackupDir)
        val attrs = FakeFileAttributes(dataDir, noBackupDir)
        val vaultFiles = VaultFiles(CoreEventEmitter { }, paths, attrs)

        assertEquals("vault", VaultFiles.VAULTS_DIRECTORY_NAME)
        assertEquals("data.db", VaultFiles.DATA_DATABASE_NAME)
        assertEquals("index.db", VaultFiles.INDEX_DATABASE_NAME)
        assertEquals("vectors.db", VaultFiles.VECTOR_DATABASE_NAME)
        assertEquals("images", VaultFiles.IMAGES_DIRECTORY_NAME)

        // vaultsDirectory does not create the directory.
        assertFalse(vaultFiles.vaultsDirectory().exists())
        assertEquals(File(File(noBackupDir, "memry"), "vault"), vaultFiles.vaultsDirectory())

        val rootPath = vaultFiles.applicationSupportDir()
        assertEquals(File(noBackupDir, "memry").path, rootPath)
        assertTrue(paths.root.isDirectory)

        val vaultDir = vaultFiles.prepareVault("vault-1")
        assertEquals(File(paths.vaults, "vault-1"), vaultDir)
        assertTrue(vaultDir.isDirectory)
        assertTrue(File(vaultDir, "images").isDirectory)
    }

    @Test
    fun setProtectionAndExcludeFromBackupRefuseMissingCompleteAndOutsidePaths() {
        val dataDir = tempFolder.newFolder("app_data")
        val noBackupDir = File(dataDir, "no_backup").apply { mkdirs() }
        val filesDir = File(dataDir, "files").apply { mkdirs() }
        val outsideDir = tempFolder.newFolder("outside")
        val paths = StoragePaths(noBackupDir)
        val attrs = FakeFileAttributes(dataDir, noBackupDir)
        val vaultFiles = VaultFiles(CoreEventEmitter { }, paths, attrs)

        val insideFile = File(noBackupDir, "test.db").apply { writeBytes(byteArrayOf(1)) }
        val backedUpFile = File(filesDir, "backed-up.db").apply { writeBytes(byteArrayOf(1)) }
        val outsideFile = File(outsideDir, "outside.db").apply { writeBytes(byteArrayOf(1)) }
        val missingFile = File(noBackupDir, "does-not-exist.db")

        // Valid paths succeed.
        vaultFiles.setProtection(insideFile.path, ProtectionClass.COMPLETE_UNTIL_FIRST_USER_AUTHENTICATION)
        vaultFiles.excludeFromBackup(insideFile.path)

        // Missing paths fail without leaking the path.
        assertFailedWithoutPath(missingFile.path) {
            vaultFiles.setProtection(missingFile.path, ProtectionClass.COMPLETE_UNTIL_FIRST_USER_AUTHENTICATION)
        }
        assertFailedWithoutPath(missingFile.path) {
            vaultFiles.excludeFromBackup(missingFile.path)
        }

        // COMPLETE protection class is refused on Android.
        assertFailedWithoutPath(insideFile.path) {
            vaultFiles.setProtection(insideFile.path, ProtectionClass.COMPLETE)
        }

        // Outside credential-encrypted storage is refused for protection.
        assertFailedWithoutPath(outsideFile.path) {
            vaultFiles.setProtection(outsideFile.path, ProtectionClass.COMPLETE_UNTIL_FIRST_USER_AUTHENTICATION)
        }

        // Outside noBackupFilesDir is refused for backup exclusion.
        assertFailedWithoutPath(backedUpFile.path) {
            vaultFiles.excludeFromBackup(backedUpFile.path)
        }
    }

    @Test
    fun availableBytesReturnsCapacityAndNeverReturnsZeroForUnknown() {
        val dataDir = tempFolder.newFolder("app_data")
        val noBackupDir = File(dataDir, "no_backup").apply { mkdirs() }
        val attrs = FakeFileAttributes(dataDir, noBackupDir)
        val vaultFiles = VaultFiles(CoreEventEmitter { }, StoragePaths(noBackupDir), attrs)

        attrs.allocatable = 42_000L
        assertEquals(42_000UL, vaultFiles.availableBytes())

        attrs.allocatable = null
        assertFailedWithoutPath(noBackupDir.path) { vaultFiles.availableBytes() }

        attrs.allocatable = -1L
        assertFailedWithoutPath(noBackupDir.path) { vaultFiles.availableBytes() }

        attrs.allocatableError = IOException(noBackupDir.path)
        assertFailedWithoutPath(noBackupDir.path) { vaultFiles.availableBytes() }
    }

    @Test
    fun refusesUnusableVaultIdentifiers() {
        val dataDir = tempFolder.newFolder("app_data")
        val noBackupDir = File(dataDir, "no_backup").apply { mkdirs() }
        val vaultFiles =
            VaultFiles(
                CoreEventEmitter { },
                StoragePaths(noBackupDir),
                FakeFileAttributes(dataDir, noBackupDir)
            )

        for (bad in listOf("", ".", "..", "a/b", "vault\u0000id")) {
            assertFailedWithoutPath(noBackupDir.path) {
                vaultFiles.prepareVault(bad)
            }
        }
    }

    @Test
    fun openingVaultPreparesOpensConfirmsDatabasesAndEmitsVaultScopedEvent() = runTest {
        val dataDir = tempFolder.newFolder("app_data")
        val noBackupDir = File(dataDir, "no_backup").apply { mkdirs() }
        val events = mutableListOf<CoreEvent>()
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val vaultFiles =
            VaultFiles(
                emitter = CoreEventEmitter { events.add(it) },
                paths = StoragePaths(noBackupDir),
                attributes = FakeFileAttributes(dataDir, noBackupDir),
                log = Log.capturing { level, line -> logs.add(level to line) }
            )

        // Fails if open creates neither data.db nor index.db.
        try {
            vaultFiles.openingVault("vault-empty") { _ -> }
            fail("expected Failed when no database was created")
        } catch (e: StorageException.Failed) {
            assertEquals("the open created no database", e.what)
        }
        assertTrue(events.isEmpty())

        // Succeeds when Vault.open creates only data.db (index.db opens lazily on search).
        val dataOnly =
            vaultFiles.openingVault("vault-data-only") { dir ->
                File(dir, VaultFiles.DATA_DATABASE_NAME).writeBytes(byteArrayOf(1))
                "data-only"
            }
        assertEquals("data-only", dataOnly)

        // Succeeds when both data.db and index.db exist.
        val result =
            vaultFiles.openingVault("vault-main") { dir ->
                assertTrue(dir.isDirectory)
                assertTrue(File(dir, VaultFiles.IMAGES_DIRECTORY_NAME).isDirectory)
                File(dir, VaultFiles.DATA_DATABASE_NAME).writeBytes(byteArrayOf(1))
                File(dir, VaultFiles.INDEX_DATABASE_NAME).writeBytes(byteArrayOf(2))
                "opened"
            }

        assertEquals("opened", result)
        assertEquals(
            listOf(
                CoreEvent(CoreEventTopic.STORAGE, CoreEventScope.Vault("vault-data-only")),
                CoreEvent(CoreEventTopic.STORAGE, CoreEventScope.Vault("vault-main"))
            ),
            events
        )
        assertEquals(
            listOf(
                LogLevel.INFO to "vault storage confirmed [count=3]",
                LogLevel.INFO to "vault storage confirmed [count=4]"
            ),
            logs
        )
    }

    @Test
    fun directoryCreationFailureMapsToFailedWithoutPath() {
        val dataDir = tempFolder.newFolder("app_data")
        val noBackupDir = File(dataDir, "no_backup").apply { mkdirs() }
        val attrs = FakeFileAttributes(dataDir, noBackupDir)
        attrs.createDirectoryError = IOException("cannot create ${noBackupDir.path}/memry")
        val vaultFiles = VaultFiles(CoreEventEmitter { }, StoragePaths(noBackupDir), attrs)

        assertFailedWithoutPath(noBackupDir.path) {
            vaultFiles.applicationSupportDir()
        }
    }

    private fun assertFailedWithoutPath(forbiddenPath: String, block: () -> Unit) {
        try {
            block()
            fail("expected StorageException.Failed")
        } catch (e: StorageException.Failed) {
            assertFalse("error leaked path: ${e.what}", e.what.contains(forbiddenPath))
        }
    }
}
