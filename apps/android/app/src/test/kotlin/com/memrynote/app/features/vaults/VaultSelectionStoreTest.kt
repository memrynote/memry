package com.memrynote.app.features.vaults

import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.features.sync.FakeVaultFilling
import com.memrynote.app.features.sync.SyncTelemetry
import com.memrynote.app.features.sync.VaultFillerMinting
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.unlock.RecordingSecureStore
import com.memrynote.app.seams.FileAttributes
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.VaultFiles
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.CloudResetStatus
import com.memrynote.core.DeviceApprover
import com.memrynote.core.KeyMaterial
import com.memrynote.core.MobileVaultDirectory
import com.memrynote.core.NoHandle
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.StorageException
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.TransportException
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class VaultSelectionStoreTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class FakeFileAttributes : FileAttributes {
        override fun exists(file: File): Boolean = file.exists()

        override fun isDirectory(file: File): Boolean = file.isDirectory

        override fun createDirectory(file: File) {
            file.mkdirs()
        }

        override fun isCredentialProtected(file: File): Boolean = true

        override fun isExcludedFromBackup(file: File): Boolean = true

        override fun allocatableBytes(file: File): Long = 100_000_000L
    }

    private class RecordingHost : OpenVaultHost() {
        val events = mutableListOf<String>()
        var openedVault: Vault? = null
        var openedSummary: VaultSummary? = null
        var openedFiller: VaultFilling? = null
        var pausedCount: Int = 0

        override fun openVaultGraph(
            summary: VaultSummary,
            vault: Vault,
            directory: File,
            filler: VaultFilling?
        ): VaultGraph? {
            openedFiller?.close()
            openedVault?.close()
            openedVault = vault
            openedSummary = summary
            openedFiller = filler
            events.add("open:${summary.id}")
            return null
        }

        override fun pauseVaultSync() {
            pausedCount += 1
        }

        override fun closeVaultGraph() {
            if (openedVault != null) {
                openedFiller?.close()
                openedVault?.close()
                openedFiller = null
                openedVault = null
                openedSummary = null
                events.add("close")
            }
        }
    }

    private class ScriptedRegistry(
        var result: suspend () -> List<VaultSummary> = { emptyList() },
        var namedFn: suspend (VaultSummary) -> VaultSummary = { it }
    ) : VaultRegistry {
        override suspend fun vaults(): List<VaultSummary> = result()

        override suspend fun named(row: VaultSummary): VaultSummary = namedFn(row)
    }

    private class ScriptedOpener(
        private val root: File,
        var localDataIds: Set<String> = emptySet(),
        var openFn: suspend (String) -> OpenedVault = { id ->
            OpenedVault(vault = Vault(NoHandle), directory = File(root, id))
        }
    ) : VaultOpening {
        override suspend fun open(vaultId: String): OpenedVault = openFn(vaultId)

        override fun hasLocalData(vaultId: String): Boolean = vaultId in localDataIds
    }

    private class StubSession(var authState: AuthState = AuthState.Registered) : AuthSessionInterface {
        override fun state(): AuthState = authState

        override fun restore(): AuthState = authState

        override fun markRevoked(): AuthState = AuthState.Revoked

        override fun beginProviderSignIn(provider: AuthProvider): AuthState = error("unused")

        override fun abandonProviderSignIn(): AuthState = error("unused")

        override fun abandonEmailSignIn(): AuthState = error("unused")

        override fun abandonSetup(): AuthState = error("unused")

        override suspend fun requestEmailCode(email: String): AuthState = error("unused")

        override suspend fun resendEmailCode() = Unit

        override suspend fun verifyEmailCode(code: String): AuthState = error("unused")

        override suspend fun registerDevice(): AuthState = error("unused")

        override suspend fun renewSetupToken(): AuthState = error("unused")

        override suspend fun signOut(): AuthState = AuthState.SignedOut

        override suspend fun refresh(): AuthState = AuthState.Registered

        override suspend fun completeProviderSignIn(idToken: String): ProviderSignInOutcome = error("unused")

        override suspend fun billing(): BillingStatus = error("unused")

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = Unit

        override suspend fun deleteVault(vaultId: String) = Unit

        override suspend fun devices(): List<AccountDevice> = emptyList()

        override suspend fun keyMaterial(): KeyMaterial = error("unused")

        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = null

        override suspend fun createFreshVault(): Nothing = error("unexpected createFreshVault")

        var directory: MobileVaultDirectory? = null

        override suspend fun mobileVaults(history: String?): MobileVaultDirectory = checkNotNull(directory)

        var resetStatus: CloudResetStatus? = null

        override suspend fun cloudResetStatus(): CloudResetStatus = checkNotNull(resetStatus)

        override suspend fun requestCloudResetCode(): Nothing = error("unexpected requestCloudResetCode")

        override suspend fun scheduleCloudReset(challengeId: String, code: String, confirmation: String): Nothing =
            error("unexpected scheduleCloudReset")

        override suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String): Nothing =
            error("unexpected recoverPendingReset")

        override suspend fun retryPendingRecovery(): Nothing = error("unexpected retryPendingRecovery")

        override suspend fun cancelCloudReset(requestId: String): Nothing = error("unexpected cancelCloudReset")

        override suspend fun renameDevice(id: String, name: String) = Unit

        override suspend fun revokeDevice(id: String) = Unit

        override suspend fun storage(): StorageUsage = error("unused")

        var cloudVaults: () -> List<VaultSummary> = { emptyList() }

        override suspend fun vaults(): List<VaultSummary> = cloudVaults()

        override suspend fun billingPortalUrl(): String = error("unused")

        override suspend fun checkoutToken(): CheckoutToken = error("unused")

        override suspend fun refreshBilling(): BillingStatus = error("unused")

        override suspend fun registerMobileVault(vaultId: String, name: String, history: String?) = history

        override suspend fun submitAppStoreTransaction(signedTransactionInfo: String): BillingStatus = error("unused")

        override suspend fun sendFeedback(payloadJson: ByteArray) = Unit

        override fun deviceApprover(): DeviceApprover = error("unused")

        override suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery = TelemetryDelivery.ACCEPTED
    }

    private data class Fixtures(
        val noBackup: File,
        val prefs: DevicePrefs,
        val telemetry: Telemetry,
        val snapshot: LaunchSnapshot,
        val local: LocalVaultStore,
        val host: RecordingHost
    )

    private val testLog = Log.capturing { _, _ -> }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = testLog
    )

    private suspend fun TestScope.buildFixtures(startTelemetry: Boolean = false): Fixtures {
        val dispatcher = mainDispatcherRule.dispatcher
        val noBackup = tempFolder.newFolder("no_backup")
        val prefs = DevicePrefs.create(StoragePaths(noBackup), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry = Telemetry(store = MemoryQueue(), scope = backgroundScope, dispatcher = dispatcher)
        if (startTelemetry) {
            telemetry.start(
                context =
                    TelemetryContext(
                        installId = "i1",
                        sessionId = "s1",
                        appVersion = "0.1.0",
                        buildChannel = "debug",
                        locale = "en-US",
                        timezoneOffsetMinutes = 0
                    ),
                allowed = true,
                enabled = true,
                previousVersion = null
            )
        }
        return Fixtures(
            noBackup = noBackup,
            prefs = prefs,
            telemetry = telemetry,
            snapshot = LaunchSnapshot(prefs),
            local = LocalVaultStore(prefs, telemetry),
            host = RecordingHost()
        )
    }

    private fun TestScope.makeStore(
        fx: Fixtures,
        registry: VaultRegistry,
        opener: VaultOpening = ScriptedOpener(fx.noBackup),
        openVaultHost: OpenVaultHost = fx.host,
        account: VaultAccountSupport = VaultAccountSupport()
    ): VaultSelectionStore = VaultSelectionStore(
        registry = registry,
        opener = opener,
        openVaultHost = openVaultHost,
        snapshot = fx.snapshot,
        telemetry = fx.telemetry,
        mapping = testMapping(),
        local = fx.local,
        account = account,
        parentScope = backgroundScope,
        ioDispatcher = mainDispatcherRule.dispatcher,
        syncLog = testLog,
        storageLog = testLog
    )

    @Test
    fun singleVaultAutoOpensPublishesGraphBeforeOpenedAndTracksTelemetry() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures(startTelemetry = true)
        val vaultRow = VaultSummary(id = "v1", name = "Main")
        val order = mutableListOf<String>()

        val store =
            makeStore(
                fx = fx,
                registry = ScriptedRegistry(result = { listOf(vaultRow) }),
                openVaultHost =
                    object : OpenVaultHost() {
                        override fun openVaultGraph(
                            summary: VaultSummary,
                            vault: Vault,
                            directory: File,
                            filler: VaultFilling?
                        ): VaultGraph? {
                            assertEquals("v1", fx.snapshot.lastVault)
                            order.add("graph")
                            return fx.host.openVaultGraph(summary, vault, directory, filler)
                        }

                        override fun closeVaultGraph() = fx.host.closeVaultGraph()
                    }
            )

        val collector =
            backgroundScope.launch {
                store.phase.collect { phase ->
                    if (phase is VaultSelectionPhase.Opened) order.add("opened")
                }
            }

        store.load()
        advanceUntilIdle()
        collector.cancel()

        assertEquals(VaultSelectionPhase.Opened(vaultRow), store.phase.value)
        assertFalse(store.isSwitchable.value)
        assertEquals(listOf("graph", "opened"), order)
        val openedEvents = fx.telemetry.pending().filter { it.name == TelemetryEventName.VAULT_OPENED }
        assertEquals(1, openedEvents.size)
        assertEquals("auto", openedEvents.single().source)
        store.close()
    }

    @Test
    fun freshVaultTakesPrecedenceOverTheRememberedLocalVault() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures()
        val old = VaultSummary(id = "old", name = "Local")
        val fresh = VaultSummary(id = "fresh", name = "New")
        fx.snapshot.vaultOpened(old)
        val opener = ScriptedOpener(fx.noBackup, localDataIds = setOf(old.id, "unverified"))
        val copies = ResetVaultCopies(fx.prefs, opener, "Offline")
        val session = StubSession()
        session.directory = MobileVaultDirectory(listOf(fresh), listOf(old.id, "missing"), "membership", true)
        val store = makeStore(
            fx = fx,
            registry = CoreVaultRegistry(session, CoreExecutor(), copies = copies),
            opener = opener,
            account = VaultAccountSupport(
                session = session,
                syncablePredicate = { !fx.local.isOfflineCopy(it) },
                deriveVerifier = { "verified-$it" }
            )
        )
        store.load(preferredId = fresh.id)
        assertEquals(VaultSelectionPhase.Opened(fresh), store.phase.value)
        assertEquals(fresh.id, fx.snapshot.lastVault)
        val rows = store.accountVaults()
        assertEquals(listOf(fresh.id, old.id), rows.map { it.id })
        store.open(rows.last())
        assertEquals(VaultSelectionPhase.Opened(rows.last()), store.phase.value)
        assertFalse(store.syncable(old.id))
        assertTrue(store.syncable(fresh.id))
        store.close()

        val restarted = LocalVaultStore(fx.prefs, fx.telemetry)
        val snapshot = LaunchSnapshot(fx.prefs)
        val keys = RecordingSecureStore(mapOf(SecureStoreKey.MASTER_KEY to byteArrayOf(1)))
        val offline = makeStore(
            fx = fx.copy(snapshot = snapshot, local = restarted),
            registry = ScriptedRegistry(result = { throw TransportException.Offline() }),
            opener = opener,
            account = VaultAccountSupport(
                session = session,
                syncablePredicate = { !restarted.isOfflineCopy(it) },
                deriveVerifier = { "verified-$it" },
                lookupAccountVault = {
                    snapshot.accountVault(
                        keys,
                        deriveVerifier = { _, id -> "verified-$id" },
                        decryptName = { _, _ -> null },
                        verifierMatches = { a, b -> a == b }
                    )
                }
            )
        )
        offline.load()
        assertEquals(old.id, (offline.phase.value as? VaultSelectionPhase.Opened)?.vault?.id)
        assertFalse(offline.syncable(old.id))
        offline.close()
    }

    @Test
    fun twoVaultsChooseReopenLastSwitchVaultAndHandleOpenFailure() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures()
        val v1 = VaultSummary(id = "v1", name = "Work")
        val v2 = VaultSummary(id = "v2", name = "Personal")
        var failOpen = false

        val store =
            makeStore(
                fx = fx,
                registry = ScriptedRegistry(result = { listOf(v1, v2) }),
                opener =
                    ScriptedOpener(fx.noBackup) { id ->
                        if (failOpen) throw StorageException.Corrupt(path = id)
                        OpenedVault(Vault(NoHandle), File(fx.noBackup, id))
                    }
            )

        store.load()
        assertEquals(VaultSelectionPhase.Choosing(listOf(v1, v2)), store.phase.value)
        assertTrue(store.isSwitchable.value)

        store.open(v2, source = VaultOpenSource.SELECT)
        assertEquals(VaultSelectionPhase.Opened(v2), store.phase.value)
        assertEquals("v2", fx.snapshot.lastVault)

        store.load()
        assertEquals(VaultSelectionPhase.Opened(v2), store.phase.value)

        store.chooseAgain()
        assertNull(fx.snapshot.lastVault)
        assertEquals(VaultSelectionPhase.Choosing(listOf(v1, v2)), store.phase.value)

        failOpen = true
        store.open(v1, source = VaultOpenSource.SELECT)
        val failed = store.phase.value as VaultSelectionPhase.FailedToOpen
        assertEquals(v1, failed.vault)
        assertEquals(ErrorCode("storage.corrupt"), failed.error.code)
        store.close()
    }

    @Test
    fun unreadableAndOfflineAreDistinctFromEmptyAndReopenCachedVaultDuring429OrOutage() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures()
            val cached = VaultSummary(id = "v1", name = null, encryptedName = "enc", nameNonce = "nonce")
            val resolved = cached.copy(name = "My Vault")
            val registry = ScriptedRegistry(namedFn = { if (it.id == "v1") resolved else it })
            val store =
                makeStore(
                    fx = fx,
                    registry = registry,
                    opener = ScriptedOpener(fx.noBackup, localDataIds = setOf("v1")),
                    account =
                        VaultAccountSupport(
                            session = StubSession(AuthState.Registered),
                            lookupAccountVault = { fx.snapshot.lastVaultSummary }
                        )
                )

            registry.result = { throw TransportException.Offline() }
            store.load()
            assertEquals(VaultSelectionPhase.Offline, store.phase.value)

            registry.result = { throw ApiException.MalformedResponse(path = "/sync/vaults", what = "bad json") }
            store.load()
            assertTrue(store.phase.value is VaultSelectionPhase.Unreadable)

            registry.result = { emptyList() }
            store.load()
            assertEquals(VaultSelectionPhase.Empty, store.phase.value)

            fx.snapshot.vaultOpened(cached, verifier = "ver")
            registry.result = { throw ApiException.RateLimited(retryAfterS = 60u, detail = "slow down") }
            store.load()
            assertEquals(VaultSelectionPhase.Opened(resolved), store.phase.value)
            assertEquals(ErrorCode("api.rateLimited"), store.registryNotice.value?.code)

            val v2 = VaultSummary(id = "v2", name = "Second")
            registry.result = { listOf(resolved, v2) }
            store.registryReachable()
            assertNull(store.registryNotice.value)
            assertTrue(store.isSwitchable.value)

            registry.result = { throw TransportException.Offline() }
            store.load()
            registry.result = { listOf(v2) }
            store.registryReachable()
            assertEquals(VaultSelectionPhase.Opened(v2), store.phase.value)
            assertEquals("v1", store.removedVault.value?.id)
            store.dismissRemovedVaultNotice()
            assertNull(store.removedVault.value)
            store.close()
        }

    @Test
    fun resetCopyCannotBeReplacedByAWaitingPhoneVaultEvenWithAnOldPrompt() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures()
        val id = fx.local.create()
        fx.local.markRefusedByLimit()
        val target = VaultSummary(id = "old", name = "Work")
        val files = VaultFiles(CoreEventEmitter {}, StoragePaths(fx.noBackup), FakeFileAttributes(), testLog)
        val source = File(files.prepareVault(id), "data.db").apply { writeText("phone") }
        val copy = File(files.prepareVault(target.id), "data.db").apply { writeText("only remaining copy") }
        val session = StubSession().apply {
            cloudVaults = { listOf(target) }
            resetStatus = CloudResetStatus.None
        }
        val store = makeStore(
            fx = fx,
            registry = ScriptedRegistry(result = { listOf(target, requireNotNull(fx.local.summary)) }),
            account = VaultAccountSupport(
                session = session,
                executor = CoreExecutor(),
                syncablePredicate = { !fx.local.isOfflineCopy(it) },
                localMerge = LocalVaultMerge(files, hasPending = { false }, log = testLog)
            )
        )
        store.load()
        val prompt = requireNotNull(store.localPrompt.value)
        session.cloudVaults = { throw TransportException.Offline() }
        store.mergeLocalVault(prompt)
        assertEquals("only remaining copy", copy.readText())
        assertEquals("phone", source.readText())
        assertNotNull(store.localPrompt.value?.failure)

        session.cloudVaults = { emptyList() }
        store.mergeLocalVault(prompt)
        assertEquals("only remaining copy", copy.readText())
        assertEquals("phone", source.readText())

        session.cloudVaults = { listOf(target) }
        session.resetStatus = CloudResetStatus.Scheduled("pending", 1234L)
        store.mergeLocalVault(prompt)
        assertEquals("only remaining copy", copy.readText())
        assertEquals("phone", source.readText())

        session.resetStatus = CloudResetStatus.None
        fx.prefs.set(DevicePrefs.Keys.offlineCopies, setOf(target.id))
        store.mergeLocalVault(prompt)

        assertEquals("only remaining copy", copy.readText())
        assertEquals("phone", source.readText())
        assertEquals(id, fx.local.id)
        assertNull(store.localPrompt.value)
        store.close()
    }

    @Test
    fun fullQuotaOpensAccountVaultOffersPromptKeepsFailedMergeRetryableAndMergesOnSuccess() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures()
            val localId = fx.local.create()
            fx.local.markRefusedByLimit()
            val accountSummary = VaultSummary(id = "acct-1", name = "Work")
            val files = VaultFiles(CoreEventEmitter {}, StoragePaths(fx.noBackup), FakeFileAttributes(), testLog)
            val localDir = files.prepareVault(localId).also { File(it, "data.db").writeText("local-note-content") }
            val acctDir = files.prepareVault("acct-1").also { File(it, "data.db").writeText("account-copy") }
            var targetHasPending = true
            val merge =
                LocalVaultMerge(
                    files = files,
                    hasPending = { targetHasPending },
                    ioDispatcher = mainDispatcherRule.dispatcher,
                    log = testLog
                )
            val registry = ScriptedRegistry(result = { listOf(accountSummary, requireNotNull(fx.local.summary)) })
            fx.snapshot.vaultOpened(localId)

            val store =
                makeStore(
                    fx = fx,
                    registry = registry,
                    account =
                        VaultAccountSupport(
                            session = StubSession().apply {
                                cloudVaults = { listOf(accountSummary) }
                                resetStatus = CloudResetStatus.None
                            },
                            executor = CoreExecutor(),
                            syncablePredicate = { !fx.local.isUnattached(it) },
                            localMerge = merge
                        )
                )

            store.load()
            assertEquals(VaultSelectionPhase.Opened(accountSummary), store.phase.value)
            assertEquals(localId, store.localPrompt.value?.local?.id)

            store.keepLocalVault()
            assertNull(store.localPrompt.value)
            assertTrue(store.canAskAboutLocalVault.value)

            store.askAboutLocalVault()
            assertNotNull(store.localPrompt.value)

            store.mergeLocalVault(requireNotNull(store.localPrompt.value))
            assertEquals(localId, fx.local.id)
            assertEquals(ErrorCode("vault.mergeBlocked"), store.localPrompt.value?.failure?.code)
            assertEquals("local-note-content", File(localDir, "data.db").readText())

            targetHasPending = false
            registry.result = { listOf(accountSummary) }
            store.mergeLocalVault(requireNotNull(store.localPrompt.value))
            assertNull(fx.local.id)
            assertNull(store.localPrompt.value)
            assertFalse(localDir.exists())
            assertEquals("local-note-content", File(acctDir, "data.db").readText())
            store.close()
        }

    @Test
    fun interruptedOpenClosesLeakedVaultHandleWithoutPublishingGraph() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures()
        val firstStarted = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val firstVault = Vault(NoHandle)
        val secondVault = Vault(NoHandle)
        val v1 = VaultSummary(id = "v1", name = "First")
        val v2 = VaultSummary(id = "v2", name = "Second")

        val store =
            makeStore(
                fx = fx,
                registry = ScriptedRegistry(result = { listOf(v1, v2) }),
                opener =
                    ScriptedOpener(fx.noBackup) { id ->
                        if (id == "v1") {
                            firstStarted.complete(Unit)
                            gate.await()
                            OpenedVault(firstVault, File(fx.noBackup, id))
                        } else {
                            OpenedVault(secondVault, File(fx.noBackup, id))
                        }
                    }
            )

        val firstJob = backgroundScope.launch { store.open(v1, source = VaultOpenSource.SELECT) }
        firstStarted.await()
        store.open(v2, source = VaultOpenSource.SELECT)
        gate.complete(Unit)
        firstJob.join()

        assertTrue(firstVault.uniffiIsDestroyed)
        assertFalse(secondVault.uniffiIsDestroyed)
        assertEquals(VaultSelectionPhase.Opened(v2), store.phase.value)
        assertEquals(listOf("open:v2"), fx.host.events)
        store.close()
    }

    @Test
    fun reconnectBackoffStillOpensTheLocalVaultWithoutSync() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures()
        val row = VaultSummary(id = "v1", name = "Work")
        val store = makeStore(
            fx = fx,
            registry = ScriptedRegistry(result = { listOf(row) }),
            account = VaultAccountSupport(session = StubSession(AuthState.Refreshing))
        )

        store.open(row)

        assertEquals(VaultSelectionPhase.Opened(row), store.phase.value)
        assertEquals(row, fx.host.openedSummary)
        assertNull(fx.host.openedFiller)
        store.close()
    }

    @Test
    fun expiryWhileOpeningStillShowsTheVaultWithoutSync() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures()
        val session = StubSession()
        val row = VaultSummary(id = "v1", name = "Work")
        val mint = object : VaultFillerMinting {
            override suspend fun filler(vault: Vault, vaultId: String, vaultName: String): VaultFilling {
                session.authState = AuthState.SessionExpired
                return FakeVaultFilling()
            }
        }
        val store = makeStore(
            fx = fx,
            registry = ScriptedRegistry(result = { listOf(row) }),
            account = VaultAccountSupport(session = session, syncablePredicate = { true }, fillerMint = mint)
        )

        store.load()

        assertEquals(VaultSelectionPhase.Opened(row), store.phase.value)
        assertEquals(row, fx.host.openedSummary)
        assertNull(fx.host.openedFiller)
        store.close()
    }

    @Test
    fun sessionExpiredReopensCachedVaultWithLocalDataWithoutTouchingRegistry() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures()
            val cached = VaultSummary(id = "v1", name = "Work")
            fx.snapshot.vaultOpened(cached, verifier = "ver")
            var registryCalls = 0

            val store =
                makeStore(
                    fx = fx,
                    registry =
                        ScriptedRegistry(
                            result = {
                                registryCalls += 1
                                error("registry must not be called while expired")
                            },
                            namedFn = { it.copy(name = "Work") }
                        ),
                    opener = ScriptedOpener(fx.noBackup, localDataIds = setOf("v1")),
                    account =
                        VaultAccountSupport(
                            session = StubSession(AuthState.SessionExpired),
                            lookupAccountVault = { fx.snapshot.lastVaultSummary }
                        )
                )

            store.load()
            assertEquals(0, registryCalls)
            assertEquals(VaultSelectionPhase.Opened(cached), store.phase.value)
            assertNull(store.localPrompt.value)
            store.close()
        }

    @Test
    fun openMintsFillerForSyncableVaultSkipsUnsyncableAndFailsOpenWhenMintThrows() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures(startTelemetry = true)
            val syncableVault = VaultSummary(id = "v-sync", name = "Work")
            val localOnlyVault = VaultSummary(id = "v-local", name = "Phone")
            val minted = FakeVaultFilling()
            var failMint = false
            val mint =
                object : VaultFillerMinting {
                    override suspend fun filler(vault: Vault, vaultId: String, vaultName: String): VaultFilling {
                        if (failMint) throw StorageException.Failed("broken")
                        return minted
                    }
                }
            val syncTelemetry = SyncTelemetry(fx.telemetry, testMapping(), this)
            val store =
                makeStore(
                    fx = fx,
                    registry = ScriptedRegistry(result = { listOf(syncableVault, localOnlyVault) }),
                    account =
                        VaultAccountSupport(
                            session = StubSession(AuthState.Registered),
                            syncablePredicate = { it == "v-sync" },
                            fillerMint = mint,
                            syncTelemetry = syncTelemetry
                        )
                )

            store.open(syncableVault)
            advanceUntilIdle()
            assertEquals(VaultSelectionPhase.Opened(syncableVault), store.phase.value)
            assertEquals(minted, fx.host.openedFiller)
            assertTrue(fx.telemetry.pending().any { it.name == TelemetryEventName.SYNC_ENABLED })

            store.pauseSync()
            assertEquals(1, fx.host.pausedCount)

            store.open(localOnlyVault)
            advanceUntilIdle()
            assertEquals(VaultSelectionPhase.Opened(localOnlyVault), store.phase.value)
            assertNull(fx.host.openedFiller)

            failMint = true
            store.open(syncableVault)
            advanceUntilIdle()
            assertTrue(store.phase.value is VaultSelectionPhase.FailedToOpen)
            store.close()
        }
}
