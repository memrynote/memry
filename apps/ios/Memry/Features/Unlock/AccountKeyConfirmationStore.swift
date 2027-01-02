import Foundation
import MemryCore

// Persists whether this device's local `.masterKey` in Keychain has been
// confirmed against a server-confirmed account key (via first-device setup,
// recovery phrase unlock, device linking, or a live `GET /auth/key-verifier`
// check).
//
// Device-local confirmation metadata, never the key itself. Cleared on sign-out,
// revocation, key mismatch, HTTP 409 setup conflict, and whenever
// `billing.encryptionKeyState == .unconfigured`.
struct AccountKeyConfirmationStore: @unchecked Sendable {
    static let shared = AccountKeyConfirmationStore()

    // `UserDefaults` is thread-safe; it is not marked `Sendable` in the SDK.
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// `true` once this device's `.masterKey` was established or verified
    /// against a confirmed server key.
    var isConfirmed: Bool {
        defaults.bool(forKey: Key.confirmed)
    }

    /// The base64 `keyVerifier` last confirmed for this device's `.masterKey`,
    /// when known.
    var confirmedVerifier: String? {
        defaults.string(forKey: Key.verifier)
    }

    /// Whether `masterKey` matches the stored confirmation state.
    ///
    /// When a verifier was recorded alongside confirmation, re-checks that the
    /// local key bytes produce that exact verifier so a swapped or stale key is
    /// never trusted offline or in background tasks.
    func isConfirmed(for masterKey: Data) -> Bool {
        guard isConfirmed else { return false }
        guard let stored = confirmedVerifier else { return true }
        guard let local = try? accountKeyVerifier(masterKey: masterKey) else { return false }
        return accountKeyVerifierMatches(local: local, server: stored)
    }

    var accountEmail: String? {
        get { defaults.string(forKey: Key.email) }
        nonmutating set { defaults.set(newValue, forKey: Key.email) }
    }

    var requiresLiveCheck: Bool {
        get { defaults.bool(forKey: Key.requiresLiveCheck) }
        nonmutating set { defaults.set(newValue, forKey: Key.requiresLiveCheck) }
    }

    var awaitingVerification: Bool {
        guard isConfirmed else { return requiresLiveCheck }
        return accountEmail?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false
            || confirmedVerifier?.isEmpty != false
    }

    func requireVerification() {
        requiresLiveCheck = true
        defaults.removeObject(forKey: Key.confirmed)
    }

    func verificationFallback(for masterKey: Data, email: String?) -> EncryptionGateState {
        if awaitingVerification { return .verificationRequired }
        guard isConfirmed else { return .notRequired }
        guard let email, !email.isEmpty, let accountEmail else { return .verificationRequired }
        guard accountEmail.caseInsensitiveCompare(email) == .orderedSame, isConfirmed(for: masterKey)
        else { return .notRequired }
        return .offlineConfirmed
    }

    func markConfirmed(keyVerifier: String? = nil, accountEmail: String? = nil) {
        self.accountEmail = accountEmail
        requiresLiveCheck = false
        // Write verifier before the boolean flag so an observer reading `true`
        // sees the matching verifier.
        if let keyVerifier {
            defaults.set(keyVerifier, forKey: Key.verifier)
        } else {
            defaults.removeObject(forKey: Key.verifier)
        }
        defaults.set(true, forKey: Key.confirmed)
    }

    func clearForRegistration() {
        requiresLiveCheck = awaitingVerification
        clearIdentity()
    }

    func clear() {
        clearIdentity()
        defaults.removeObject(forKey: Key.requiresLiveCheck)
    }

    private func clearIdentity() {
        defaults.removeObject(forKey: Key.confirmed)
        defaults.removeObject(forKey: Key.verifier)
        defaults.removeObject(forKey: Key.email)
    }

    private enum Key {
        static let email = "encryptionKey.accountEmail"
        static let requiresLiveCheck = "encryptionKey.requiresLiveCheck"
        static let confirmed = "encryptionKey.confirmed"
        static let verifier = "encryptionKey.verifier"
    }
}
