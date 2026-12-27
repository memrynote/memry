package com.memrynote.app.seams

import android.security.KeyStoreException
import com.memrynote.app.app.SecureStoreAvailability
import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.ThisDevice
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import java.io.IOException
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class KeystoreSecureStoreTest {
    private class MemoryWrappingKeyStore : WrappingKeyStore {
        var key: SecretKey? = null
        var destroyCount = 0

        override fun get(): SecretKey? = key

        override fun getOrCreate(): SecretKey {
            key?.let { return it }
            val generated =
                KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            key = generated
            return generated
        }

        override fun delete() {
            destroyCount += 1
            key = null
        }
    }

    private class MemorySecretFiles : SecretFiles {
        val entries = LinkedHashMap<String, ByteArray>()
        var failDeleteAccount: String? = null
        var deleteException: Throwable = IOException("disk error")

        override fun read(account: String): ByteArray? = entries[account]?.copyOf()

        override fun write(account: String, bytes: ByteArray) {
            entries[account] = bytes.copyOf()
        }

        override fun delete(account: String) {
            if (account == failDeleteAccount) {
                throw deleteException
            }
            entries.remove(account)
        }
    }

    @Test
    fun roundTripsAllFiveContractedAccountsIncluding32And64ByteKeys() {
        val keys = MemoryWrappingKeyStore()
        val files = MemorySecretFiles()
        val events = mutableListOf<CoreEvent>()
        val store = KeystoreSecureStore(CoreEventEmitter { events.add(it) }, KeystoreSecretBox(keys), files) { true }

        val expectedAccounts =
            mapOf(
                SecureStoreKey.MASTER_KEY to "master-key",
                SecureStoreKey.DEVICE_SIGNING_KEY to "device-signing-key",
                SecureStoreKey.ACCESS_TOKEN to "access-token",
                SecureStoreKey.REFRESH_TOKEN to "refresh-token",
                SecureStoreKey.SETUP_TOKEN to "setup-token"
            )
        val payloads =
            mapOf(
                SecureStoreKey.MASTER_KEY to ByteArray(32) { (it * 7 + 1).toByte() },
                SecureStoreKey.DEVICE_SIGNING_KEY to ByteArray(64) { (it * 13 + 3).toByte() },
                SecureStoreKey.ACCESS_TOKEN to byteArrayOf(0, 1, 2, -1, -128, 127),
                SecureStoreKey.REFRESH_TOKEN to "refresh-token-bytes".toByteArray(),
                SecureStoreKey.SETUP_TOKEN to ByteArray(0)
            )

        for ((key, expectedAccount) in expectedAccounts) {
            assertEquals(expectedAccount, KeystoreSecureStore.accountFor(key))
            assertNull(store.get(key))
            val value = payloads.getValue(key)
            store.set(key, value)
            val sealed = files.entries.getValue(expectedAccount)
            assertEquals(KeystoreSecretBox.FORMAT_VERSION, sealed[0])
            assertTrue(sealed.size >= KeystoreSecretBox.MIN_SEALED_BYTES)
            assertArrayEquals(value, store.get(key))
        }

        assertTrue(events.isEmpty())
    }

    @Test
    fun setReplacesAndDeleteIsIdempotentAndReportsRealFailures() {
        val keys = MemoryWrappingKeyStore()
        val files = MemorySecretFiles()
        val store = KeystoreSecureStore(CoreEventEmitter { }, KeystoreSecretBox(keys), files) { true }

        val first = ByteArray(32) { 1 }
        val second = ByteArray(32) { 2 }
        store.set(SecureStoreKey.MASTER_KEY, first)
        store.set(SecureStoreKey.MASTER_KEY, second)
        assertArrayEquals(second, store.get(SecureStoreKey.MASTER_KEY))

        // Deleting a missing entry succeeds.
        store.delete(SecureStoreKey.SETUP_TOKEN)
        store.delete(SecureStoreKey.MASTER_KEY)
        assertNull(store.get(SecureStoreKey.MASTER_KEY))

        files.failDeleteAccount = "access-token"
        files.deleteException = IOException("/data/user/0/secret/path/access-token.bin")
        try {
            store.delete(SecureStoreKey.ACCESS_TOKEN)
            fail("expected Failed")
        } catch (e: SecureStoreException.Failed) {
            assertEquals("keystore delete failed, IOException", e.what)
            assertFalse(e.what.contains("/data/"))
            assertFalse(e.what.contains("access-token"))
        }
    }

    @Test
    fun unreadableSecretsThrowFailedAndNeverReturnNull() {
        val keys = MemoryWrappingKeyStore()
        val files = MemorySecretFiles()
        val store = KeystoreSecureStore(CoreEventEmitter { }, KeystoreSecretBox(keys), files) { true }

        val secret = ByteArray(32) { (it + 42).toByte() }
        store.set(SecureStoreKey.MASTER_KEY, secret)

        // File moved to another account fails GCM AAD check.
        files.entries["access-token"] = files.entries.getValue("master-key").copyOf()
        assertFailsWithFailed("get") { store.get(SecureStoreKey.ACCESS_TOKEN) }

        // Wrong version byte fails.
        val wrongVersion = files.entries.getValue("master-key").copyOf()
        wrongVersion[0] = 0x02
        files.entries["refresh-token"] = wrongVersion
        assertFailsWithFailed("get") { store.get(SecureStoreKey.REFRESH_TOKEN) }

        // 10-byte truncated file fails.
        files.entries["setup-token"] = ByteArray(10) { KeystoreSecretBox.FORMAT_VERSION }
        assertFailsWithFailed("get") { store.get(SecureStoreKey.SETUP_TOKEN) }

        // Missing wrapping key while file exists throws Failed, never null.
        keys.key = null
        assertFailsWithFailed("get") { store.get(SecureStoreKey.MASTER_KEY) }
    }

    @Test
    fun clearRemovesAllFiveAndDestroysKeyWhenAllSucceedOrKeepsKeyOnPartialFailure() {
        val keys = MemoryWrappingKeyStore()
        val files = MemorySecretFiles()
        val store = KeystoreSecureStore(CoreEventEmitter { }, KeystoreSecretBox(keys), files) { true }

        // Succeeds over an empty store.
        store.clear()
        assertEquals(1, keys.destroyCount)

        // Write all five, fail on the third delete (access-token).
        for (key in KeystoreSecureStore.ALL_ENTRIES) {
            store.set(key, byteArrayOf(1, 2, 3))
        }
        val keyBefore = keys.key
        files.failDeleteAccount = "access-token"
        files.deleteException = IOException("busy")

        try {
            store.clear()
            fail("expected clear to throw first failure")
        } catch (e: SecureStoreException.Failed) {
            assertEquals("keystore clear failed, IOException", e.what)
        }

        // The other four files are gone and the wrapping key is kept.
        assertEquals(setOf("access-token"), files.entries.keys)
        assertEquals(keyBefore, keys.key)
        assertEquals(1, keys.destroyCount)

        // Full clear removes remaining file and destroys the key.
        files.failDeleteAccount = null
        store.clear()
        assertTrue(files.entries.isEmpty())
        assertNull(keys.key)
        assertEquals(2, keys.destroyCount)
    }

    @Test
    fun mapsLockedConditionsAndEmitsLockedHint() {
        val events = mutableListOf<CoreEvent>()
        val lockedEvents = CoreEventEmitter { events.add(it) }

        val lockedStore =
            KeystoreSecureStore(
                emitter = lockedEvents,
                box = KeystoreSecretBox(MemoryWrappingKeyStore()),
                files = MemorySecretFiles(),
                userUnlocked = { false }
            )
        assertFailsWithLocked { lockedStore.get(SecureStoreKey.MASTER_KEY) }
        assertEquals(listOf(CoreEvent(CoreEventTopic.SECURE_STORE_LOCKED)), events)

        events.clear()
        val authRequiredStore =
            KeystoreSecureStore(
                emitter = lockedEvents,
                box = throwingBox(RuntimeException("user auth required")),
                files = filesWithDummy("master-key"),
                userUnlocked = { true },
                numericErrorCode = { null },
                isUserNotAuthenticated = { true }
            )
        assertFailsWithLocked { authRequiredStore.get(SecureStoreKey.MASTER_KEY) }
        assertEquals(1, events.size)

        for (code in listOf(
            KeyStoreException.ERROR_USER_AUTHENTICATION_REQUIRED,
            KeyStoreException.ERROR_KEYSTORE_UNINITIALIZED
        )) {
            events.clear()
            val codeLockedStore =
                KeystoreSecureStore(
                    emitter = lockedEvents,
                    box = throwingBox(ProviderException("secret-leak")),
                    files = filesWithDummy("master-key"),
                    userUnlocked = { true },
                    numericErrorCode = { code },
                    isUserNotAuthenticated = { false }
                )
            assertFailsWithLocked { codeLockedStore.get(SecureStoreKey.MASTER_KEY) }
            assertEquals(1, events.size)
        }
    }

    @Test
    fun mapsDeniedAndFailedConditionsWithoutLockedHint() {
        val events = mutableListOf<CoreEvent>()
        val emitter = CoreEventEmitter { events.add(it) }

        val secStore = storeForError(emitter, SecurityException("never-expose-me"), null)
        try {
            secStore.get(SecureStoreKey.MASTER_KEY)
            fail("expected Denied")
        } catch (e: SecureStoreException.Denied) {
            assertEquals("keystore get failed, SecurityException", e.what)
            assertFalse(e.what.contains("never-expose-me"))
        }

        val permCode = KeyStoreException.ERROR_PERMISSION_DENIED
        val permStore = storeForError(emitter, ProviderException("never-expose-me"), permCode)
        try {
            permStore.get(SecureStoreKey.MASTER_KEY)
            fail("expected Denied")
        } catch (e: SecureStoreException.Denied) {
            assertEquals("keystore get failed, ProviderException code $permCode", e.what)
        }

        for (error in listOf(
            AEADBadTagException("bad tag"),
            UnrecoverableKeyException("missing"),
            ProviderException("provider down"),
            IOException("io fail")
        )) {
            val failStore = storeForError(emitter, error, null)
            try {
                failStore.get(SecureStoreKey.MASTER_KEY)
                fail("expected Failed for ${error::class.java.simpleName}")
            } catch (e: SecureStoreException.Failed) {
                assertEquals("keystore get failed, ${error::class.java.simpleName}", e.what)
            }
        }
        assertTrue(events.isEmpty())
    }

    private fun storeForError(emitter: CoreEventEmitter, error: Throwable, code: Int?): KeystoreSecureStore =
        KeystoreSecureStore(
            emitter = emitter,
            box = throwingBox(error),
            files = filesWithDummy("master-key"),
            userUnlocked = { true },
            numericErrorCode = { code },
            isUserNotAuthenticated = { false }
        )

    private fun assertFailsWithLocked(block: () -> Unit) {
        try {
            block()
            fail("expected SecureStoreException.Locked")
        } catch (_: SecureStoreException.Locked) {
            // expected
        }
    }

    @Test
    fun keystoreProbeReportsReadableLockedAndUndeterminedWithLog() {
        val mapping = ErrorMapping(ErrorStrings { _, _ -> "msg" }, ThisDevice(isTablet = false))
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val log = Log.capturing { level, line -> logs.add(level to line) }

        val readableProbe =
            KeystoreProbe(
                box = KeystoreSecretBox(MemoryWrappingKeyStore()),
                files = MemorySecretFiles(),
                userUnlocked = { true },
                mapping = mapping,
                log = log
            )
        assertEquals(SecureStoreAvailability.READABLE, readableProbe.availability())
        assertTrue(logs.isEmpty())

        val lockedProbe =
            KeystoreProbe(
                box = KeystoreSecretBox(MemoryWrappingKeyStore()),
                files = MemorySecretFiles(),
                userUnlocked = { false },
                mapping = mapping,
                log = log
            )
        assertEquals(SecureStoreAvailability.LOCKED, lockedProbe.availability())
        assertTrue(logs.isEmpty())

        val failedProbe =
            KeystoreProbe(
                box = throwingBox(AEADBadTagException("corrupt")),
                files = filesWithDummy("master-key"),
                userUnlocked = { true },
                mapping = mapping,
                log = log
            )
        assertEquals(SecureStoreAvailability.UNDETERMINED, failedProbe.availability())
        assertEquals(
            listOf(LogLevel.ERROR to "the key store could not be read [code=secureStore.failed]"),
            logs
        )
    }

    private fun filesWithDummy(account: String): MemorySecretFiles = MemorySecretFiles().apply {
        entries[account] = ByteArray(KeystoreSecretBox.MIN_SEALED_BYTES) { KeystoreSecretBox.FORMAT_VERSION }
    }

    private fun throwingBox(error: Throwable): SecretBox = object : SecretBox {
        override fun seal(aad: ByteArray, plaintext: ByteArray): ByteArray = throw error

        override fun open(aad: ByteArray, sealed: ByteArray): ByteArray = throw error

        override fun destroy() = throw error
    }

    private fun assertFailsWithFailed(op: String, block: () -> Unit) {
        try {
            block()
            fail("expected SecureStoreException.Failed")
        } catch (e: SecureStoreException.Failed) {
            assertTrue("unexpected description: ${e.what}", e.what.startsWith("keystore $op failed, "))
        }
    }
}
