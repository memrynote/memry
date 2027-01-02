package com.memrynote.app.features.vaults

import com.memrynote.app.app.AppFlow
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.features.auth.AuthPhase
import com.memrynote.app.features.auth.ShellErrors
import com.memrynote.app.features.auth.SignInAction
import com.memrynote.app.features.auth.SignInStore
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.CloudResetStore
import com.memrynote.app.features.unlock.EncryptionGateCoordinator
import com.memrynote.app.features.unlock.FakeQrScanner
import com.memrynote.app.features.unlock.FakeRecoveryCrypto
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.unlock.UnlockPhase
import com.memrynote.app.features.unlock.hasPendingRecovery
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.CloudResetStatus
import com.memrynote.core.DeviceApprover
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.KeyMaterial
import com.memrynote.core.NoHandle
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.Reachable
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.TransportException
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class AppFlowTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class MemorySecureStore : SecureStore {
        private val map = mutableMapOf<SecureStoreKey, ByteArray>()

        override fun get(key: SecureStoreKey): ByteArray? = map[key]?.copyOf()

        override fun set(key: SecureStoreKey, value: ByteArray) {
            map[key] = value.copyOf()
        }

        override fun delete(key: SecureStoreKey) {
            map.remove(key)
        }

        override fun clear() {
            map.clear()
        }
    }

    private class RecordingHost : OpenVaultHost() {
        var closeCount = 0

        override fun openVaultGraph(
            summary: VaultSummary,
            vault: Vault,
            directory: File,
            filler: VaultFilling?
        ): VaultGraph? = null

        override fun closeVaultGraph() {
            closeCount += 1
        }
    }

    private class StubSession(var currentState: AuthState = AuthState.SignedOut) : AuthSessionInterface {
        override fun state(): AuthState = currentState

        override fun restore(): AuthState = currentState

        override fun markRevoked(): AuthState = AuthState.Revoked

        override fun beginProviderSignIn(provider: AuthProvider): AuthState = error("unused")

        override fun abandonProviderSignIn(): AuthState = AuthState.SessionExpired

        override fun abandonEmailSignIn(): AuthState {
            currentState = AuthState.SessionExpired
            return currentState
        }

        override fun abandonSetup(): AuthState = AuthState.SessionExpired

        override suspend fun requestEmailCode(email: String): AuthState {
            currentState = AuthState.AwaitingOtp(email)
            return currentState
        }

        override suspend fun resendEmailCode() = Unit

        override suspend fun verifyEmailCode(code: String): AuthState = error("unused")

        override suspend fun registerDevice(): AuthState = error("unused")

        override suspend fun renewSetupToken(): AuthState = error("unused")

        override suspend fun signOut(): AuthState {
            currentState = AuthState.SignedOut
            return currentState
        }

        override suspend fun refresh(): AuthState = AuthState.Registered

        override suspend fun completeProviderSignIn(idToken: String): ProviderSignInOutcome = error("unused")

        var expireOnBilling = false
        var plan = freeBilling()
        var resetStatus: CloudResetStatus? = null
        var resetFailure: AuthException? = null

        override suspend fun billing(): BillingStatus {
            if (expireOnBilling) {
                currentState = AuthState.SessionExpired
                throw ApiException.Unauthorized("AUTH_INVALID_TOKEN", "Session expired")
            }
            return plan
        }

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = Unit

        override suspend fun deleteVault(vaultId: String) = Unit

        override suspend fun devices(): List<AccountDevice> = emptyList()

        override suspend fun keyMaterial(): KeyMaterial = error("unused")

        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = null

        override suspend fun createFreshVault(): Nothing = error("unexpected createFreshVault")

        override suspend fun mobileVaults(history: String?): Nothing = error("unexpected mobileVaults")

        override suspend fun cloudResetStatus(): CloudResetStatus {
            resetFailure?.let { throw it }
            return checkNotNull(resetStatus)
        }

        override suspend fun requestCloudResetCode(): Nothing = error("unexpected requestCloudResetCode")

        override suspend fun scheduleCloudReset(challengeId: String, code: String, confirmation: String): Nothing =
            error("unexpected scheduleCloudReset")

        override suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String): Nothing =
            error("unexpected recoverPendingReset")

        override suspend fun retryPendingRecovery(): Nothing = throw checkNotNull(resetFailure)

        override suspend fun cancelCloudReset(requestId: String): Nothing = error("unexpected cancelCloudReset")

        override suspend fun renameDevice(id: String, name: String) = Unit

        override suspend fun revokeDevice(id: String) = Unit

        override suspend fun storage(): StorageUsage = error("unused")

        override suspend fun vaults(): List<VaultSummary> = emptyList()

        override suspend fun billingPortalUrl(): String = error("unused")

        override suspend fun checkoutToken(): CheckoutToken = error("unused")

        override suspend fun refreshBilling(): BillingStatus = freeBilling()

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
        val local: LocalVaultStore,
        val snapshot: LaunchSnapshot,
        val host: RecordingHost,
        val mapping: ErrorMapping,
        val executor: CoreExecutor,
        val reachability: MutableStateFlow<Reachable>,
        val authPhase: MutableStateFlow<AuthPhase>,
        val unlockFlow: MutableStateFlow<UnlockFlow?>
    )

    private inner class CountingFactory(private val fx: Fixtures, private val scope: TestScope) : VaultStoreFactory {
        var syncedCreated = 0
        var signedInLocalCreated = 0
        var registryRechecks = 0
        val keys = MemorySecureStore()

        override suspend fun accountSelection(state: AuthState): VaultSelectionStore {
            syncedCreated += 1
            return VaultSelectionStore(
                registry =
                    object : VaultRegistry {
                        override suspend fun vaults(): List<VaultSummary> {
                            registryRechecks += 1
                            if (registryRechecks == 1) throw TransportException.Offline()
                            return listOf(VaultSummary(id = "v1", name = "Account"))
                        }
                    },
                opener = object : VaultOpening {
                    override suspend fun open(vaultId: String): OpenedVault =
                        OpenedVault(Vault(NoHandle), File(fx.noBackup, vaultId))
                },
                openVaultHost = fx.host,
                snapshot = fx.snapshot,
                telemetry = fx.telemetry,
                mapping = fx.mapping,
                local = fx.local,
                account = VaultAccountSupport(syncablePredicate = { true }),
                parentScope = scope.backgroundScope,
                ioDispatcher = fx.dispatcher,
                syncLog = testLog,
                storageLog = testLog
            )
        }

        override fun signedInLocalSelection(state: AuthState, preferCachedVault: Boolean): VaultSelectionStore {
            signedInLocalCreated += 1
            return localSelection(StubSession(state), preferCachedVault)
        }

        override fun localSelection() = localSelection(null, false)

        private fun localSelection(session: StubSession?, preferCachedVault: Boolean) = VaultSelectionStore(
            registry = EnsuringLocalVaultRegistry(fx.local),
            opener = object : VaultOpening {
                override suspend fun open(vaultId: String): OpenedVault =
                    OpenedVault(Vault(NoHandle), File(fx.noBackup, vaultId))
            },
            openVaultHost = fx.host,
            snapshot = fx.snapshot,
            telemetry = fx.telemetry,
            mapping = fx.mapping,
            local = fx.local,
            preferCachedVault = preferCachedVault,
            account = VaultAccountSupport(
                session = session,
                executor = fx.executor,
                syncablePredicate = { false },
                lookupAccountVault = {
                    fx.snapshot.accountVault(
                        keys,
                        deriveVerifier = { key, id -> "${key.first()}-$id" },
                        verifierMatches = { a, b -> a == b }
                    )
                }
            ),
            parentScope = scope.backgroundScope,
            ioDispatcher = fx.dispatcher,
            syncLog = testLog,
            storageLog = testLog
        )
    }

    private val Fixtures.dispatcher
        get() = mainDispatcherRule.dispatcher

    private val testLog = Log.capturing { _, _ -> }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = testLog
    )

    private fun testErrors(): ShellErrors = ShellErrors(ErrorStrings { id, _ -> "res:$id" })

    private suspend fun TestScope.buildFixtures(
        startTelemetry: Boolean = false,
        initialAuth: AuthState? = null
    ): Fixtures {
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
        val mapping = testMapping()
        val executor = CoreExecutor(threadName = "test-app-flow")
        val phase: AuthPhase =
            if (initialAuth == null) {
                AuthPhase.Starting
            } else {
                AuthPhase.Ready(makeSignIn(initialAuth, executor, mapping, telemetry))
            }
        return Fixtures(
            noBackup = noBackup,
            prefs = prefs,
            telemetry = telemetry,
            local = LocalVaultStore(prefs, telemetry),
            snapshot = LaunchSnapshot(prefs),
            host = RecordingHost(),
            mapping = mapping,
            executor = executor,
            reachability = MutableStateFlow(Reachable.OFFLINE),
            authPhase = MutableStateFlow(phase),
            unlockFlow = MutableStateFlow(null)
        )
    }

    private fun TestScope.makeSignIn(
        initial: AuthState,
        executor: CoreExecutor,
        mapping: ErrorMapping,
        telemetry: Telemetry
    ) = SignInStore(
        session = StubSession(initial),
        executor = executor,
        mapping = mapping,
        errors = testErrors(),
        initial = initial,
        google = null,
        telemetry = telemetry,
        scope = backgroundScope,
        log = testLog
    )

    private fun TestScope.makeAppFlow(fx: Fixtures, factory: CountingFactory) = AppFlow(
        recoveryPending = { factory.keys.hasPendingRecovery() },
        authPhase = fx.authPhase,
        unlockFlow = fx.unlockFlow,
        prefs = fx.prefs,
        localVaultStore = fx.local,
        telemetry = fx.telemetry,
        openVaultHost = fx.host,
        vaultFactory = factory,
        reachability = fx.reachability,
        parentScope = backgroundScope
    )

    private fun TestScope.makePaidGateAndUnlock(fx: Fixtures): Pair<EncryptionGateCoordinator, UnlockFlow> {
        val childScope = CoroutineScope(SupervisorJob(backgroundScope.coroutineContext[Job]) + fx.dispatcher)
        val gate =
            EncryptionGateCoordinator(
                fetchBilling = { paidUnconfiguredBilling() },
                fetchKeyMaterial = { null },
                secureStore = MemorySecureStore(),
                keyConfirmation = AccountKeyConfirmationStore(fx.prefs),
                executor = fx.executor,
                mapping = fx.mapping,
                scope = childScope,
                ioDispatcher = fx.dispatcher,
                authLog = testLog,
                secureStoreLog = testLog
            )
        val unlock =
            UnlockFlow(
                gate = gate,
                createSetupStore = { error("unused in unit test") },
                createPhraseStore = { error("unused in unit test") },
                createLinkStore = { null },
                flowScope = childScope
            )
        return gate to unlock
    }

    @Test
    fun onboardingActionsPersistFlagsTrackTelemetryAndReturningUserOpensOnSignIn() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures(startTelemetry = true)
            val flow = makeAppFlow(fx, CountingFactory(fx, this))
            flow.start()

            flow.trackOnboardingStarted()
            flow.finishWelcome()
            assertTrue(flow.welcomeSeen.value)

            flow.signInFromWelcome()
            assertTrue(flow.wantsSignIn.value)
            flow.cancelSignIn()
            assertFalse(flow.wantsSignIn.value)

            flow.startLocal()
            assertNotNull(flow.localVaultId.value)
            flow.ensureLocalVaults()
            assertNotNull(flow.localVaults.value)

            flow.startSync()
            assertTrue(flow.wantsSignIn.value)
            advanceUntilIdle()

            val events = fx.telemetry.pending()
            assertTrue(events.any { it.name == TelemetryEventName.ONBOARDING_STARTED && it.action == "wizard" })
            assertEquals(
                listOf("returning", "new", "returning"),
                events.filter { it.name == TelemetryEventName.ONBOARDING_COMPLETED }.map { it.action }
            )

            // Returning user with no local vault opens on sign-in without silently creating a local vault.
            fx.local.forget()
            flow.cancelSignIn()
            fx.prefs.set(DevicePrefs.Keys.accountEverSignedIn, true)
            fx.authPhase.value = AuthPhase.Ready(makeSignIn(AuthState.SignedOut, fx.executor, fx.mapping, fx.telemetry))
            advanceUntilIdle()

            assertTrue(flow.wantsSignIn.value)
            assertNull(fx.local.id)
        }

    @Test
    fun switchesBetweenSignedInLocalOnlyAndSyncedAccountAndRechecksOnReachability() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures(initialAuth = AuthState.Registered)
            val factory = CountingFactory(fx, this)
            val flow = makeAppFlow(fx, factory)
            flow.start()
            advanceUntilIdle()

            val (gate, unlock) = makePaidGateAndUnlock(fx)
            gate.dismissSetupForSession()
            fx.unlockFlow.value = unlock
            unlock.start()
            advanceUntilIdle()

            assertEquals(1, factory.signedInLocalCreated)
            assertEquals(0, factory.syncedCreated)
            assertFalse(requireNotNull(flow.accountVaults.value).syncable("any"))

            // Completing setup flips allowsSync to true -> swaps to synced account vault store.
            fx.snapshot.vaultOpened("v1")
            gate.markSetupCompleted()
            advanceUntilIdle()

            assertEquals(1, factory.syncedCreated)
            val syncedStore = requireNotNull(flow.accountVaults.value)
            assertTrue(syncedStore.syncable("v1"))

            // Offline load shows registryNotice; reachability returning online triggers recheck.
            syncedStore.load()
            advanceUntilIdle()
            assertNotNull(syncedStore.registryNotice.value)
            fx.reachability.value = Reachable.WIFI
            advanceUntilIdle()
            assertNull(syncedStore.registryNotice.value)
            assertEquals(2, factory.registryRechecks)
        }

    @Test
    fun confirmedVaultSurvivesKeyCheckTimeoutAfterSuccessfulBilling() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures(initialAuth = AuthState.Registered)
        val key = ByteArray(32) { 7 }
        val crypto = FakeRecoveryCrypto()
        val billing = paidUnconfiguredBilling().copy(encryptionKeyState = EncryptionKeyState.CONFIGURED)
        val confirmed = AccountKeyConfirmationStore(fx.prefs, crypto)
        confirmed.markConfirmed(crypto.verifier(key), billing.email)
        fx.snapshot.vaultOpened(VaultSummary("known", "Work"), verifier = "7-known")
        val factory = CountingFactory(fx, this)
        factory.keys.set(SecureStoreKey.MASTER_KEY, key)
        val flow = makeAppFlow(fx, factory)
        flow.start()
        val childScope = CoroutineScope(SupervisorJob(backgroundScope.coroutineContext[Job]) + fx.dispatcher)
        val gate = EncryptionGateCoordinator(
            fetchBilling = { billing },
            fetchKeyMaterial = {
                if (fx.reachability.value == Reachable.OFFLINE) {
                    throw ApiException.Transport(TransportException.Offline())
                }
                KeyMaterial("salt", crypto.verifier(key), EncryptionKeyState.CONFIGURED)
            },
            secureStore = factory.keys,
            keyConfirmation = confirmed,
            executor = fx.executor,
            mapping = fx.mapping,
            crypto = crypto,
            scope = childScope,
            ioDispatcher = fx.dispatcher,
            authLog = testLog
        )
        gate.checkInitial()
        val unlock = UnlockFlow(gate, { error("no setup") }, { error("no unlock") }, { null }, childScope)
        fx.unlockFlow.value = unlock
        unlock.start()
        advanceUntilIdle()
        val picker = requireNotNull(flow.accountVaults.value)
        picker.load()
        assertEquals("known", (picker.phase.value as VaultSelectionPhase.Opened).vault.id)
        assertEquals("known", fx.snapshot.lastVault)
        assertFalse(picker.syncable("known"))
        assertEquals(0, factory.syncedCreated)
        assertTrue(AccountKeyConfirmationStore(fx.prefs, crypto).requiresLiveCheck)
        fx.reachability.value = Reachable.WIFI
        flow.accountVaults.first { it?.syncable("known") == true }
        assertTrue(gate.allowsSync)
        assertEquals(1, factory.syncedCreated)
        assertFalse(confirmed.requiresLiveCheck)
        fx.reachability.value = Reachable.OFFLINE
        advanceUntilIdle()
        gate.applyBilling(billing.copy(email = "other@example.com"))
        advanceUntilIdle()
        val other = requireNotNull(flow.accountVaults.value)
        other.load()
        assertFalse(fx.snapshot.lastVault == "known")
        assertFalse(other.syncable("known"))
    }

    @Test
    fun pendingRecoveryBlocksEvenAConfirmedOfflineVaultOnRestart() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures(initialAuth = AuthState.Registered)
        val factory = CountingFactory(fx, this)
        val crypto = FakeRecoveryCrypto()
        val key = ByteArray(32) { 7 }
        val confirmation = AccountKeyConfirmationStore(fx.prefs, crypto)
        confirmation.markConfirmed(crypto.verifier(key), "test@example.com")
        factory.keys.set(SecureStoreKey.MASTER_KEY, key)
        factory.keys.set(SecureStoreKey.PENDING_RECOVERY, byteArrayOf(1))
        fx.snapshot.vaultOpened(VaultSummary("known", "Work"), verifier = "7-known")
        val flow = makeAppFlow(fx, factory)
        flow.start()
        val gate = EncryptionGateCoordinator(
            fetchBilling = { throw ApiException.Transport(TransportException.Offline()) },
            fetchKeyMaterial = { error("offline") },
            secureStore = factory.keys,
            keyConfirmation = confirmation,
            executor = fx.executor,
            mapping = fx.mapping,
            crypto = crypto,
            scope = backgroundScope,
            ioDispatcher = fx.dispatcher,
            authLog = testLog
        )
        val childScope = CoroutineScope(SupervisorJob(backgroundScope.coroutineContext[Job]) + fx.dispatcher)
        val unlock = UnlockFlow(gate, { error("no setup") }, { error("no unlock") }, { null }, childScope)
        fx.unlockFlow.value = unlock
        unlock.start()
        gate.checkInitial()
        advanceUntilIdle()
        assertFalse(gate.allowsSync)
        assertNull(flow.accountVaults.value)
        assertEquals("known", fx.snapshot.lastVault)
        assertEquals(0, factory.syncedCreated)
        val expired = makeSignIn(AuthState.SessionExpired, fx.executor, fx.mapping, fx.telemetry)
        fx.authPhase.value = AuthPhase.Ready(expired)
        advanceUntilIdle()
        assertNull(flow.accountVaults.value)
    }

    @Test
    fun verifierOutageHoldsLegacySyncAcrossOfflineRestart() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures(initialAuth = AuthState.Registered)
        val factory = CountingFactory(fx, this)
        val key = ByteArray(32) { 7 }
        val crypto = FakeRecoveryCrypto()
        val billing = paidUnconfiguredBilling().copy(encryptionKeyState = EncryptionKeyState.CONFIGURED)
        AccountKeyConfirmationStore(fx.prefs, crypto).markConfirmed(crypto.verifier(key))
        factory.keys.set(SecureStoreKey.MASTER_KEY, key)
        fx.snapshot.vaultOpened(VaultSummary("known", "Work"), verifier = "7-known")
        val outage = ApiException.Transport(TransportException.Offline())
        val childScope = CoroutineScope(SupervisorJob(backgroundScope.coroutineContext[Job]) + fx.dispatcher)
        fun coordinator(fetch: suspend () -> BillingStatus) = EncryptionGateCoordinator(
            fetchBilling = fetch,
            fetchKeyMaterial = { throw outage },
            secureStore = factory.keys,
            keyConfirmation = AccountKeyConfirmationStore(fx.prefs, crypto),
            executor = fx.executor,
            mapping = fx.mapping,
            crypto = crypto,
            scope = childScope,
            ioDispatcher = fx.dispatcher,
            authLog = testLog
        )
        val flow = makeAppFlow(fx, factory)
        flow.start()
        val gate = coordinator { billing }
        gate.checkInitial()
        val unlock = UnlockFlow(gate, { error("no setup") }, { error("no unlock") }, { null }, childScope)
        fx.unlockFlow.value = unlock
        unlock.start()
        advanceUntilIdle()
        flow.accountVaults.value?.load()
        val restart = coordinator { throw outage }
        restart.checkInitial()
        assertFalse(restart.allowsSync)
        assertNull(flow.accountVaults.value)
        assertEquals("known", fx.snapshot.lastVault)
        assertEquals(0, factory.syncedCreated)
    }

    @Test
    fun revokedPendingRecoveryLeavesTheRetryScreen() = runTest(mainDispatcherRule.dispatcher) {
        assertRevocationEndsSession { it.gate.refreshIfNeeded(force = true) }
    }

    @Test
    fun revokedResetCheckEndsTheSession() = runTest(mainDispatcherRule.dispatcher) {
        assertRevocationEndsSession { requireNotNull(it.resetNotice).checkStatus() }
    }

    private suspend fun TestScope.assertRevocationEndsSession(check: suspend (UnlockFlow) -> Unit) {
        val fx = buildFixtures(initialAuth = AuthState.Registered)
        val session = StubSession(AuthState.Registered).apply {
            resetFailure = AuthException.Api(ApiException.DeviceRevoked("phone"))
        }
        val keys = MemorySecureStore()
        keys.set(SecureStoreKey.PENDING_RECOVERY, byteArrayOf(1))
        val ended = CompletableDeferred<AuthState>()
        val unlock = UnlockFlow.create(
            session = session,
            deviceLink = null,
            secureStore = keys,
            keyConfirmation = AccountKeyConfirmationStore(fx.prefs),
            scanner = FakeQrScanner(),
            executor = CoreExecutor(awaitDispatcher = fx.dispatcher),
            mapping = fx.mapping,
            parentScope = backgroundScope,
            onSessionEnded = { ended.complete(it) },
            ioDispatcher = fx.dispatcher
        )
        try {
            unlock.gate.checkInitial()
            assertFalse(ended.isCompleted)
            check(unlock)
            assertEquals(AuthState.Revoked, ended.await())
            assertFalse(unlock.gate.allowsSync)
        } finally {
            unlock.close()
        }
    }

    @Test
    fun lockedPhoneDiscoversScheduledDeletionAtLaunchAndOnReturn() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures(initialAuth = AuthState.Registered)
        val session = StubSession(AuthState.Registered).apply {
            plan = paidUnconfiguredBilling().copy(encryptionKeyState = EncryptionKeyState.CONFIGURED)
            resetStatus = CloudResetStatus.Scheduled("pending", 4_102_444_800L)
        }
        val unlock = UnlockFlow.create(
            session = session,
            deviceLink = null,
            secureStore = MemorySecureStore(),
            keyConfirmation = AccountKeyConfirmationStore(fx.prefs),
            scanner = FakeQrScanner(),
            executor = CoreExecutor(awaitDispatcher = fx.dispatcher),
            mapping = fx.mapping,
            parentScope = backgroundScope,
            onSessionEnded = { error("unexpected session end") },
            ioDispatcher = fx.dispatcher
        )
        try {
            unlock.start()
            val locked = unlock.phase.first { it is UnlockPhase.Unlock } as UnlockPhase.Unlock
            advanceUntilIdle()
            val notice = requireNotNull(locked.phrase.reset)
            assertTrue(notice.visible)
            assertEquals(CloudResetStore.Step.WAITING, notice.step)
            assertEquals(4_102_444_800L, notice.deadline)
            notice.close()
            session.resetStatus = CloudResetStatus.Deleting
            unlock.onForeground()
            advanceUntilIdle()
            assertTrue(notice.visible)
            assertEquals(CloudResetStore.Step.DELETING, notice.step)
            assertFalse(unlock.gate.allowsSync)

            notice.close()
            session.resetStatus = CloudResetStatus.NeedsVault
            notice.open()
            advanceUntilIdle()
            assertTrue(notice.visible)
            assertEquals(CloudResetStore.Step.OPTIONS, notice.step)
            val unlockedNotice = requireNotNull(unlock.resetNotice)
            unlockedNotice.checkStatus(CloudResetStore.Check.VAULTS)
            advanceUntilIdle()
            assertEquals(CloudResetStore.Step.NEEDS_VAULT, unlockedNotice.step)
        } finally {
            unlock.close()
        }
    }

    @Test
    fun expiryDuringColdStartBillingReturnsToSignInWithoutACachedVault() = runTest(mainDispatcherRule.dispatcher) {
        val fx = buildFixtures(initialAuth = AuthState.Registered)
        val session = StubSession(AuthState.Registered).apply { expireOnBilling = true }
        val unlock = UnlockFlow.create(
            session = session,
            deviceLink = null,
            secureStore = MemorySecureStore(),
            keyConfirmation = AccountKeyConfirmationStore(fx.prefs),
            scanner = FakeQrScanner(),
            executor = fx.executor,
            mapping = fx.mapping,
            parentScope = backgroundScope,
            onSessionEnded = { state ->
                fx.authPhase.value = AuthPhase.Ready(
                    makeSignIn(state, fx.executor, fx.mapping, fx.telemetry)
                )
            },
            ioDispatcher = fx.dispatcher
        )
        unlock.gate.checkInitial()
        val signIn = (fx.authPhase.value as AuthPhase.Ready).signIn
        assertEquals(AuthState.SessionExpired, signIn.rootState.value)
        signIn.email = "user@example.com"
        signIn.execute(SignInAction.SEND_CODE)
        assertTrue(signIn.state.value is AuthState.AwaitingOtp)
        unlock.close()
    }

    @Test
    fun retainsOpenedVaultDuringSessionExpiredAndReconnectCancelAndClearsOnSignOut() =
        runTest(mainDispatcherRule.dispatcher) {
            val fx = buildFixtures(initialAuth = AuthState.Registered)
            val factory = CountingFactory(fx, this)
            val flow = makeAppFlow(fx, factory)
            flow.start()
            advanceUntilIdle()

            val (gate, unlock) = makePaidGateAndUnlock(fx)
            gate.markSetupCompleted()
            fx.unlockFlow.value = unlock
            unlock.start()
            advanceUntilIdle()

            val syncedStore = requireNotNull(flow.accountVaults.value)
            fx.snapshot.vaultOpened("v1")
            fx.reachability.value = Reachable.WIFI
            syncedStore.load()
            syncedStore.registryReachable()
            advanceUntilIdle()

            val opened = syncedStore.phase.value
            assertSame(syncedStore, AppFlow.shownVaults(syncedStore, opened, AuthState.SessionExpired))
            assertNull(AppFlow.shownVaults(syncedStore, VaultSelectionPhase.Offline, AuthState.SessionExpired))
            assertNull(
                AppFlow.shownVaults(
                    syncedStore,
                    VaultSelectionPhase.Unreadable(fx.mapping.unrecognised),
                    AuthState.SessionExpired
                )
            )
            assertNull(AppFlow.shownVaults(syncedStore, opened, AuthState.SignedOut))

            val expiredSignIn = makeSignIn(AuthState.SessionExpired, fx.executor, fx.mapping, fx.telemetry)
            fx.authPhase.value = AuthPhase.Ready(expiredSignIn)
            advanceUntilIdle()
            assertSame(syncedStore, flow.accountVaults.value)

            flow.openReconnect()
            assertTrue(flow.reconnecting.value)
            expiredSignIn.email = "user@example.com"
            expiredSignIn.execute(SignInAction.SEND_CODE)
            assertTrue(expiredSignIn.isReconnecting)
            assertEquals(AuthState.SessionExpired, expiredSignIn.rootState.value)

            flow.dismissReconnect(expiredSignIn)
            advanceUntilIdle()
            expiredSignIn.state.first { it is AuthState.SessionExpired }
            assertFalse(flow.reconnecting.value)
            assertEquals(AuthState.SessionExpired, expiredSignIn.state.value)
            assertSame(syncedStore, flow.accountVaults.value)

            val beforeCloses = fx.host.closeCount
            fx.authPhase.value = AuthPhase.Ready(makeSignIn(AuthState.SignedOut, fx.executor, fx.mapping, fx.telemetry))
            advanceUntilIdle()
            assertNull(flow.accountVaults.value)
            assertTrue(fx.host.closeCount > beforeCloses)
        }

    private companion object {
        fun freeBilling(): BillingStatus = BillingStatus(
            "free@example.com",
            "free",
            "active",
            null,
            0L,
            0L,
            0L,
            0L,
            0L,
            null,
            null,
            null,
            null,
            null,
            null,
            EncryptionKeyState.UNCONFIGURED
        )

        fun paidUnconfiguredBilling(): BillingStatus = BillingStatus(
            "a@b.com",
            "plus",
            "active",
            "monthly",
            1000L,
            0L,
            100L,
            1L,
            30L,
            null,
            null,
            null,
            null,
            null,
            null,
            EncryptionKeyState.UNCONFIGURED
        )
    }
}
