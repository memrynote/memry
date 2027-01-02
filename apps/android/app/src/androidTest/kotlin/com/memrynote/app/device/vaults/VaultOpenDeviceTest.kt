package com.memrynote.app.device.vaults

import android.app.Application
import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.BuildConfig
import com.memrynote.app.app.AppGraph
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.device.auth.PrivateOrigins
import com.memrynote.app.features.auth.AuthComposition
import com.memrynote.app.features.auth.CLIENT_PLATFORM
import com.memrynote.app.features.vaults.CoreVaultOpener
import com.memrynote.app.features.vaults.IdentityEnsuringOpener
import com.memrynote.app.features.vaults.LocalVaultAttach
import com.memrynote.app.features.vaults.LocalVaultContent
import com.memrynote.app.features.vaults.LocalVaultMerge
import com.memrynote.app.features.vaults.LocalVaultMergeBlocked
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.SystemFileAttributes
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.AuthSession
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.SyncException
import com.memrynote.core.VaultSummary
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import mockwebserver3.MockResponse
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
    fun limitThenExplicitMergePreservesOfflineDeletionAndQueuedNote() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val paths = StoragePaths(scratchRoot)
        val emitter = CoreEventEmitter {}
        val files = VaultFiles(emitter, paths, SystemFileAttributes(context))
        val secrets = AtomicSecretFiles(paths.secureStore)
        val store = KeystoreSecureStore(emitter, KeystoreSecretBox(keyAlias), secrets) { true }
        val executor = CoreExecutor()
        val local = UUID.randomUUID().toString()
        val target = VaultSummary(UUID.randomUUID().toString(), "Account")
        val opener = IdentityEnsuringOpener(
            CoreVaultOpener(files, executor) { id -> store.takeIf { local == id } },
            store,
            executor
        )
        val note = opener.open(local).vault.use { vault ->
            executor.run {
                vault.notesWriter(store).use { writer ->
                    writer.delete(writer.create("Trash", null))
                    writer.create("Keep", null)
                }
            }
        }
        PrivateOrigins().use { origins ->
            val server = origins.first
            val url = origins.origin(server)
            store.set(SecureStoreKey.ACCESS_TOKEN, origins.accessToken)
            store.set(SecureStoreKey.REFRESH_TOKEN, "fixture".toByteArray())
            store.set(SecureStoreKey.MASTER_KEY, ByteArray(32) { 1 })
            val device = AuthComposition.device(BuildConfig.VERSION_NAME, ThisDevice(context))
            val session = executor.run {
                AuthSession(origins.transport(url), store, url, CLIENT_PLATFORM, device, null)
            }
            session.use { auth ->
                val content = LocalVaultContent(opener, auth, executor)
                assertFalse(content.isEmpty(local))
                val limit = """{"error":{"code":"SYNC_VAULT_LIMIT_EXCEEDED","message":"full"}}"""
                server.enqueue(MockResponse.Builder().code(402).body(limit).build())
                try {
                    content.register(local, "Local")
                    fail("expected limit")
                } catch (error: SyncException.Api) {
                    assertTrue(LocalVaultAttach.isVaultLimit(error))
                }
                val pending = opener.open(local).vault.use { vault ->
                    executor.run { vault.sync(auth).use { it.pendingChanges() } }
                }
                assertEquals(2u, pending)
                opener.open(target.id).vault.close()
                LocalVaultMerge(files, { !content.isEmpty(it) }, content::confirmMerge).run(local, target)
                opener.open(target.id).vault.use { vault ->
                    executor.run {
                        assertEquals(pending, vault.sync(auth).use { it.pendingChanges() })
                        assertEquals("Keep", vault.notes().read(note)?.summary?.title)
                    }
                }
                assertEquals(1, server.requestCount)
            }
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
        val blockedMerge = LocalVaultMerge(files, { true }, { _, _ -> error("blocked") })
        try {
            blockedMerge.run(localId = localId, into = accountSummary)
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
        val cleanMerge = LocalVaultMerge(files, { false }, { _, _ -> })
        cleanMerge.run(localId = localId, into = accountSummary)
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
