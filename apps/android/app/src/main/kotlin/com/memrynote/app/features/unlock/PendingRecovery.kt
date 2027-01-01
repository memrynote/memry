package com.memrynote.app.features.unlock

import com.memrynote.app.core.Log
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey

internal fun SecureStore.readPendingRecoveryFlag(): Boolean =
    get(SecureStoreKey.PENDING_RECOVERY)?.also { it.fill(0) } != null

internal fun SecureStore.hasPendingRecovery(): Boolean = try {
    readPendingRecoveryFlag()
} catch (_: SecureStoreException) {
    Log.secureStore.error("could not rule out a pending recovery")
    true
}
