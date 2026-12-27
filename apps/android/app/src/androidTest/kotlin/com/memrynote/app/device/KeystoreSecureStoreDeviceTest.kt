package com.memrynote.app.device

import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import java.security.KeyStore
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KeystoreSecureStoreDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    @Test
    fun realKeystoreRoundTripsEncryptsOnDiskClearsAndDetectsDeletedAlias() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val alias = "test.secure-store.${UUID.randomUUID()}"
        val box = KeystoreSecretBox(alias)
        val files = AtomicSecretFiles(scratch.root)
        val userUnlocked: () -> Boolean = {
            context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: false
        }
        val store = KeystoreSecureStore(CoreEventEmitter { }, box, files, userUnlocked)

        try {
            val payloads =
                mapOf(
                    SecureStoreKey.MASTER_KEY to "memry-master-key-plaintext-32byt".toByteArray(),
                    SecureStoreKey.DEVICE_SIGNING_KEY to ByteArray(64) { (it * 5 + 9).toByte() },
                    SecureStoreKey.ACCESS_TOKEN to "access-token-device-test-value".toByteArray(),
                    SecureStoreKey.REFRESH_TOKEN to "refresh-token-device-test-value".toByteArray(),
                    SecureStoreKey.SETUP_TOKEN to "setup-token-device-test-value".toByteArray()
                )

            // 1. All five keys round-trip and file bytes never contain plaintext.
            for ((key, value) in payloads) {
                store.set(key, value)
                assertArrayEquals(value, store.get(key))

                val diskBytes = files.fileFor(KeystoreSecureStore.accountFor(key)).readBytes()
                assertTrue(diskBytes.size >= KeystoreSecretBox.MIN_SEALED_BYTES)
                assertTrue(diskBytes[0] == KeystoreSecretBox.FORMAT_VERSION)
                assertFalse("ciphertext must not contain plaintext", containsSubarray(diskBytes, value))
            }

            // 2. clear() removes all five files and removes the Keystore alias.
            store.clear()
            for (key in KeystoreSecureStore.ALL_ENTRIES) {
                assertNull(store.get(key))
                assertFalse(files.fileFor(KeystoreSecureStore.accountFor(key)).exists())
            }
            assertFalse(androidKeyStoreContains(alias))

            // 3. Re-writing creates a fresh key; deleting the alias directly makes get() throw Failed (not null).
            val freshSecret = ByteArray(32) { (it + 7).toByte() }
            store.set(SecureStoreKey.MASTER_KEY, freshSecret)
            assertTrue(androidKeyStoreContains(alias))
            assertArrayEquals(freshSecret, store.get(SecureStoreKey.MASTER_KEY))

            box.destroy()
            assertFalse(androidKeyStoreContains(alias))

            try {
                store.get(SecureStoreKey.MASTER_KEY)
                fail("expected Failed when alias is deleted while file exists")
            } catch (_: SecureStoreException.Failed) {
                // expected
            }
        } finally {
            box.destroy()
        }
    }

    private fun androidKeyStoreContains(alias: String): Boolean {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return ks.containsAlias(alias)
    }

    private fun containsSubarray(haystack: ByteArray, needle: ByteArray): Boolean = needle.isNotEmpty() &&
        needle.size <= haystack.size &&
        (0..(haystack.size - needle.size)).any { start ->
            needle.indices.all { i -> haystack[start + i] == needle[i] }
        }
}
