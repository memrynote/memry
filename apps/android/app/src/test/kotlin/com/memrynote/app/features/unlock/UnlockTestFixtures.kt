package com.memrynote.app.features.unlock

import androidx.camera.core.SurfaceRequest
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.seams.CameraInterruption
import com.memrynote.app.seams.QrScanner
import com.memrynote.core.BillingStatus
import com.memrynote.core.CapturePermission
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import java.util.Base64
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal object UnlockTestFixtures {
    val fakeStrings =
        ErrorStrings { id, args ->
            if (args.isEmpty()) "res:$id" else "res:$id(${args.joinToString(",")})"
        }

    val silentLog: Log = Log.capturing { _, _ -> }

    fun mapping(): ErrorMapping = ErrorMapping(fakeStrings, ThisDevice(isTablet = false), silentLog)

    fun billing(
        email: String? = "user@example.com",
        plan: String = "free",
        status: String = "inactive",
        expiresAt: Long? = null,
        encryptionKeyState: EncryptionKeyState? = EncryptionKeyState.UNCONFIGURED
    ): BillingStatus = BillingStatus(
        email,
        plan,
        status,
        if (plan == "free") null else "monthly",
        if (plan == "free") 0L else 1_073_741_824L,
        0L,
        if (plan == "free") 0L else 5_242_880L,
        if (plan == "free") 0L else 1L,
        if (plan == "free") 0L else 30L,
        expiresAt,
        if (plan == "free") null else "google_play",
        null,
        if (plan == "free") null else true,
        null,
        null,
        encryptionKeyState
    )
}

internal class FakeKeyConfirmationStorage : KeyConfirmationStorage {
    override var isConfirmed: Boolean = false
    override var confirmedVerifier: String? = null
    override var confirmedAccountEmail: String? = null
}

internal class FakeRecoveryCrypto(
    private val validateFn: (String) -> String = { it.trim().lowercase() },
    private val deriveFn: (String, ByteArray) -> ByteArray = { phrase, salt ->
        val raw = (phrase + Base64.getEncoder().encodeToString(salt)).toByteArray()
        ByteArray(32) { i -> raw[i % raw.size] }
    },
    private val verifierFn: (ByteArray) -> String = { key ->
        "v:${Base64.getEncoder().encodeToString(key)}"
    },
    private val generatedPhrase: String = (1..24).joinToString(" ") { "word$it" },
    private val generatedSalt: ByteArray = ByteArray(16) { (it + 1).toByte() }
) : RecoveryCrypto {
    override fun validate(phrase: String): String = validateFn(phrase)

    override fun derive(phrase: String, salt: ByteArray): ByteArray = deriveFn(phrase, salt)

    override fun verifier(masterKey: ByteArray): String = verifierFn(masterKey)

    override fun matches(local: String, server: String): Boolean = local == server

    override fun generatePhrase(): String = generatedPhrase

    override fun generateSalt(): ByteArray = generatedSalt.copyOf()
}

internal class RecordingSecureStore(
    seed: Map<SecureStoreKey, ByteArray> = emptyMap(),
    var failGet: Throwable? = null,
    var failSet: Throwable? = null,
    var failDelete: Throwable? = null
) : SecureStore {
    private val values = LinkedHashMap<SecureStoreKey, ByteArray>().apply {
        for ((k, v) in seed) put(k, v.copyOf())
    }
    val written = mutableListOf<SecureStoreKey>()
    val deleted = mutableListOf<SecureStoreKey>()

    override fun get(key: SecureStoreKey): ByteArray? {
        failGet?.let { throw it }
        return values[key]?.copyOf()
    }

    override fun set(key: SecureStoreKey, value: ByteArray) {
        failSet?.let { throw it }
        written.add(key)
        values[key] = value.copyOf()
    }

    override fun delete(key: SecureStoreKey) {
        failDelete?.let { throw it }
        deleted.add(key)
        values.remove(key)
    }

    override fun clear() {
        values.clear()
    }

    fun current(key: SecureStoreKey): ByteArray? = values[key]?.copyOf()
}

internal class FakeQrScanner(
    private val permissionAnswer: CapturePermission = CapturePermission.GRANTED,
    private val scanAnswer: suspend () -> String = { "scanned-payload" },
    private val beforePermission: (suspend () -> Unit)? = null
) : QrScanner {
    private val _surfaceRequest = MutableStateFlow<SurfaceRequest?>(null)
    override val surfaceRequest: StateFlow<SurfaceRequest?> = _surfaceRequest.asStateFlow()

    private val _interruption = MutableStateFlow<CameraInterruption?>(null)
    override val interruption: StateFlow<CameraInterruption?> = _interruption.asStateFlow()

    var scanCalls = 0
    var cancelCalls = 0

    override suspend fun permission(): CapturePermission = permissionAnswer

    override suspend fun requestPermission(): CapturePermission {
        beforePermission?.invoke()
        return permissionAnswer
    }

    override suspend fun scan(): String {
        scanCalls += 1
        return scanAnswer()
    }

    override fun cancel() {
        cancelCalls += 1
    }
}
