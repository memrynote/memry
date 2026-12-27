package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.VectorFiles
import com.memrynote.app.testing.assertEveryCase
import com.memrynote.core.RecoveryException
import com.memrynote.core.accountKeyVerifier
import com.memrynote.core.accountKeyVerifierMatches
import com.memrynote.core.deriveMasterKey
import com.memrynote.core.deriveVaultKey
import com.memrynote.core.localDeviceIdHex
import com.memrynote.core.localVaultKeyVerifier
import com.memrynote.core.validateRecoveryPhrase
import kotlin.io.encoding.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

// A failure here is a protocol question first; the committed vector is the last suspect.
@RunWith(AndroidJUnit4::class)
class Bip39UnlockConformanceTest {
    private val file: Bip39UnlockVectors by lazy { VectorFiles.load("bip39-unlock") }

    @Test
    fun phrases() {
        assertEveryCase(file.bip39, { it.name }) { testCase ->
            val canonical = testCase.canonicalised
            if (canonical != null) {
                assertEquals(canonical, validateRecoveryPhrase(testCase.mnemonic))
                assertEquals(canonical, validateRecoveryPhrase(canonical))
                return@assertEveryCase
            }

            when {
                testCase.expectedValid == true && testCase.wordCount == TWELVE_WORDS -> {
                    val validateError = assertThrowsRecovery<RecoveryException.WrongWordCount> {
                        validateRecoveryPhrase(testCase.mnemonic)
                    }
                    assertEquals(TWELVE_WORDS.toULong(), validateError.actual)
                    val deriveError = assertThrowsRecovery<RecoveryException.WrongWordCount> {
                        deriveMasterKey(testCase.mnemonic, UNUSED_SALT)
                    }
                    assertEquals(TWELVE_WORDS.toULong(), deriveError.actual)
                }

                testCase.expectedValid == true -> {
                    assertEquals(testCase.mnemonic, validateRecoveryPhrase(testCase.mnemonic))
                }

                testCase.expectedValid == false -> {
                    assertThrowsRecovery<RecoveryException.BadChecksum> {
                        validateRecoveryPhrase(testCase.mnemonic)
                    }
                    assertThrowsRecovery<RecoveryException.BadChecksum> {
                        deriveMasterKey(testCase.mnemonic, UNUSED_SALT)
                    }
                }

                else -> {
                    fail("case has neither canonicalised nor expectedValid: ${testCase.name}")
                }
            }
        }
    }

    @Test
    fun verifiers() {
        assertEveryCase(file.verifiers, { it.name }) { testCase ->
            val mnemonic = testCase.mnemonic
            val saltHex = testCase.kdfSaltHex
            if (mnemonic != null && saltHex != null) {
                checkChain(testCase, mnemonic, saltHex)
                return@assertEveryCase
            }
            val masterKeyHex = testCase.masterKeyHex
            if (masterKeyHex != null) {
                checkAccountVerifier(testCase, masterKeyHex)
                return@assertEveryCase
            }
            val vaultKeyHex = testCase.vaultKeyHex
            val vaultId = testCase.vaultId
            if (vaultKeyHex != null && vaultId != null) {
                assertEquals(
                    testCase.expectedB64,
                    localVaultKeyVerifier(vaultKeyHex.hexToByteArray(), vaultId)
                )
                return@assertEveryCase
            }
            val publicKeyHex = testCase.ed25519PublicKeyHex
            if (publicKeyHex != null) {
                assertEquals(
                    testCase.expectedDeviceIdHex,
                    localDeviceIdHex(publicKeyHex.hexToByteArray())
                )
                return@assertEveryCase
            }
            fail("unrecognised verifier case shape: ${testCase.name}")
        }
    }

    @Test
    fun caseCount() {
        assertEquals(file.meta.caseCount, file.bip39.size + file.verifiers.size)
    }

    private fun checkChain(testCase: Bip39UnlockVectors.VerifierCase, mnemonic: String, saltHex: String) {
        val masterKey = deriveMasterKey(mnemonic, saltHex.hexToByteArray())
        testCase.expectedMasterKeyHex?.let { expected ->
            assertEquals(expected, masterKey.toHexString())
        }
        testCase.expectedVaultKeyHex?.let { expected ->
            assertEquals(expected, deriveVaultKey(masterKey).toHexString())
        }

        val verifier = accountKeyVerifier(masterKey)
        assertEquals(testCase.expectedAccountKeyVerifierB64, verifier)

        testCase.serverVerifierB64?.let { server ->
            assertEquals(
                testCase.expectedMatch,
                accountKeyVerifierMatches(verifier, server)
            )
        }
    }

    private fun checkAccountVerifier(testCase: Bip39UnlockVectors.VerifierCase, masterKeyHex: String) {
        val verifier = accountKeyVerifier(masterKeyHex.hexToByteArray())
        assertEquals(testCase.expectedB64, verifier)

        val unpadded = verifier.trimEnd('=')
        assertNotEquals(verifier, unpadded)
        assertFalse(accountKeyVerifierMatches(verifier, unpadded))

        val padCount = (BASE64_QUANTUM - unpadded.length % BASE64_QUANTUM) % BASE64_QUANTUM
        val repadded = unpadded + "=".repeat(padCount)
        assertArrayEquals(
            "the two spellings decode to the same bytes",
            Base64.Default.decode(verifier),
            Base64.Default.decode(repadded)
        )
    }

    private inline fun <reified T : RecoveryException> assertThrowsRecovery(block: () -> Unit): T {
        try {
            block()
        } catch (error: RecoveryException) {
            if (error is T) {
                return error
            }
            fail("expected ${T::class.simpleName}, got ${error::class.simpleName}")
        }
        fail("expected ${T::class.simpleName}, but no exception was thrown")
        throw AssertionError("unreachable")
    }

    companion object {
        private const val TWELVE_WORDS = 12
        private const val SALT_BYTES = 16
        private const val BASE64_QUANTUM = 4
        private val UNUSED_SALT = ByteArray(SALT_BYTES)
    }
}
