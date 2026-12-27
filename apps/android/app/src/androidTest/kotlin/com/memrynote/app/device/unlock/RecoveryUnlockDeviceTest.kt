package com.memrynote.app.device.unlock

import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.conformance.Bip39UnlockVectors
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.AccountKeyMaterial
import com.memrynote.app.features.unlock.CoreRecoveryCrypto
import com.memrynote.app.features.unlock.KeyConfirmationStorage
import com.memrynote.app.features.unlock.RecoveryPhraseStore
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.testing.ScratchDir
import com.memrynote.app.testing.VectorFiles
import com.memrynote.core.SecureStoreKey
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RecoveryUnlockDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    private class MemoryConfirmationStorage : KeyConfirmationStorage {
        override var isConfirmed: Boolean = false
        override var confirmedVerifier: String? = null
        override var confirmedAccountEmail: String? = null
    }

    @Test
    fun realCoreAndKeystoreStoreMasterKeyOnlyOnMatchingPhraseFromConformanceVector() = runBlocking {
        val vectors: Bip39UnlockVectors = VectorFiles.load("bip39-unlock")
        val chainCase =
            vectors.verifiers.first {
                it.mnemonic != null && it.kdfSaltHex != null && it.expectedAccountKeyVerifierB64 != null
            }
        val validPhrase = requireNotNull(chainCase.mnemonic)
        val salt = requireNotNull(chainCase.kdfSaltHex).hexToByteArray()
        val expectedMasterKey = requireNotNull(chainCase.expectedMasterKeyHex).hexToByteArray()
        val serverVerifier = requireNotNull(chainCase.expectedAccountKeyVerifierB64)

        // Use the vector's explicit wrongPhrase case (valid 24-word BIP39, wrong account)
        // so validate() succeeds and Argon2id + verifier check rejects it as VerifierMismatch.
        val otherPhrase =
            requireNotNull(vectors.verifiers.first { it.expectedMatch == false }.mnemonic)

        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val alias = "test.recovery-unlock.${UUID.randomUUID()}"
        val box = KeystoreSecretBox(alias)
        val files = AtomicSecretFiles(scratch.root)
        val userUnlocked: () -> Boolean = {
            context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: false
        }
        val secureStore = KeystoreSecureStore(CoreEventEmitter {}, box, files, userUnlocked)
        val confirmation = AccountKeyConfirmationStore(MemoryConfirmationStorage(), CoreRecoveryCrypto)
        val store =
            RecoveryPhraseStore(
                executor = CoreExecutor(threadName = "device-test-recovery"),
                source = { AccountKeyMaterial(kdfSalt = salt, keyVerifier = serverVerifier) },
                secureStore = secureStore,
                keyConfirmation = confirmation,
                mapping = ErrorMapping(AndroidErrorStrings(context), ThisDevice(context)),
                scope = this,
                accountEmail = { "vector@example.com" },
                crypto = CoreRecoveryCrypto
            )

        try {
            // 1. Different valid phrase -> verifier mismatch writes nothing to KeystoreSecureStore.
            store.phrase = otherPhrase
            store.unlock()
            assertEquals(ErrorCode("recovery.verifierMismatch"), store.error.value?.code)
            assertNull(secureStore.get(SecureStoreKey.MASTER_KEY))
            assertFalse(store.isUnlocked.value)
            assertFalse(confirmation.isConfirmed)

            // 2. Exact vector phrase -> derives and stores the exact 32-byte master key and confirms it.
            store.phrase = validPhrase
            store.unlock()
            assertNull(store.error.value)
            assertTrue(store.isUnlocked.value)
            assertEquals("", store.phrase)
            val stored = secureStore.get(SecureStoreKey.MASTER_KEY)
            assertNotNull(stored)
            assertEquals(32, stored!!.size)
            assertArrayEquals(expectedMasterKey, stored)
            assertTrue(confirmation.isConfirmed(stored, "vector@example.com"))
        } finally {
            box.destroy()
        }
    }
}
