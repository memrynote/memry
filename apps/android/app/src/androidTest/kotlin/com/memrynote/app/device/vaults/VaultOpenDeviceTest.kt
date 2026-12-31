package com.memrynote.app.device.vaults

import android.app.Application
import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.app.AppGraph
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.features.vaults.CoreVaultOpener
import com.memrynote.app.features.vaults.IdentityEnsuringOpener
import com.memrynote.app.features.vaults.LocalVaultMerge
import com.memrynote.app.features.vaults.LocalVaultMergeBlocked
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.SystemFileAttributes
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.VaultSummary
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VaultOpenDeviceTest {
    private lateinit var scratchRoot: File
    private lateinit var keyAlias: String

    @Before
    fun setUp() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val suffix = UUID.randomUUID().toString()
        scratchRoot = File(context.noBackupFilesDir, "test-vaults-$suffix")
        scratchRoot.mkdirs()
        keyAlias = "test.vaultopen.$suffix"
    }

    @After
    fun tearDown() {
        scratchRoot.deleteRecursively()
        runCatching {
            val ks = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (ks.containsAlias(keyAlias)) ks.deleteEntry(keyAlias)
        }
    }

    @Test
    fun opensRealVaultThroughCoreVaultOpenerCreatesDatabasesClosesAndReopensPreservingNotes() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val app = context.applicationContext as Application
        val paths = StoragePaths(scratchRoot)
        val emitter = CoreEventEmitter {}
        val files = VaultFiles(emitter = emitter, paths = paths, attributes = SystemFileAttributes(context))
        val secureStore =
            KeystoreSecureStore(
                emitter = emitter,
                box = KeystoreSecretBox(alias = keyAlias),
                files = AtomicSecretFiles(paths.secureStore),
                userUnlocked = { context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: true }
            )
        val executor = CoreExecutor(threadName = "device-test-vault-open")
        val opener =
            IdentityEnsuringOpener(
                inner = CoreVaultOpener(files = files, executor = executor),
                secureStore = secureStore,
                executor = executor
            )
        val vaultId = UUID.randomUUID().toString().lowercase()
        val summary = VaultSummary(id = vaultId, name = "Android phone")
        val appGraph = AppGraph(app)

        val opened = opener.open(vaultId)
        val expectedDir = File(File(scratchRoot, "memry/${VaultFiles.VAULTS_DIRECTORY_NAME}"), vaultId)
        assertEquals(expectedDir.canonicalFile, opened.directory.canonicalFile)
        assertTrue(File(opened.directory, VaultFiles.DATA_DATABASE_NAME).exists())
        assertTrue(opener.hasLocalData(vaultId))

        // Write a real note and verify its id and content survive close + reopen.
        val createdId =
            executor.run {
                opened.vault.notesWriter(secureStore).create(title = "Offline First", folderPath = null)
            }
        withContext(Dispatchers.Main) {
            appGraph.openVaultGraph(summary, opened.vault, opened.directory)
            assertNotNull(appGraph.openVault.value)
            appGraph.closeVaultGraph()
        }
        assertTrue(opened.vault.uniffiIsDestroyed)

        val reopened = opener.open(vaultId)
        try {
            val readBack = executor.run { reopened.vault.notes().read(createdId) }
            assertEquals(createdId, readBack?.summary?.id)
            assertEquals("Offline First", readBack?.summary?.title)
        } finally {
            reopened.vault.close()
        }
    }

    @Test
    fun localVaultMergePreservesItemIdsAndContentsAfterBlockedRetryAndSuccess() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val paths = StoragePaths(scratchRoot)
        val emitter = CoreEventEmitter {}
        val files = VaultFiles(emitter = emitter, paths = paths, attributes = SystemFileAttributes(context))
        val secureStore =
            KeystoreSecureStore(
                emitter = emitter,
                box = KeystoreSecretBox(alias = keyAlias),
                files = AtomicSecretFiles(paths.secureStore),
                userUnlocked = { context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: true }
            )
        val executor = CoreExecutor(threadName = "device-test-vault-merge")
        val opener =
            IdentityEnsuringOpener(
                inner = CoreVaultOpener(files = files, executor = executor),
                secureStore = secureStore,
                executor = executor
            )
        val localId = UUID.randomUUID().toString().lowercase()
        val accountId = UUID.randomUUID().toString().lowercase()
        val accountSummary = VaultSummary(id = accountId, name = "Account Vault")

        // Create a populated local vault and a populated account vault.
        val localOpened = opener.open(localId)
        val localNoteId =
            executor.run {
                localOpened.vault.notesWriter(secureStore).create(title = "Local Note Kept", folderPath = null)
            }
        localOpened.vault.close()

        val accountOpened = opener.open(accountId)
        val accountNoteId =
            executor.run {
                accountOpened.vault.notesWriter(secureStore).create(title = "Account Note", folderPath = null)
            }
        accountOpened.vault.close()

        // Blocked merge leaves both vaults' items and contents untouched.
        val blockedMerge = LocalVaultMerge(files = files, hasPending = { true })
        try {
            blockedMerge.run(localId = localId, into = accountSummary, isOfflineCopy = { false })
            fail("expected LocalVaultMergeBlocked")
        } catch (_: LocalVaultMergeBlocked) {
            // Expected
        }
        val checkLocal = opener.open(localId)
        assertEquals("Local Note Kept", executor.run { checkLocal.vault.notes().read(localNoteId)?.summary?.title })
        checkLocal.vault.close()
        val checkAcct = opener.open(accountId)
        assertEquals("Account Note", executor.run { checkAcct.vault.notes().read(accountNoteId)?.summary?.title })
        checkAcct.vault.close()

        // Retry after pending changes clear merges local database into account vault id.
        val cleanMerge = LocalVaultMerge(files = files, hasPending = { false })
        cleanMerge.run(localId = localId, into = accountSummary, isOfflineCopy = { false })
        assertFalse(files.vaultDirectory(localId).exists())

        val merged = opener.open(accountId)
        try {
            val readBack = executor.run { merged.vault.notes().read(localNoteId) }
            assertEquals(localNoteId, readBack?.summary?.id)
            assertEquals("Local Note Kept", readBack?.summary?.title)
        } finally {
            merged.vault.close()
        }
    }
}
