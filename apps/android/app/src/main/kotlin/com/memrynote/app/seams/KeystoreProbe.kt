package com.memrynote.app.seams

import com.memrynote.app.app.SecureStoreAvailability
import com.memrynote.app.app.SecureStoreProbe
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey

class KeystoreProbe(
    private val box: SecretBox,
    private val files: SecretFiles,
    private val userUnlocked: () -> Boolean,
    private val mapping: ErrorMapping,
    private val log: Log = Log.secureStore
) : SecureStoreProbe {
    override fun availability(): SecureStoreAvailability {
        val store =
            KeystoreSecureStore(
                emitter = CoreEventEmitter { },
                box = box,
                files = files,
                userUnlocked = userUnlocked
            )
        var entry: ByteArray? = null
        return try {
            entry = store.get(SecureStoreKey.MASTER_KEY)
            SecureStoreAvailability.READABLE
        } catch (_: SecureStoreException.Locked) {
            SecureStoreAvailability.LOCKED
        } catch (error: SecureStoreException) {
            log.error("the key store could not be read", LogDetail.Code(mapping.userFacing(error).code))
            SecureStoreAvailability.UNDETERMINED
        } finally {
            entry?.fill(0)
        }
    }
}
