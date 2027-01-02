package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.ApiException
import com.memrynote.core.AuthSessionInterface
import java.util.Base64

data class AccountKeyMaterial(val kdfSalt: ByteArray, val keyVerifier: String, val pendingResetId: String? = null) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is AccountKeyMaterial) return false
        return kdfSalt.contentEquals(other.kdfSalt) && keyVerifier == other.keyVerifier &&
            pendingResetId == other.pendingResetId
    }

    override fun hashCode(): Int = 31 * kdfSalt.contentHashCode() + keyVerifier.hashCode()
}

fun interface AccountKeyMaterialSource {
    suspend fun accountKeyMaterial(): AccountKeyMaterial

    suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String) {
        error("No session available to cancel the reset")
    }
}

class CoreAccountKeyMaterial(private val session: AuthSessionInterface, private val executor: CoreExecutor) :
    AccountKeyMaterialSource {
    override suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String) {
        executor.await { session.recoverPendingReset(masterKey, requestId) }
    }

    override suspend fun accountKeyMaterial(): AccountKeyMaterial {
        val material = executor.await { session.keyMaterial() }
        val salt = decodeKdfSalt(material.kdfSalt)
        return AccountKeyMaterial(salt, material.keyVerifier, material.pendingResetId)
    }
}

internal fun decodeKdfSalt(kdfSaltBase64: String): ByteArray = try {
    Base64.getDecoder().decode(kdfSaltBase64)
} catch (_: IllegalArgumentException) {
    throw ApiException.MalformedResponse(
        path = "/auth/key-verifier",
        what = "the kdf salt is not base64"
    )
}
