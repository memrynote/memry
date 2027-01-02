package com.memrynote.app.seams

import android.annotation.SuppressLint
import android.os.Build
import android.security.KeyStoreException
import android.security.keystore.UserNotAuthenticatedException
import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.core.PrivateSessionStore
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import java.security.MessageDigest
import java.util.Base64

class KeystoreSecureStore internal constructor(
    private val emitter: CoreEventEmitter,
    private val box: SecretBox,
    private val files: SecretFiles,
    private val userUnlocked: () -> Boolean,
    private val numericErrorCode: (Throwable) -> Int?,
    private val isUserNotAuthenticated: (Throwable) -> Boolean
) : SecureStore {
    constructor(
        emitter: CoreEventEmitter,
        box: SecretBox,
        files: SecretFiles,
        userUnlocked: () -> Boolean
    ) : this(
        emitter = emitter,
        box = box,
        files = files,
        userUnlocked = userUnlocked,
        numericErrorCode = ::androidKeystoreErrorCode,
        isUserNotAuthenticated = ::hasUserNotAuthenticatedCause
    )

    override fun get(key: SecureStoreKey): ByteArray? = readSecret(accountFor(key))

    private fun readSecret(account: String): ByteArray? = synchronized(PROCESS_LOCK) {
        runOp(OP_GET) {
            val sealed = files.read(account) ?: return@runOp null
            require(sealed.size >= KeystoreSecretBox.MIN_SEALED_BYTES) {
                "sealed payload shorter than minimum"
            }
            require(sealed[0] == KeystoreSecretBox.FORMAT_VERSION) {
                "unsupported sealed payload version"
            }
            box.open(aadFor(account), sealed)
        }
    }

    override fun set(key: SecureStoreKey, value: ByteArray) = writeSecret(accountFor(key), value)

    private fun writeSecret(account: String, value: ByteArray) {
        synchronized(PROCESS_LOCK) {
            runOp(OP_SET) {
                val sealed = box.seal(aadFor(account), value)
                files.write(account, sealed)
            }
        }
    }

    override fun delete(key: SecureStoreKey) = deleteSecret(accountFor(key))

    private fun deleteSecret(account: String) {
        synchronized(PROCESS_LOCK) {
            runOp(OP_DELETE) {
                files.delete(account)
            }
        }
    }

    // Rust owns entry names, grants and pin format. Hash for bounded, path-safe filenames.
    internal val privateEntries: PrivateSessionStore = object : PrivateSessionStore {
        private fun account(entry: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(entry.toByteArray())
            return "private-" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        }

        override fun read(entry: String): ByteArray? = readSecret(account(entry))

        override fun write(entry: String, value: ByteArray) = writeSecret(account(entry), value)

        override fun remove(entry: String) = deleteSecret(account(entry))
    }

    override fun clear() {
        synchronized(PROCESS_LOCK) {
            if (!userUnlocked()) {
                throw failure(OP_CLEAR, IllegalStateException("user locked"))
            }
            var firstFailure: SecureStoreException? = null
            for (key in ALL_ENTRIES) {
                val error = runClearStep { files.delete(accountFor(key)) }
                if (error != null && firstFailure == null) {
                    firstFailure = error
                }
            }
            if (firstFailure != null) {
                throw firstFailure
            }
            runOp(OP_CLEAR) { box.destroy() }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private inline fun <T> runOp(operation: String, block: () -> T): T {
        val error: SecureStoreException
        try {
            check(userUnlocked()) { "user locked" }
            return block()
        } catch (e: SecureStoreException) {
            error = e
        } catch (t: Throwable) {
            error = failure(operation, t)
        }
        throw error
    }

    @Suppress("TooGenericExceptionCaught")
    private inline fun runClearStep(block: () -> Unit): SecureStoreException? = try {
        block()
        null
    } catch (e: SecureStoreException) {
        e
    } catch (t: Throwable) {
        failure(OP_CLEAR, t)
    }

    private fun failure(operation: String, t: Throwable): SecureStoreException {
        val code = numericErrorCode(t)
        val locked = !userUnlocked() || isUserNotAuthenticated(t) || isLockedErrorCode(code)
        if (locked) {
            emitter.emit(CoreEvent(CoreEventTopic.SECURE_STORE_LOCKED))
            return SecureStoreException.Locked()
        }
        val denied = hasSecurityExceptionCause(t) || isDeniedErrorCode(code)
        val description = describe(operation, t, code)
        return if (denied) {
            SecureStoreException.Denied(description)
        } else {
            SecureStoreException.Failed(description)
        }
    }

    private fun describe(operation: String, t: Throwable, code: Int?): String {
        val name = t::class.java.simpleName.ifEmpty { "Throwable" }
        return if (code != null) {
            "keystore $operation failed, $name code $code"
        } else {
            "keystore $operation failed, $name"
        }
    }

    companion object {
        const val SERVICE = "com.memry.sync"
        private const val OP_GET = "get"
        private const val OP_SET = "set"
        private const val OP_DELETE = "delete"
        private const val OP_CLEAR = "clear"
        private const val MAX_CAUSE_DEPTH = 32

        private val PROCESS_LOCK = Any()

        val ALL_ENTRIES: List<SecureStoreKey> =
            listOf(
                SecureStoreKey.MASTER_KEY,
                SecureStoreKey.DEVICE_SIGNING_KEY,
                SecureStoreKey.ACCESS_TOKEN,
                SecureStoreKey.REFRESH_TOKEN,
                SecureStoreKey.SETUP_TOKEN
            )

        fun accountFor(key: SecureStoreKey): String = when (key) {
            SecureStoreKey.MASTER_KEY -> "master-key"
            SecureStoreKey.DEVICE_SIGNING_KEY -> "device-signing-key"
            SecureStoreKey.ACCESS_TOKEN -> "access-token"
            SecureStoreKey.REFRESH_TOKEN -> "refresh-token"
            SecureStoreKey.SETUP_TOKEN -> "setup-token"
        }

        internal fun aadFor(account: String): ByteArray = "$SERVICE/$account".toByteArray(Charsets.UTF_8)

        @SuppressLint("InlinedApi")
        private fun isLockedErrorCode(code: Int?): Boolean =
            code == KeyStoreException.ERROR_USER_AUTHENTICATION_REQUIRED ||
                code == KeyStoreException.ERROR_KEYSTORE_UNINITIALIZED

        @SuppressLint("InlinedApi")
        private fun isDeniedErrorCode(code: Int?): Boolean = code == KeyStoreException.ERROR_PERMISSION_DENIED

        private fun androidKeystoreErrorCode(t: Throwable): Int? {
            var found: Int? = null
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                var current: Throwable? = t
                var depth = 0
                while (current != null && depth < MAX_CAUSE_DEPTH && found == null) {
                    if (current is KeyStoreException) {
                        found = current.numericErrorCode
                    } else {
                        val next = current.cause
                        current = if (next === current) null else next
                        depth += 1
                    }
                }
            }
            return found
        }

        private fun hasUserNotAuthenticatedCause(t: Throwable): Boolean =
            hasCause(t) { it is UserNotAuthenticatedException }

        private fun hasSecurityExceptionCause(t: Throwable): Boolean = hasCause(t) { it is SecurityException }

        private inline fun hasCause(t: Throwable, predicate: (Throwable) -> Boolean): Boolean {
            var current: Throwable? = t
            var depth = 0
            while (current != null && depth < MAX_CAUSE_DEPTH) {
                if (predicate(current)) return true
                val next = current.cause
                current = if (next === current) null else next
                depth += 1
            }
            return false
        }
    }
}
