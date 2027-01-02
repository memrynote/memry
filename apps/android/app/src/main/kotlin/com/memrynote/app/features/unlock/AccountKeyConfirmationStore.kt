package com.memrynote.app.features.unlock

import com.memrynote.app.core.DevicePrefs

interface KeyConfirmationStorage {
    var isConfirmed: Boolean
    var requiresLiveCheck: Boolean
    var confirmedVerifier: String?
    var confirmedAccountEmail: String?
}

class DevicePrefsKeyConfirmationStorage(private val prefs: DevicePrefs) : KeyConfirmationStorage {
    override var isConfirmed: Boolean
        get() = prefs.get(DevicePrefs.Keys.encryptionKeyConfirmed) == true
        set(value) {
            prefs.set(DevicePrefs.Keys.encryptionKeyConfirmed, if (value) true else null)
        }

    override var requiresLiveCheck: Boolean
        get() = prefs.get(DevicePrefs.Keys.encryptionKeyRequiresLiveCheck) == true
        set(value) {
            prefs.set(DevicePrefs.Keys.encryptionKeyRequiresLiveCheck, if (value) true else null)
        }

    override var confirmedVerifier: String?
        get() = prefs.get(DevicePrefs.Keys.encryptionKeyVerifier)
        set(value) {
            prefs.set(DevicePrefs.Keys.encryptionKeyVerifier, value)
        }

    override var confirmedAccountEmail: String?
        get() = prefs.get(DevicePrefs.Keys.encryptionKeyAccountEmail)
        set(value) {
            prefs.set(DevicePrefs.Keys.encryptionKeyAccountEmail, value)
        }
}

/**
 * Persists whether this device's local MASTER_KEY has been confirmed against a
 * server-confirmed account key (via first-device setup, recovery phrase unlock,
 * device linking, or a live `GET /auth/key-verifier` check).
 *
 * Holds only non-secret confirmation state (boolean, base64 verifier, and optional
 * account email) in [DevicePrefs]. Cleared on sign-out, revocation, key mismatch,
 * HTTP 409 setup conflict, and whenever `billing.encryptionKeyState == UNCONFIGURED`.
 */
class AccountKeyConfirmationStore(
    private val storage: KeyConfirmationStorage,
    private val crypto: RecoveryCrypto = CoreRecoveryCrypto
) {
    constructor(
        prefs: DevicePrefs,
        crypto: RecoveryCrypto = CoreRecoveryCrypto
    ) : this(
        storage = DevicePrefsKeyConfirmationStorage(prefs),
        crypto = crypto
    )

    val isConfirmed: Boolean
        get() = storage.isConfirmed

    var requiresLiveCheck: Boolean by storage::requiresLiveCheck

    val confirmedVerifier: String?
        get() = storage.confirmedVerifier

    val confirmedAccountEmail: String?
        get() = storage.confirmedAccountEmail

    val awaitingVerification: Boolean
        get() =
            if (isConfirmed) {
                confirmedAccountEmail.isNullOrBlank() || confirmedVerifier.isNullOrBlank()
            } else {
                requiresLiveCheck
            }

    fun requireVerification() {
        requiresLiveCheck = true
        storage.isConfirmed = false
    }

    fun verificationFallback(masterKey: ByteArray, accountEmail: String?): EncryptionGateState = when {
        awaitingVerification -> EncryptionGateState.VerificationRequired
        !isConfirmed -> EncryptionGateState.NotRequired
        accountEmail.isNullOrBlank() -> EncryptionGateState.VerificationRequired
        isConfirmed(masterKey, accountEmail) -> EncryptionGateState.OfflineConfirmed
        else -> EncryptionGateState.NotRequired
    }

    fun isConfirmed(masterKey: ByteArray, accountEmail: String? = null): Boolean {
        val storedEmail = confirmedAccountEmail
        val storedVerifier = confirmedVerifier
        return isConfirmed &&
            !storedEmail.isNullOrBlank() &&
            !storedVerifier.isNullOrBlank() &&
            (accountEmail == null || accountEmail.equals(storedEmail, ignoreCase = true)) &&
            verifierMatches(masterKey, storedVerifier)
    }

    @Suppress("TooGenericExceptionCaught")
    private fun verifierMatches(masterKey: ByteArray, storedVerifier: String): Boolean {
        val local =
            try {
                crypto.verifier(masterKey)
            } catch (_: Throwable) {
                null
            }
        return local != null && crypto.matches(local, storedVerifier)
    }

    fun markConfirmed(keyVerifier: String? = null, accountEmail: String? = null) {
        // Write verifier and email before the boolean flag so an observer reading
        // `isConfirmed == true` sees the matching confirmation metadata.
        storage.confirmedVerifier = keyVerifier
        storage.confirmedAccountEmail = accountEmail
        storage.isConfirmed = true
        requiresLiveCheck = false
    }

    fun clearForRegistration() {
        clear(awaitingVerification)
    }

    fun clear() {
        clear(false)
    }

    private fun clear(keepVerification: Boolean) {
        requiresLiveCheck = keepVerification
        storage.isConfirmed = false
        storage.confirmedVerifier = null
        storage.confirmedAccountEmail = null
    }
}
