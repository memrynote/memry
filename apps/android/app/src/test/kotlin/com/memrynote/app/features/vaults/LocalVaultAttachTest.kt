package com.memrynote.app.features.vaults

import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.seams.StoragePaths
import com.memrynote.core.ApiException
import com.memrynote.core.StorageException
import com.memrynote.core.SyncException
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

    private class Registration(var registerError: Throwable? = null) {
        val registered = mutableListOf<Pair<String, String>>()

        fun register(vaultId: String, name: String) {
            registerError?.let { throw it }
            registered.add(vaultId to name)
        }
    }

    private data class Fixtures(val store: LocalVaultStore, val snapshot: LaunchSnapshot, val session: Registration)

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
            session = Registration()
        )
    }

    private fun Fixtures.makeAttach(isEmpty: suspend (String) -> Boolean) = LocalVaultAttach(
        register = session::register,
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
            SyncException.Api(ApiException.PaymentRequired(code = "SYNC_VAULT_LIMIT_EXCEEDED", detail = "limit"))
        assertEquals(LocalVaultAttachOutcome.NeedsPlan, attachPopulated.run(listOf(accountVault)))
        assertTrue(fx.store.isRefusedByLimit)
        assertFalse(fx.store.isAttached)

        fx.store.setKeptLocal(true)
        fx.session.registerError = null
        assertEquals(LocalVaultAttachOutcome.None, fx.makeAttach { true }.run(listOf(accountVault)))
        assertTrue(fx.session.registered.isEmpty())
        assertTrue(fx.store.isKeptLocal)

        fx.store.setKeptLocal(false)
        fx.session.registerError = TransportException.Offline()
        assertTrue(attachPopulated.run(listOf(accountVault)) is LocalVaultAttachOutcome.Failed)
        assertFalse(fx.store.isRefusedByLimit)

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
    fun attachingRegistryCreatesVaultForEmptyAccountAndAppendsLocalOnlyWhenEligible() = runTest {
        val fx = buildFixtures("attaching-registry")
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
