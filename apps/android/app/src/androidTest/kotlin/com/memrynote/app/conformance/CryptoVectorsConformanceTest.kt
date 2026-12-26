package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.VectorFiles
import com.memrynote.app.testing.assertEveryCase
import com.memrynote.core.accountKeyVerifier
import com.memrynote.core.deriveVaultKey
import com.memrynote.core.localDeviceIdHex
import kotlin.io.encoding.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

// A failure here is a protocol question first; the committed vector is the last suspect.
@RunWith(AndroidJUnit4::class)
class CryptoVectorsConformanceTest {
    private val file: CryptoVectors by lazy { VectorFiles.load("crypto-vectors") }

    @Test
    fun kdfRows() {
        assertEveryCase(file.reachableKdfRows, { it.contextName }) { row ->
            val masterKey = row.masterKeyHex.hexToByteArray()
            when (row.contextName) {
                "memry-vault-key-v1" -> {
                    assertEquals(VAULT_KEY_SUBKEY_ID, row.subkeyId)
                    assertEquals(row.derivedHex, deriveVaultKey(masterKey).toHexString())
                }

                "memry-key-verifier-v1" -> {
                    assertEquals(KEY_VERIFIER_SUBKEY_ID, row.subkeyId)
                    assertEquals(
                        Base64.Default.encode(row.derivedHex.hexToByteArray()),
                        accountKeyVerifier(masterKey)
                    )
                }

                else -> fail("unreachable KDF context reached the suite: ${row.contextName}")
            }
        }
    }

    @Test
    fun reachableRowsArePresent() {
        assertEquals(CryptoVectors.REACHABLE_CONTEXTS.size, file.reachableKdfRows.size)
    }

    @Test
    fun deviceId() {
        val vector = file.ed25519
        val derived = localDeviceIdHex(vector.publicKeyHex.hexToByteArray())
        assertEquals(vector.deviceIdHex, derived)
        assertEquals(DEVICE_ID_LENGTH, derived.length)
        assertEquals(derived.lowercase(), derived)
    }

    @Test
    fun vaultUnlockFlow() {
        val flow = file.vaultUnlockFlow
        val masterKey = flow.masterKeyHex.hexToByteArray()
        assertEquals(flow.keyVerifierBase64, accountKeyVerifier(masterKey))
        assertEquals(flow.vaultKeyHex, deriveVaultKey(masterKey).toHexString())
    }

    companion object {
        private const val VAULT_KEY_SUBKEY_ID = 1
        private const val KEY_VERIFIER_SUBKEY_ID = 4
        private const val DEVICE_ID_LENGTH = 32
    }
}
