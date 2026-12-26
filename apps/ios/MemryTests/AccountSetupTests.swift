import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// First-device setup, driven over scripted answers.
//
// The bug these are written against: a signed-in phone with no master key was
// always asked for a recovery phrase, including on an account that had none. So
// the assertions are about **which question is asked and in what order**, not
// about pixels.

@MainActor
@Suite("Account setup")
struct AccountSetupTests {
    /// A scripted account. Records what it was asked and answers what it was
    /// told to; nothing here has a benign default, because a fake that answers
    /// an unscripted call is how a screen passes a test it should fail.
    private final class ScriptedAccount: AccountSetting, @unchecked Sendable {
        enum Answer {
            case configured(AccountKeyMaterial)
            case notConfigured
            case fails(any Error)
        }

        struct Published: Equatable {
            let kdfSaltBase64: String
            let keyVerifier: String
        }

        private let answer: Answer
        private let setupOutcome: (any Error)?
        let state = Mutex(State())

        struct State {
            var asked = 0
            var published: [Published] = []
        }

        init(_ answer: Answer, setupFails: (any Error)? = nil) {
            self.answer = answer
            setupOutcome = setupFails
        }

        func keyMaterialIfConfigured() async throws -> AccountKeyMaterial? {
            state.withLock { $0.asked += 1 }
            switch answer {
            case let .configured(material): return material
            case .notConfigured: return nil
            case let .fails(error): throw error
            }
        }

        func completeSetup(kdfSaltBase64: String, keyVerifier: String) async throws {
            state.withLock {
                $0.published.append(Published(kdfSaltBase64: kdfSaltBase64, keyVerifier: keyVerifier))
            }
            if let setupOutcome { throw setupOutcome }
        }
    }

    /// A secure store that records writes, deletes, and holds the latest stored values.
    private final class RecordingStore: SecureStore, @unchecked Sendable {
        let written = Mutex([SecureStoreKey]())
        let deleted = Mutex([SecureStoreKey]())
        let values = Mutex([SecureStoreKey: Data]())

        init(seed: [SecureStoreKey: Data] = [:]) {
            values.withLock { $0 = seed }
        }

        func get(key: SecureStoreKey) throws -> Data? { values.withLock { $0[key] } }
        func set(key: SecureStoreKey, value: Data) throws {
            written.withLock { $0.append(key) }
            values.withLock { $0[key] = value }
        }
        func delete(key: SecureStoreKey) throws {
            deleted.withLock { $0.append(key) }
            _ = values.withLock { $0.removeValue(forKey: key) }
        }
        func clear() throws { values.withLock { $0.removeAll() } }
    }

    /// Minimal session stub for testing `CoreAccountSetting.keyMaterialIfConfigured()`.
    private final class KeyVerifierSession: AuthSessionProtocol, @unchecked Sendable {
        let answer: KeyMaterial?

        init(_ answer: KeyMaterial?) { self.answer = answer }

        func keyMaterialIfConfigured() async throws -> KeyMaterial? { answer }
        func completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) async throws {}
        func keyMaterial() async throws -> KeyMaterial { throw UnscriptedCall() }
        func vaults() async throws -> [VaultSummary] { throw UnscriptedCall() }
        func state() -> AuthState { .registered }
        func markRevoked() throws -> AuthState { throw UnscriptedCall() }
        func refresh() async throws -> AuthState { throw UnscriptedCall() }
        func registerDevice() async throws -> AuthState { throw UnscriptedCall() }
        func renewSetupToken() async throws -> AuthState { throw UnscriptedCall() }
        func requestEmailCode(email: String) async throws -> AuthState { throw UnscriptedCall() }
        func resendEmailCode() async throws { throw UnscriptedCall() }
        func restore() throws -> AuthState { throw UnscriptedCall() }
        func signOut() async throws -> AuthState { throw UnscriptedCall() }
        func verifyEmailCode(code: String) async throws -> AuthState { throw UnscriptedCall() }
        func beginProviderSignIn(provider: AuthProvider) throws -> AuthState { throw UnscriptedCall() }
        func abandonProviderSignIn() throws -> AuthState { throw UnscriptedCall() }
        func completeProviderSignIn(idToken: String) async throws -> ProviderSignInOutcome { throw UnscriptedCall() }
    }

    private func isolatedConfirmation() -> AccountKeyConfirmationStore {
        // swiftlint:disable:next force_unwrapping
        AccountKeyConfirmationStore(defaults: UserDefaults(suiteName: "setup-confirm-\(UUID().uuidString)")!)
    }

    private func model(
        _ answer: ScriptedAccount.Answer,
        account: ScriptedAccount? = nil,
        store: RecordingStore = RecordingStore(),
        planName: String? = "Pro",
        keyConfirmation: AccountKeyConfirmationStore? = nil
    ) -> (AccountSetupViewModel, ScriptedAccount, RecordingStore) {
        let scripted = account ?? ScriptedAccount(answer)
        let model = AccountSetupViewModel(
            account: scripted,
            secureStore: store,
            executor: .shared,
            planName: planName,
            keyConfirmation: keyConfirmation ?? isolatedConfirmation(),
            // The Argon2id pass, substituted: this suite is about routing, and
            // a real 64 MiB derivation per case buys nothing it asserts. It
            // must still be **32 bytes** — the verifier derivation refuses any
            // other length, which is how a fake shorter key turned up here as a
            // failed setup rather than as a passing test.
            derive: { phrase, salt in
                var key = Data((phrase + salt.base64EncodedString()).utf8)
                key.append(Data(repeating: 0, count: 32))
                return key.prefix(32)
            }
        )
        return (model, scripted, store)
    }

    @Test("An account with no key material shows the intro step, then generates a 24-word phrase")
    func newAccountShowsIntroThenGeneratesAPhrase() async {
        let (model, account, _) = model(.notConfigured)
        await model.begin()

        #expect(account.state.withLock { $0.asked } == 1)
        #expect(model.phase == .intro)
        #expect(model.phrase == nil)
        #expect(model.canDismiss)

        model.createRecoveryKey()
        guard case let .phrase(words) = model.phase else {
            Issue.record("expected a generated phrase, got \(model.phase)")
            return
        }
        #expect(words.split(separator: " ").count == 24)
        #expect(model.confirmationIndices.count == 3)
        #expect(model.canDismiss)
    }

    @Test("CoreAccountSetting treats encryptionKeyState == .unconfigured as nil so legacy keys are replaced")
    func coreAccountSettingTreatsUnconfiguredLegacyKeyAsNil() async throws {
        let salt = Data(repeating: 9, count: 16).base64EncodedString()
        let unconfiguredSession = KeyVerifierSession(
            KeyMaterial(kdfSalt: salt, keyVerifier: "legacy-verifier", encryptionKeyState: .unconfigured)
        )
        let unconfiguredResult = try await CoreAccountSetting(session: unconfiguredSession).keyMaterialIfConfigured()
        #expect(unconfiguredResult == nil)

        let configuredSession = KeyVerifierSession(
            KeyMaterial(kdfSalt: salt, keyVerifier: "real-verifier", encryptionKeyState: .configured)
        )
        let configuredResult = try await CoreAccountSetting(session: configuredSession).keyMaterialIfConfigured()
        #expect(configuredResult?.keyVerifier == "real-verifier")

        let legacyServerSession = KeyVerifierSession(
            KeyMaterial(kdfSalt: salt, keyVerifier: "older-server", encryptionKeyState: nil)
        )
        let legacyServerResult = try await CoreAccountSetting(session: legacyServerSession).keyMaterialIfConfigured()
        #expect(legacyServerResult?.keyVerifier == "older-server")
    }

    @Test("An account that already has keys is sent to the unlock route")
    func configuredAccountSkipsSetup() async {
        let material = AccountKeyMaterial(kdfSalt: Data(repeating: 7, count: 16), keyVerifier: "v")
        let (model, _, _) = model(.configured(material))
        await model.begin()

        #expect(model.phase == .alreadyConfigured)
        #expect(model.phrase == nil, "a configured account must never be shown a new phrase")
    }

    @Test("A server that cannot be reached does not mint a phrase")
    func unreachableServerFails() async {
        // The whole reason `keyMaterialIfConfigured` distinguishes `nil` from a
        // throw: guessing here gives an established account a second master key
        // and strands every record written under the first.
        let (model, _, _) = model(.fails(ApiError.Transport(source: .Offline)))
        await model.begin()

        guard case .failed = model.phase else {
            Issue.record("expected a failure, got \(model.phase)")
            return
        }
        #expect(model.phrase == nil)
        #expect(model.canDismiss)
    }

    @Test("Confirmation checks the words that were shown, case and space blind")
    func confirmationChecksTheRealWords() async {
        let (model, _, _) = model(.notConfigured)
        await model.begin()
        model.createRecoveryKey()
        guard let words = model.phrase?.split(separator: " ").map(String.init) else {
            Issue.record("no phrase")
            return
        }
        let index = model.confirmationIndices[0]

        #expect(model.isCorrect("  \(words[index].uppercased()) ", at: index))
        #expect(model.isCorrect("", at: index) == false, "an empty field is never correct")
        #expect(model.isCorrect("definitelynotaword", at: index) == false)
    }

    @Test("Setup publishes before storing, overwrites any stale legacy master key, and marks confirmed")
    func publishHappensBeforeTheKeyIsStoredAndOverwritesStaleKey() async throws {
        let staleKey = Data(repeating: 0xAA, count: 32)
        let store = RecordingStore(seed: [.masterKey: staleKey])
        let confirmation = isolatedConfirmation()
        let (model, account, _) = model(.notConfigured, store: store, keyConfirmation: confirmation)
        await model.begin()
        model.createRecoveryKey()
        model.continueToConfirmation()
        await model.establish()

        #expect(model.phase == .established)
        let published = account.state.withLock { $0.published }
        #expect(published.count == 1, "setup is published exactly once")
        // 16 bytes, base64: the length rule lives in the core, and a salt of any
        // other length is a key nothing can re-derive.
        #expect(Data(base64Encoded: published[0].kdfSaltBase64)?.count == 16)
        #expect(store.written.withLock { $0 } == [.masterKey])
        let newKey = try #require(store.values.withLock { $0[.masterKey] })
        #expect(newKey != staleKey)
        #expect(confirmation.isConfirmed(for: newKey))
        #expect(confirmation.confirmedVerifier == published[0].keyVerifier)
    }

    @Test("C2: HTTP 409 on completeSetup deletes any stale legacy masterKey and clears confirmation")
    func conflictDeletesStaleKeyAndTransitionsToAlreadyConfigured() async {
        let staleKey = Data(repeating: 0xAB, count: 32)
        let account = ScriptedAccount(
            .notConfigured,
            setupFails: ApiError.Status(
                status: 409,
                code: "VALIDATION_ERROR",
                message: "Device setup already completed"
            )
        )
        let store = RecordingStore(seed: [.masterKey: staleKey])
        let confirmation = isolatedConfirmation()
        confirmation.markConfirmed(keyVerifier: "stale-verifier")
        let (model, _, _) = model(.notConfigured, account: account, store: store, keyConfirmation: confirmation)
        await model.begin()
        model.createRecoveryKey()
        model.continueToConfirmation()
        await model.establish()

        #expect(model.phase == .alreadyConfigured)
        #expect(store.written.withLock { $0 }.isEmpty)
        #expect(store.deleted.withLock { $0 } == [.masterKey])
        #expect(store.values.withLock { $0[.masterKey] } == nil)
        #expect(!confirmation.isConfirmed)
    }

    @Test("C2: begin() removes mismatched stale legacy masterKey when server already configured a new key")
    func beginDeletesMismatchedStaleKeyWhenAlreadyConfigured() async throws {
        let staleKey = Data(repeating: 0xAA, count: 32)
        let otherKey = Data(repeating: 0xBB, count: 32)
        let material = AccountKeyMaterial(
            kdfSalt: Data(repeating: 7, count: 16),
            keyVerifier: try accountKeyVerifier(masterKey: otherKey)
        )
        let store = RecordingStore(seed: [.masterKey: staleKey])
        let confirmation = isolatedConfirmation()
        confirmation.markConfirmed(keyVerifier: try accountKeyVerifier(masterKey: staleKey))

        let (model, _, _) = model(.configured(material), store: store, keyConfirmation: confirmation)
        await model.begin()

        #expect(model.phase == .alreadyConfigured)
        #expect(store.deleted.withLock { $0 } == [.masterKey])
        #expect(store.values.withLock { $0[.masterKey] } == nil)
        #expect(!confirmation.isConfirmed)
    }

    @Test("A non-conflict failed publish leaves no key on the device")
    func failedPublishStoresNothing() async {
        // A device holding a key the account never heard of writes records
        // nothing else can read. The store must stay empty.
        let account = ScriptedAccount(
            .notConfigured,
            setupFails: ApiError.Status(
                status: 500,
                code: "INTERNAL",
                message: "server error"
            )
        )
        let store = RecordingStore()
        let (model, _, _) = model(.notConfigured, account: account, store: store)
        await model.begin()
        model.createRecoveryKey()
        model.continueToConfirmation()
        await model.establish()

        guard case .failed = model.phase else {
            Issue.record("expected a failure, got \(model.phase)")
            return
        }
        #expect(store.written.withLock { $0 }.isEmpty)
    }
}
