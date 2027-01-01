package com.memrynote.app.features.vaults

import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.AccountDevice
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.DeviceApprover
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.SecureStoreException
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreVaultRegistryTest {
    private class StubSession(private val rows: List<VaultSummary>) : AuthSessionInterface {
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

        override suspend fun vaults(): List<VaultSummary> = rows

        override suspend fun billingPortalUrl(): String = error("unused")

        override suspend fun checkoutToken(): CheckoutToken = error("unused")

        override suspend fun refreshBilling(): BillingStatus = error("unused")

        override suspend fun registerMobileVault(vaultId: String, name: String, history: String?) = history

        override suspend fun submitAppStoreTransaction(signedTransactionInfo: String): BillingStatus = error("unused")

        override suspend fun sendFeedback(payloadJson: ByteArray) = Unit

        override fun deviceApprover(): DeviceApprover = error("unused")

        override suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery = TelemetryDelivery.ACCEPTED
    }

    @Test
    fun decryptsOnlyNamelessSealedRowsAndZeroesMasterKey() = runTest {
        val executor = CoreExecutor(threadName = "test-core-registry")
        val rows =
            listOf(
                VaultSummary(id = "plain", name = "Plain", encryptedName = "enc1", nameNonce = "n1"),
                VaultSummary(id = "sealed", name = null, encryptedName = "enc2", nameNonce = "n2"),
                VaultSummary(id = "unsealed", name = null, encryptedName = null, nameNonce = null)
            )
        val masterKey = byteArrayOf(7, 8, 9, 10)
        val decryptedIds = mutableListOf<String>()

        val registry =
            CoreVaultRegistry(
                session = StubSession(rows),
                executor = executor,
                readMasterKey = { masterKey },
                decryptName = { _, vaultId, sealed, nonce ->
                    decryptedIds.add("$vaultId:$sealed:$nonce")
                    "Decrypted $vaultId"
                }
            )

        val result = registry.vaults()
        assertEquals(listOf("sealed:enc2:n2"), decryptedIds)
        assertEquals("Plain", result[0].name)
        assertEquals("Decrypted sealed", result[1].name)
        assertNull(result[2].name)
        assertTrue(masterKey.all { it == 0.toByte() })

        // named() decrypts a cached row without hitting session.vaults().
        val namedKey = byteArrayOf(1, 2, 3)
        val offlineRegistry =
            CoreVaultRegistry(
                session = StubSession(emptyList()),
                executor = executor,
                readMasterKey = { namedKey },
                decryptName = { _, id, _, _ -> "Offline $id" }
            )
        val opened = offlineRegistry.named(
            VaultSummary(id = "cached", name = null, encryptedName = "e", nameNonce = "n")
        )
        assertEquals("Offline cached", opened.name)
        assertTrue(namedKey.all { it == 0.toByte() })
    }

    @Test
    fun throwingMasterKeyReadFallsBackToPlaceholdersWithoutFailing() = runTest {
        val executor = CoreExecutor(threadName = "test-core-registry-throw")
        val rows = listOf(VaultSummary(id = "sealed", name = null, encryptedName = "enc", nameNonce = "nonce"))
        val registry =
            CoreVaultRegistry(
                session = StubSession(rows),
                executor = executor,
                readMasterKey = { throw SecureStoreException.Locked() },
                decryptName = { _, _, _, _ -> error("must not decrypt without key") }
            )

        val result = registry.vaults()
        assertEquals(1, result.size)
        assertNull(result.single().name)
        assertEquals(VaultLabel.Unnamed, VaultLabel.of(result.single()))
    }
}
