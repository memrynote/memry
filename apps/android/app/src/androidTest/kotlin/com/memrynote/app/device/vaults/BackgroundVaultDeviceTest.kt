package com.memrynote.app.device.vaults

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.ListenableWorker
import com.memrynote.app.BuildConfig
import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.features.auth.AuthComposition
import com.memrynote.app.features.auth.CLIENT_PLATFORM
import com.memrynote.app.features.sync.VaultBackgroundRunner
import com.memrynote.app.features.vaults.BackgroundVault
import com.memrynote.app.features.vaults.CoreVaultOpener
import com.memrynote.app.features.vaults.IdentityEnsuringOpener
import com.memrynote.app.features.vaults.LocalVaultRegistry
import com.memrynote.app.features.vaults.VaultSelectionStore
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.testing.MemorySecureStore
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.AuthSession
import com.memrynote.core.Reachable
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.VaultSummary
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BackgroundVaultDeviceTest {
    @get:Rule
    val scratch = ScratchDir()
    private val server = MockWebServer()
    private lateinit var app: AppGraph
    private lateinit var opener: IdentityEnsuringOpener
    private lateinit var background: BackgroundVault
    private lateinit var session: AuthSession
    private val secrets = MemorySecureStore()
    private var unlocked = true
    private var lockedStore = false

    @Before
    fun start() = runBlocking {
        val context = object : ContextWrapper(InstrumentationRegistry.getInstrumentation().targetContext) {
            override fun getNoBackupFilesDir(): File = scratch.root
        }
        app = AppGraph(object : Application() {
            override fun getApplicationContext(): Context = context
        })
        app.prefs.loaded.await()
        val store = object : SecureStore by secrets {
            override fun get(key: SecureStoreKey): ByteArray? {
                if (lockedStore) throw SecureStoreException.Locked()
                return secrets.get(key)
            }
        }
        server.start()
        session = app.executor.run {
            AuthSession(
                OkHttpTransport(CoreEventEmitter {}),
                store,
                server.url("").toString().trimEnd('/'),
                CLIENT_PLATFORM,
                AuthComposition.device(BuildConfig.VERSION_NAME, app.thisDevice),
                null
            )
        }
        opener = IdentityEnsuringOpener(CoreVaultOpener(app.vaultFiles, app.executor), store, app.executor)
        background = BackgroundVault(
            app,
            opener,
            app.launchSnapshot,
            app.localVaultStore,
            store,
            app.keyConfirmation,
            { unlocked },
            {
                app.executor.run { session.restore() }
                session
            }
        )
    }

    @After
    fun stop() = runBlocking {
        withContext(Dispatchers.Main) { app.closeVaultGraph() }
        app.scope.coroutineContext[Job]?.cancelAndJoin()
        session.close()
        server.close()
    }

    private suspend fun wake(task: suspend (VaultGraph) -> Unit): ListenableWorker.Result = VaultBackgroundRunner(
        withVault = { run ->
            background.use { graph ->
                graph.backgroundTasks.register("scratch", task)
                run(graph)
            }
        },
        reachability = { Reachable.WIFI },
        mapping = { app.errorMapping },
        notifyExpiring = {}
    ).run(null)

    private suspend fun seedLocal(): String {
        val id = app.localVaultStore.create()
        opener.open(id).vault.close()
        app.launchSnapshot.vaultOpened(id)
        return id
    }

    @Test
    fun noTargetAndLockedStoreDoNotCreateDataAndRetryWritesOnceWithoutNetwork() = runBlocking {
        var writes = 0
        val write: suspend (VaultGraph) -> Unit = { graph ->
            assertNull(app.openVault.value)
            assertNull(graph.filler)
            app.executor.run {
                graph.vault.notesWriter(secrets).use { it.create("Background", null) }
            }
            writes++
        }
        assertEquals(ListenableWorker.Result.success(), wake(write))
        val id = app.localVaultStore.create()
        app.launchSnapshot.vaultOpened(id)
        assertEquals(ListenableWorker.Result.success(), wake(write))
        assertFalse(opener.hasLocalData(id))
        opener.open(id).vault.close()
        unlocked = false
        assertEquals(ListenableWorker.Result.retry(), wake(write))
        unlocked = true
        lockedStore = true
        assertEquals(ListenableWorker.Result.retry(), wake(write))
        lockedStore = false
        assertEquals(0, writes)
        assertEquals(ListenableWorker.Result.success(), wake(write))
        assertEquals(1, writes)
        opener.open(id).vault.use { vault ->
            assertEquals(1, app.executor.run { vault.notes().use { it.list().size } })
        }
        assertNull(app.openVault.value)
        assertEquals(id, app.launchSnapshot.lastVault)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun racingForegroundInheritsHandleAndSwitchCancelsOldTaskBeforePublishingAnotherVault() = runBlocking {
        val id = seedLocal()
        val entered = CompletableDeferred<VaultGraph>()
        val resume = CompletableDeferred<Unit>()
        var late = false
        val worker = launch {
            wake { graph ->
                entered.complete(graph)
                resume.await()
                late = true
            }
        }
        val cold = entered.await()
        assertNull(app.openVault.value)
        withContext(Dispatchers.Main) {
            val selection = VaultSelectionStore(
                LocalVaultRegistry(app.localVaultStore),
                opener,
                app,
                app.launchSnapshot,
                app.telemetry,
                app.errorMapping,
                app.localVaultStore,
                parentScope = app.scope
            )
            selection.load()
            assertSame(cold, app.openVault.value)
            assertEquals(id, cold.vaultId)
            background.use { assertSame(cold.vault, it.vault) }
            assertFalse(cold.vault.uniffiIsDestroyed)
            val next = UUID.randomUUID().toString()
            selection.open(VaultSummary(id = next, name = "Other"))
            resume.complete(Unit)
            worker.join()
            assertFalse(late)
            assertTrue(cold.vault.uniffiIsDestroyed)
            assertEquals(next, app.openVault.value?.vaultId)
            assertEquals(next, app.launchSnapshot.lastVault)
            assertFalse(background.use(id) { error("old notification retargeted") })
            selection.close()
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun accountNeedsRegisteredSessionAndMatchingKeyAndCannotSyncWithoutConfirmation() = runBlocking {
        val id = seedLocal()
        app.localVaultStore.markAttached()
        val key = ByteArray(32) { it.toByte() }
        secrets.set(SecureStoreKey.MASTER_KEY, key)
        val verifier = app.executor.run { com.memrynote.app.app.LaunchSnapshot.deriveVerifier(id, secrets) }
        app.launchSnapshot.vaultRegistered(id, requireNotNull(verifier))
        var visits = 0
        val check: suspend (VaultGraph) -> Unit = { graph ->
            assertNull(graph.filler)
            visits++
        }
        wake(check)
        assertEquals(0, visits)
        secrets.set(SecureStoreKey.REFRESH_TOKEN, "scratch".toByteArray())
        secrets.set(SecureStoreKey.MASTER_KEY, ByteArray(32))
        wake(check)
        assertEquals(0, visits)
        secrets.set(SecureStoreKey.MASTER_KEY, key)
        assertEquals(ListenableWorker.Result.success(), wake(check))
        assertEquals(1, visits)
        app.executor.run { session.markRevoked() }
        wake(check)
        assertEquals(1, visits)
        assertEquals(0, server.requestCount)
    }
}
