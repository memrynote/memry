package com.memrynote.app.features.vaults

import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.seams.StoragePaths
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.DeviceApprover
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.StorageException
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.TransportException
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LocalVaultAttachTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class FakeSession(var registerError: Throwable? = null) : AuthSessionInterface {
        val registered = mutableListOf<Pair<String, String>>()

        override fun state(): AuthState = AuthState.Registered

        override fun restore(): AuthState = AuthState.Registered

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

        override suspend fun mobileVaults(history: String?): Nothing = error("unexpected mobileVaults")

        override suspend fun cloudResetStatus(): Nothing = error("unexpected cloudResetStatus")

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

        override suspend fun vaults(): List<VaultSummary> = emptyList()

        override suspend fun billingPortalUrl(): String = error("unused")

        override suspend fun checkoutToken(): CheckoutToken = error("unused")

        override suspend fun refreshBilling(): BillingStatus = error("unused")

        override suspend fun registerMobileVault(vaultId: String, name: String, history: String?): String {
            registerError?.let { throw it }
            registered.add(vaultId to name)
            return "$history:$vaultId"
        }

        override suspend fun submitAppStoreTransaction(signedTransactionInfo: String): BillingStatus = error("unused")

        override suspend fun sendFeedback(payloadJson: ByteArray) = Unit

        override fun deviceApprover(): DeviceApprover = error("unused")

        override suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery = TelemetryDelivery.ACCEPTED
    }

    private data class Fixtures(
        val store: LocalVaultStore,
        val snapshot: LaunchSnapshot,
        val session: FakeSession,
        val executor: CoreExecutor
    )

    private val testLog = Log.capturing { _, _ -> }

    private fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = testLog
    )

    private suspend fun TestScope.buildFixtures(name: String): Fixtures {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder(name)), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry = Telemetry(store = MemoryQueue(), scope = backgroundScope, dispatcher = dispatcher)
        return Fixtures(
            store = LocalVaultStore(prefs = prefs, telemetry = telemetry),
            snapshot = LaunchSnapshot(prefs),
            session = FakeSession(),
            executor = CoreExecutor(threadName = "test-$name")
        )
    }

    private fun Fixtures.makeAttach(isEmpty: suspend (String) -> Boolean) = LocalVaultAttach(
        session = session,
        executor = executor,
        store = store,
        snapshot = snapshot,
        mapping = testMapping(),
        deriveVerifier = { "v-$it" },
        isEmpty = isEmpty,
        log = testLog
    )

    @Test
    fun handlesNoneDroppedAndEmptyCheckFailureWithoutLosingLocalVault() = runTest {
        val fx = buildFixtures("empty-drop")
        val accountVault = VaultSummary(id = "acct-1", name = "Account")

        // None when no local vault exists.
        assertEquals(LocalVaultAttachOutcome.None, fx.makeAttach { true }.run(emptyList()))

        // Dropped when local vault is empty and account already has another vault.
        fx.store.create()
        assertEquals(LocalVaultAttachOutcome.Dropped, fx.makeAttach { true }.run(listOf(accountVault)))
        assertNull(fx.store.id)
        assertTrue(fx.session.registered.isEmpty())

        // Failed when isEmpty check throws; local vault is NOT forgotten.
        val failEmptyId = fx.store.create()
        val failAttach = fx.makeAttach { throw StorageException.Failed("disk error") }
        assertTrue(failAttach.run(listOf(accountVault)) is LocalVaultAttachOutcome.Failed)
        assertEquals(failEmptyId, fx.store.id)
        assertFalse(fx.store.isAttached)
    }

    @Test
    fun handlesVaultLimitNeedsPlanTransportFailureAndAttachment() = runTest {
        val fx = buildFixtures("limit-attach")
        val accountVault = VaultSummary(id = "acct-1", name = "Account")
        val attachPopulated = fx.makeAttach { false }

        // NeedsPlan (vault limit) marks refusedByLimit and keeps vault local.
        fx.store.create()
        fx.session.registerError =
            AuthException.Api(ApiException.PaymentRequired(code = "SYNC_VAULT_LIMIT_EXCEEDED", detail = "limit"))
        assertEquals(LocalVaultAttachOutcome.NeedsPlan, attachPopulated.run(listOf(accountVault)))
        assertTrue(fx.store.isRefusedByLimit)
        assertFalse(fx.store.isAttached)

        // NeedsPlan (no plan, different payment code) does not set refusedByLimit.
        fx.store.forget()
        fx.store.create()
        fx.session.registerError = ApiException.PaymentRequired(code = "PLAN_REQUIRED", detail = "no plan")
        assertEquals(LocalVaultAttachOutcome.NeedsPlan, attachPopulated.run(emptyList()))
        assertFalse(fx.store.isRefusedByLimit)

        // Failed on transport error keeps vault local.
        fx.session.registerError = TransportException.Offline()
        assertTrue(attachPopulated.run(emptyList()) is LocalVaultAttachOutcome.Failed)
        assertFalse(fx.store.isAttached)

        // Attached succeeds, records verifier on snapshot, clears refusedByLimit.
        fx.store.markRefusedByLimit()
        val localId = requireNotNull(fx.store.id)
        fx.snapshot.vaultOpened(localId)
        fx.session.registerError = null
        assertEquals(LocalVaultAttachOutcome.Attached, attachPopulated.run(listOf(accountVault)))
        assertTrue(fx.store.isAttached)
        assertFalse(fx.store.isRefusedByLimit)
        assertEquals(listOf(localId to LocalVaultStore.PHONE_DEFAULT_NAME), fx.session.registered)

        // Already attached returns None.
        assertEquals(LocalVaultAttachOutcome.None, attachPopulated.run(listOf(accountVault)))
    }

    @Test
    fun localOnlyStartupCannotReopenThePreviousAccountsAttachedVault() = runTest {
        val fx = buildFixtures("switch")
        val previous = fx.store.create()
        fx.snapshot.vaultOpened(previous)
        fx.store.membership = "account-a"
        assertEquals(LocalVaultAttachOutcome.Attached, fx.makeAttach { false }.run(emptyList()))

        assertNull(fx.store.idFlow.value)
        val signedOut = LocalVaultRegistry(fx.store).vaults()
        val registry = EnsuringLocalVaultRegistry(fx.store)
        val opened = requireNotNull(VaultAutoOpen.pick(registry.vaults(), fx.snapshot.lastVault, fx.store))
        assertFalse(opened.id == previous)
        assertTrue(signedOut.isEmpty())
        assertTrue(fx.store.isUnattached(opened.id))
        assertEquals(listOf(opened), registry.vaults())
        assertEquals("account-a:$previous", fx.store.membership)
    }

    @Test
    fun attachingRegistryCreatesVaultForEmptyAccountAndAppendsLocalOnlyWhenEligible() = runTest {
        val fx = buildFixtures("attaching-registry")
        fx.store.membership = "before"
        val inner =
            object : VaultRegistry {
                var rows: List<VaultSummary> = emptyList()

                override suspend fun vaults(): List<VaultSummary> = rows
            }
        val registry = AttachingVaultRegistry(inner = inner, attach = fx.makeAttach { false })

        // Empty account creates local vault, registers it, and returns it in the list.
        val firstRows = registry.vaults()
        assertEquals(1, firstRows.size)
        val createdId = requireNotNull(fx.store.id)
        assertEquals(createdId, firstRows.single().id)
        assertEquals("before:$createdId", fx.store.membership)
        assertTrue(fx.store.isAttached)

        // Stale attached vault missing from server list on a subsequent read is NOT appended.
        inner.rows = listOf(VaultSummary(id = "other-acct", name = "Other"))
        val secondRows = registry.vaults()
        assertEquals(listOf("other-acct"), secondRows.map { it.id })

        // Unattached local vault IS appended beside account vaults when payment is required.
        fx.store.forget()
        val unattachedId = fx.store.create()
        fx.session.registerError =
            ApiException.PaymentRequired(code = "SYNC_VAULT_LIMIT_EXCEEDED", detail = "limit")
        val thirdRows = registry.vaults()
        assertEquals(listOf("other-acct", unattachedId), thirdRows.map { it.id })
        assertEquals(
            LocalVaultStore.PHONE_DEFAULT_NAME,
            registry.named(VaultSummary(id = unattachedId, name = null)).name
        )
    }
}
