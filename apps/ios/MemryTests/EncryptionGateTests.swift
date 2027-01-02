import Foundation
import MemryCore
import SwiftUI
import Synchronization
import Testing

@testable import Memry

// Deferred E2EE recovery key setup on paid activation:
// state resolution, cross-device key verification (C2), older-server fallback (H2),
// direct unlock dismissal (H3), offline behavior, foreground throttling,
// single StoreKit entitlement delivery (Quality 1.3), and PendingActionCopy.

private func makeBilling(
    plan: String = "free",
    status: String = "inactive",
    expiresAt: Int64? = nil,
    encryptionKeyState: EncryptionKeyState? = .unconfigured
) -> BillingStatus {
    BillingStatus(
        email: "user@example.com",
        plan: plan,
        status: status,
        cadence: plan == "free" ? nil : "monthly",
        storageLimit: plan == "free" ? 0 : 1_073_741_824,
        storageUsed: 0,
        maxFileSize: plan == "free" ? 0 : 5_242_880,
        maxVaults: plan == "free" ? 0 : 1,
        versionHistoryDays: plan == "free" ? 0 : 30,
        expiresAt: expiresAt,
        store: plan == "free" ? nil : "app_store",
        manageUrl: nil,
        willRenew: plan == "free" ? nil : true,
        appAccountToken: nil,
        canManageBilling: nil,
        encryptionKeyState: encryptionKeyState
    )
}

private func isolatedConfirmation() -> AccountKeyConfirmationStore {
    let suite = "key-confirm-\(UUID().uuidString)"
    // swiftlint:disable:next force_unwrapping
    return AccountKeyConfirmationStore(defaults: UserDefaults(suiteName: suite)!)
}

@Suite("Encryption gate state resolution")
struct EncryptionGateStateTests {
    @Test("free and inactive accounts do not require recovery key setup and keep sync off")
    func freeAndInactiveAccountsAreNotRequired() {
        let free = makeBilling(plan: "free", status: "inactive", encryptionKeyState: .unconfigured)
        let freeWithLegacyKey = EncryptionGateState.resolve(
            billing: free, hasMasterKey: true, isMasterKeyConfirmed: true
        )
        #expect(freeWithLegacyKey == .notRequired)
        #expect(freeWithLegacyKey.allowsSync == false)
        #expect(
            EncryptionGateState.resolve(billing: free, hasMasterKey: false, isMasterKeyConfirmed: false)
                == .notRequired
        )

        let canceled = makeBilling(plan: "pro", status: "canceled", encryptionKeyState: .unconfigured)
        #expect(
            EncryptionGateState.resolve(billing: canceled, hasMasterKey: false, isMasterKeyConfirmed: false)
                == .notRequired
        )

        let pastDue = makeBilling(plan: "plus", status: "past_due", encryptionKeyState: .configured)
        #expect(
            EncryptionGateState.resolve(billing: pastDue, hasMasterKey: true, isMasterKeyConfirmed: true)
                == .notRequired
        )

        let expired = makeBilling(
            plan: "pro",
            status: "active",
            expiresAt: Int64(Date.now.timeIntervalSince1970) - 60,
            encryptionKeyState: .unconfigured
        )
        #expect(
            EncryptionGateState.resolve(billing: expired, hasMasterKey: false, isMasterKeyConfirmed: false)
                == .notRequired
        )
    }

    @Test("active paid plan with unconfigured key requires setup and blocks sync")
    func paidUnconfiguredRequiresSetup() {
        let pro = makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)
        let resolved = EncryptionGateState.resolve(
            billing: pro, hasMasterKey: false, isMasterKeyConfirmed: false
        )
        #expect(resolved == .setupNeeded(planName: "Pro"))
        #expect(resolved.allowsSync == false)
        #expect(resolved.isPending)
    }

    @Test("legacy free user with stale local master key still enters setupNeeded with sync blocked")
    func legacyStaleMasterKeyDoesNotBypassSetup() {
        let plus = makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)
        let resolved = EncryptionGateState.resolve(
            billing: plus, hasMasterKey: true, isMasterKeyConfirmed: true
        )
        #expect(resolved == .setupNeeded(planName: "Plus"))
        #expect(resolved.allowsSync == false)
    }

    @Test("active paid plan with configured key requires confirmed master key for ready")
    func paidConfiguredResolvesByLocalMasterKeyAndConfirmation() {
        for keyState: EncryptionKeyState? in [.configured, nil] {
            let billing = makeBilling(plan: "pro", status: "active", encryptionKeyState: keyState)
            let locked = EncryptionGateState.resolve(
                billing: billing, hasMasterKey: false, isMasterKeyConfirmed: false
            )
            #expect(locked == .unlockNeeded)
            #expect(locked.allowsSync == false)
            #expect(locked.isPending)

            let unconfirmed = EncryptionGateState.resolve(
                billing: billing, hasMasterKey: true, isMasterKeyConfirmed: false
            )
            #expect(unconfirmed == .notRequired)
            #expect(unconfirmed.allowsSync == false)

            let ready = EncryptionGateState.resolve(
                billing: billing, hasMasterKey: true, isMasterKeyConfirmed: true
            )
            #expect(ready == .ready)
            #expect(ready.allowsSync)
            #expect(ready.isPending == false)
        }
    }

    @Test("offline launch never authorizes sync")
    func offlineResolutionRequiresConfirmation() {
        let confirmed = EncryptionGateState.resolve(
            billing: nil, hasMasterKey: true, isMasterKeyConfirmed: true
        )
        #expect(confirmed == .offlineConfirmed)
        #expect(!confirmed.allowsSync)

        let unconfirmed = EncryptionGateState.resolve(
            billing: nil, hasMasterKey: true, isMasterKeyConfirmed: false
        )
        #expect(unconfirmed == .notRequired)
        #expect(unconfirmed.allowsSync == false)

        let withoutKey = EncryptionGateState.resolve(
            billing: nil, hasMasterKey: false, isMasterKeyConfirmed: false
        )
        #expect(withoutKey == .notRequired)
        #expect(withoutKey.allowsSync == false)
        if case .setupNeeded = withoutKey {
            Issue.record("offline launch without a master key must never trigger setup phrase minting")
        }
    }

    @Test("AccountKeyConfirmationStore persists and validates key verifier matches")
    func confirmationStoreValidatesLocalKeyBytes() throws {
        let store = isolatedConfirmation()
        let keyA = Data(repeating: 0x11, count: 32)
        let keyB = Data(repeating: 0x22, count: 32)
        let verifierA = try accountKeyVerifier(masterKey: keyA)

        #expect(!store.isConfirmed)
        #expect(!store.isConfirmed(for: keyA))

        store.markConfirmed(keyVerifier: verifierA)
        #expect(store.isConfirmed)
        #expect(store.confirmedVerifier == verifierA)
        #expect(store.isConfirmed(for: keyA))
        #expect(!store.isConfirmed(for: keyB))

        store.clear()
        #expect(!store.isConfirmed)
        #expect(store.confirmedVerifier == nil)
        #expect(!store.isConfirmed(for: keyA))
    }
}

@MainActor
@Suite("Encryption gate coordinator")
struct EncryptionGateCoordinatorTests {
    private final class ScriptedBilling: @unchecked Sendable {
        private struct State {
            var next: Result<BillingStatus, any Error>
            var fetches = 0
        }

        private let state: Mutex<State>

        init(_ initial: Result<BillingStatus, any Error>) {
            state = Mutex(State(next: initial))
        }

        var fetches: Int { state.withLock { $0.fetches } }

        func set(_ next: Result<BillingStatus, any Error>) {
            state.withLock { $0.next = next }
        }

        func fetch() async throws -> BillingStatus {
            let answer = state.withLock { current -> Result<BillingStatus, any Error> in
                current.fetches += 1
                return current.next
            }
            return try answer.get()
        }
    }

    private final class ScriptedKeyMaterial: @unchecked Sendable {
        private struct State {
            var next: Result<KeyMaterial?, any Error>
            var fetches = 0
        }

        private let state: Mutex<State>

        init(_ initial: Result<KeyMaterial?, any Error> = .success(nil)) {
            state = Mutex(State(next: initial))
        }

        var fetches: Int { state.withLock { $0.fetches } }

        func set(_ next: Result<KeyMaterial?, any Error>) {
            state.withLock { $0.next = next }
        }

        func fetch() async throws -> KeyMaterial? {
            let answer = state.withLock { current -> Result<KeyMaterial?, any Error> in
                current.fetches += 1
                return current.next
            }
            return try answer.get()
        }
    }

    private final class KeyBox {
        var masterKey: Data?
        var deleteCount = 0

        init(_ masterKey: Data? = nil) { self.masterKey = masterKey }

        func delete() {
            deleteCount += 1
            masterKey = nil
        }
    }

    private func makeCoordinator(
        billing: ScriptedBilling,
        keyMaterial: ScriptedKeyMaterial = ScriptedKeyMaterial(),
        keys: KeyBox = KeyBox(),
        confirmation: AccountKeyConfirmationStore = isolatedConfirmation(),
        now: @escaping () -> Date = { .now }
    ) -> EncryptionGateCoordinator {
        EncryptionGateCoordinator(
            fetchBilling: { try await billing.fetch() },
            fetchKeyMaterial: { try await keyMaterial.fetch() },
            readMasterKey: { keys.masterKey },
            deleteMasterKey: { keys.delete() },
            keyConfirmation: confirmation,
            now: now
        )
    }

    @Test("free user skips setup and opens local-only vaults, then paid upgrade prompts setup")
    func freeToPaidActivationTriggersSetup() async {
        let billing = ScriptedBilling(.success(makeBilling(plan: "free", status: "inactive")))
        let coordinator = makeCoordinator(billing: billing)

        #expect(coordinator.presentation == .checking)
        await coordinator.checkInitial()
        #expect(coordinator.state == .notRequired)
        #expect(coordinator.presentation == .vaults(allowsSync: false))

        await coordinator.applyBilling(makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured))
        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
        #expect(coordinator.presentation == .setup(planName: "Pro"))
        #expect(coordinator.allowsSync == false)
    }

    @Test("Not now dismisses for the session, blocks sync, and foreground refresh does not re-prompt")
    func notNowStaysDismissedAcrossForegroundRefreshes() async {
        let pro = makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)
        let billing = ScriptedBilling(.success(pro))
        var clock = Date(timeIntervalSince1970: 1_000)
        let coordinator = makeCoordinator(billing: billing, now: { clock })

        await coordinator.checkInitial()
        #expect(coordinator.presentation == .setup(planName: "Pro"))
        #expect(billing.fetches == 1)

        coordinator.dismissSetupForSession()
        #expect(coordinator.setupDismissedForSession)
        #expect(coordinator.presentation == .vaults(allowsSync: false))
        #expect(coordinator.allowsSync == false)

        clock = clock.addingTimeInterval(10)
        await coordinator.refreshIfNeeded()
        #expect(billing.fetches == 1)
        #expect(coordinator.presentation == .vaults(allowsSync: false))

        clock = clock.addingTimeInterval(35)
        await coordinator.refreshIfNeeded()
        #expect(billing.fetches == 2)
        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
        #expect(coordinator.setupDismissedForSession)
        #expect(coordinator.presentation == .vaults(allowsSync: false))

        coordinator.requestGate()
        #expect(coordinator.presentation == .setup(planName: "Pro"))

        coordinator.markSetupCompleted()
        #expect(coordinator.state == .ready)
        #expect(coordinator.setupDismissedForSession == false)
        #expect(coordinator.presentation == .vaults(allowsSync: true))
        #expect(coordinator.allowsSync)

        clock = clock.addingTimeInterval(120)
        await coordinator.refreshIfNeeded()
        #expect(billing.fetches == 2)
    }

    @Test("C2: cross-device replacement mismatch deletes stale local masterKey and routes to unlockNeeded")
    func crossDeviceMismatchDeletesStaleKeyAndRoutesToUnlock() async throws {
        let staleKey = Data(repeating: 0xAA, count: 32)
        let replacedKey = Data(repeating: 0xBB, count: 32)
        let serverVerifier = try accountKeyVerifier(masterKey: replacedKey)
        let salt = Data(repeating: 1, count: 16).base64EncodedString()

        let billing = ScriptedBilling(.success(makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)))
        let keyMaterial = ScriptedKeyMaterial(
            .success(KeyMaterial(kdfSalt: salt, keyVerifier: serverVerifier, encryptionKeyState: .configured))
        )
        let keys = KeyBox(staleKey)
        let confirmation = isolatedConfirmation()
        confirmation.markConfirmed(keyVerifier: try accountKeyVerifier(masterKey: staleKey))
        let coordinator = makeCoordinator(
            billing: billing,
            keyMaterial: keyMaterial,
            keys: keys,
            confirmation: confirmation
        )

        await coordinator.checkInitial()

        #expect(keyMaterial.fetches == 1)
        #expect(keys.deleteCount == 1)
        #expect(keys.masterKey == nil)
        #expect(!confirmation.isConfirmed)
        #expect(coordinator.state == .unlockNeeded)
        #expect(coordinator.presentation == .unlock)
        #expect(coordinator.allowsSync == false)
    }

    @Test("C2: matching live verifier confirms local masterKey and resolves ready")
    func matchingLiveVerifierConfirmsAndResolvesReady() async throws {
        let realKey = Data(repeating: 0x42, count: 32)
        let serverVerifier = try accountKeyVerifier(masterKey: realKey)
        let salt = Data(repeating: 2, count: 16).base64EncodedString()

        let billing = ScriptedBilling(.success(makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)))
        let keyMaterial = ScriptedKeyMaterial(
            .success(KeyMaterial(kdfSalt: salt, keyVerifier: serverVerifier, encryptionKeyState: .configured))
        )
        let keys = KeyBox(realKey)
        let confirmation = isolatedConfirmation()
        let coordinator = makeCoordinator(
            billing: billing,
            keyMaterial: keyMaterial,
            keys: keys,
            confirmation: confirmation
        )

        await coordinator.checkInitial()

        #expect(keyMaterial.fetches == 1)
        #expect(keys.deleteCount == 0)
        #expect(keys.masterKey == realKey)
        #expect(confirmation.isConfirmed(for: realKey))
        #expect(coordinator.state == .ready)
        #expect(coordinator.presentation == .vaults(allowsSync: true))
        #expect(coordinator.allowsSync)

        // Subsequent billing apply uses persisted confirmation without re-querying.
        await coordinator.applyBilling(makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured))
        #expect(keyMaterial.fetches == 1)
        #expect(coordinator.state == .ready)
    }

    @Test("C2: live verification returning unconfigured or nil clears marker and routes to setupNeeded")
    func liveVerificationUnconfiguredRoutesToSetup() async {
        let staleKey = Data(repeating: 0xCC, count: 32)
        let salt = Data(repeating: 3, count: 16).base64EncodedString()
        let billing = ScriptedBilling(.success(makeBilling(plan: "plus", status: "active", encryptionKeyState: nil)))
        let keyMaterial = ScriptedKeyMaterial(
            .success(KeyMaterial(kdfSalt: salt, keyVerifier: "unused", encryptionKeyState: .unconfigured))
        )
        let confirmation = isolatedConfirmation()
        let coordinator = makeCoordinator(
            billing: billing,
            keyMaterial: keyMaterial,
            keys: KeyBox(staleKey),
            confirmation: confirmation
        )

        await coordinator.checkInitial()
        #expect(coordinator.state == .setupNeeded(planName: "Plus"))
        #expect(coordinator.allowsSync == false)
        #expect(!confirmation.isConfirmed)

        // Nil (400 no keys configured) produces the same setup route.
        let nilCoordinator = makeCoordinator(
            billing: ScriptedBilling(.success(makeBilling(plan: "pro", status: "active", encryptionKeyState: nil))),
            keyMaterial: ScriptedKeyMaterial(.success(nil)),
            keys: KeyBox(staleKey),
            confirmation: isolatedConfirmation()
        )
        await nilCoordinator.checkInitial()
        #expect(nilCoordinator.state == .setupNeeded(planName: "Pro"))
        #expect(nilCoordinator.allowsSync == false)
    }

    @Test("C2: network failure during live verification blocks sync instead of resolving ready")
    func liveVerificationNetworkErrorKeepsLocalOnly() async {
        let localKey = Data(repeating: 0xDD, count: 32)
        let billing = ScriptedBilling(.success(makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)))
        let keyMaterial = ScriptedKeyMaterial(.failure(ApiError.Transport(source: .Offline)))
        let keys = KeyBox(localKey)
        let confirmation = isolatedConfirmation()
        let coordinator = makeCoordinator(
            billing: billing,
            keyMaterial: keyMaterial,
            keys: keys,
            confirmation: confirmation
        )

        await coordinator.checkInitial()

        #expect(keyMaterial.fetches == 1)
        #expect(keys.deleteCount == 0)
        #expect(keys.masterKey == localKey)
        #expect(!confirmation.isConfirmed)
        #expect(coordinator.state == .notRequired)
        #expect(coordinator.presentation == .vaults(allowsSync: false))
        #expect(coordinator.allowsSync == false)
    }

    @Test("a verifier outage after billing keeps the confirmed vault available without sync")
    func verifiedVaultSurvivesLookupFailure() async throws {
        let phone = OpenerFixture()
        defer {
            phone.defaults.removePersistentDomain(forName: phone.suite)
            do { try FileManager.default.removeItem(at: phone.root) }
            catch { Issue.record("Could not remove the test vault: \(error)") }
        }
        let opened = try await phone.shared.open(phone.id, named: "Work", mint: nil)
        phone.shared.release(opened.lease)
        phone.recordVerifiedLastVault()
        let store = testKeychain(phone.items)
        let key = try #require(try store.get(key: .masterKey))
        let billing = makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)
        let verifier = try accountKeyVerifier(masterKey: key)
        let material = KeyMaterial(kdfSalt: "salt", keyVerifier: verifier, encryptionKeyState: .configured)
        let probe = ScriptedKeyMaterial(.success(material))
        let previous = makeCoordinator(
            billing: ScriptedBilling(.success(billing)), keyMaterial: probe,
            keys: KeyBox(key), confirmation: phone.keyConfirmation
        )
        await previous.checkInitial()
        try #require(previous.allowsSync)
        let cold = makeCoordinator(
            billing: ScriptedBilling(.failure(ApiError.Transport(source: .Offline))),
            keys: KeyBox(key), confirmation: phone.keyConfirmation
        )
        await cold.checkInitial()
        #expect(cold.state == .offlineConfirmed)
        #expect(!cold.allowsSync)
        #expect(phone.keyConfirmation.requiresLiveCheck)
        probe.set(.failure(ApiError.Transport(source: .Offline)))
        let coordinator = makeCoordinator(
            billing: ScriptedBilling(.success(billing)), keyMaterial: probe,
            keys: KeyBox(key), confirmation: phone.keyConfirmation
        )
        let center = NotificationCenter()
        let watch = Task { await coordinator.checkAndWatchConnectivity(center) }
        defer { watch.cancel() }
        try await wait { coordinator.state != nil }
        try #require(!coordinator.allowsSync)
        let selection = VaultSelectionViewModel(
            registry: EnsuringLocalVaultRegistry(store: phone.local),
            opener: phone.shared, secureStore: store, session: FakeAuthSession(from: .registered),
            snapshot: phone.snapshot, syncable: { _ in false }, local: phone.local
        )
        defer { selection.dropVault() }
        selection.preferCachedVault = coordinator.state == .offlineConfirmed
        await selection.load()
        guard case let .opened(vault) = selection.phase else {
            Issue.record("The downloaded vault should open offline")
            return
        }
        #expect(vault.id == phone.id)
        #expect(selection.filler == nil)
        #expect(LaunchSnapshot(defaults: phone.defaults).accountVault(store: store)?.id == phone.id)
        let restart = makeCoordinator(
            billing: ScriptedBilling(.failure(ApiError.Transport(source: .Offline))),
            keys: KeyBox(key), confirmation: AccountKeyConfirmationStore(defaults: phone.defaults)
        )
        await restart.checkInitial()
        #expect(restart.state == .offlineConfirmed)
        #expect(!restart.allowsSync)
        probe.set(.success(material))
        center.post(name: PathReachability.attachmentPathChanged, object: nil)
        try await wait { coordinator.allowsSync }
        #expect(coordinator.allowsSync)
        #expect(!phone.keyConfirmation.requiresLiveCheck)

        probe.set(.failure(ApiError.Transport(source: .Offline)))
        var other = billing
        other.email = "other@example.com"
        await coordinator.applyBilling(other)
        #expect(coordinator.state == .notRequired)
        probe.set(.success(material))
        await coordinator.applyBilling(billing)
        #expect(coordinator.allowsSync)
        #expect(!phone.keyConfirmation.requiresLiveCheck)
    }

    @Test("pending cancellation blocks a verified vault after relaunch, including background opens")
    func pendingRecoveryOnRestart() async throws {
        let phone = OpenerFixture()
        defer {
            phone.defaults.removePersistentDomain(forName: phone.suite)
            do { try FileManager.default.removeItem(at: phone.root) }
            catch { Issue.record("Could not remove the test vault: \(error)") }
        }
        let opened = try await phone.shared.open(phone.id, named: "Work", mint: nil)
        phone.shared.release(opened.lease)
        phone.recordVerifiedLastVault()
        let store = testKeychain(phone.items)
        try store.set(key: .pendingRecovery, value: Data([1]))
        let key = try #require(try store.get(key: .masterKey))
        let billing = makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)
        let lookup = ScriptedBilling(.failure(ApiError.Transport(source: .Offline)))
        let verifier = try accountKeyVerifier(masterKey: key)
        let gate = EncryptionGateCoordinator(
            fetchBilling: { try await lookup.fetch() },
            fetchKeyMaterial: { KeyMaterial(kdfSalt: "salt", keyVerifier: verifier, encryptionKeyState: .configured) },
            readMasterKey: { try? store.get(key: .masterKey) },
            deleteMasterKey: { try store.delete(key: .masterKey) },
            hasPendingRecovery: { store.hasPendingRecovery },
            retryRecovery: { try store.delete(key: .pendingRecovery) },
            keyConfirmation: phone.keyConfirmation
        )
        await gate.checkInitial()
        #expect(!gate.allowsSync)
        #expect(gate.presentation == .verificationRequired)
        let background = await phone.background(mint: TallyMint()).open(state: .registered)
        defer { background?.end() }
        #expect(background == nil)
        #expect(gate.state == .recoveryRequired)
        try recordRetryView(gate, name: "recovery-retry.png")
        lookup.set(.success(billing))
        await gate.refreshIfNeeded(force: true)
        #expect(gate.allowsSync)
    }

    private func recordRetryView(_ gate: EncryptionGateCoordinator, name: String) throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: VerificationRetryView(gate: gate))
        window.isHidden = false
        defer { window.isHidden = true }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        Attachment.record(try #require(image.pngData()), named: name)
    }

    @Test("a legacy confirmation without account identity cannot restart sync after a verifier outage")
    func legacyConfirmationStaysOnHold() async throws {
        let key = Data(repeating: 0x55, count: 32)
        let keys = KeyBox(key)
        let confirmation = isolatedConfirmation()
        let verifier = try accountKeyVerifier(masterKey: key)
        confirmation.markConfirmed(keyVerifier: verifier)
        let billing = makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)
        let outage = ApiError.Transport(source: .Offline)
        let lookup = ScriptedKeyMaterial(.failure(outage))
        let coordinator = makeCoordinator(
            billing: ScriptedBilling(.success(billing)), keyMaterial: lookup, keys: keys, confirmation: confirmation
        )
        await coordinator.checkInitial()
        #expect(!coordinator.allowsSync)
        #expect(confirmation.requiresLiveCheck)
        #expect(coordinator.presentation == .verificationRequired)
        let offline = ScriptedBilling(.failure(outage))
        let restart = makeCoordinator(
            billing: offline, keyMaterial: lookup, keys: keys, confirmation: confirmation
        )
        await restart.checkInitial()
        #expect(!restart.allowsSync)
        #expect(restart.presentation == .verificationRequired)
        #expect(keys.masterKey == key)
        try recordRetryView(restart, name: "verification-retry.png")
        lookup.set(.success(KeyMaterial(kdfSalt: "salt", keyVerifier: verifier, encryptionKeyState: .configured)))
        offline.set(.success(billing))
        await restart.refreshIfNeeded(force: true)
        #expect(restart.allowsSync)
        #expect(confirmation.accountEmail == billing.email)
        #expect(!confirmation.requiresLiveCheck)
    }

    @Test("C2: billing.encryptionKeyState == .unconfigured clears any persisted confirmation marker")
    func unconfiguredBillingClearsConfirmationMarker() async throws {
        let key = Data(repeating: 0x55, count: 32)
        let confirmation = isolatedConfirmation()
        confirmation.markConfirmed(keyVerifier: try accountKeyVerifier(masterKey: key))
        #expect(confirmation.isConfirmed)

        let billing = ScriptedBilling(.success(makeBilling(plan: "free", status: "inactive", encryptionKeyState: .unconfigured)))
        let coordinator = makeCoordinator(billing: billing, keys: KeyBox(key), confirmation: confirmation)
        await coordinator.checkInitial()

        #expect(!confirmation.isConfirmed)
        #expect(coordinator.state == .notRequired)
    }

    @Test("C2: offline launch blocks sync for unconfirmed master key and rechecks on reconnect")
    func offlineUnconfirmedKeyBlocksSyncUntilVerifiedOnline() async throws {
        let staleKey = Data(repeating: 0xEE, count: 32)
        let billing = ScriptedBilling(.failure(ApiError.Transport(source: .Offline)))
        var clock = Date(timeIntervalSince1970: 2_000)
        let confirmation = isolatedConfirmation()

        let coordinator = makeCoordinator(
            billing: billing,
            keys: KeyBox(staleKey),
            confirmation: confirmation,
            now: { clock }
        )

        await coordinator.checkInitial()
        #expect(coordinator.state == .notRequired)
        #expect(coordinator.presentation == .vaults(allowsSync: false))
        #expect(coordinator.allowsSync == false)
        #expect(coordinator.lastBilling == nil)

        // Reconnect after throttle: server reports active paid plan with unconfigured legacy key.
        billing.set(.success(makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)))
        clock = clock.addingTimeInterval(40)
        await coordinator.refreshIfNeeded()

        #expect(coordinator.state == .setupNeeded(planName: "Plus"))
        #expect(coordinator.presentation == .setup(planName: "Plus"))
        #expect(coordinator.allowsSync == false)

        // Legacy confirmation lacks the account identity needed to reopen the cached vault.
        let confirmedKey = Data(repeating: 0x33, count: 32)
        let confirmedStore = isolatedConfirmation()
        confirmedStore.markConfirmed(keyVerifier: try accountKeyVerifier(masterKey: confirmedKey))
        let offlineConfirmed = makeCoordinator(
            billing: ScriptedBilling(.failure(ApiError.Transport(source: .Offline))),
            keys: KeyBox(confirmedKey),
            confirmation: confirmedStore,
            now: { clock }
        )
        await offlineConfirmed.checkInitial()
        #expect(offlineConfirmed.state == .verificationRequired)
        #expect(!offlineConfirmed.allowsSync)
        #expect(confirmedStore.requiresLiveCheck)
    }

    @Test("H2: older sync-server omitting encryptionKeyState probes keyMaterialIfConfigured")
    func olderServerOmittingKeyStateProbesKeyMaterial() async {
        let olderPaid = makeBilling(plan: "pro", status: "active", encryptionKeyState: nil)
        let salt = Data(repeating: 4, count: 16).base64EncodedString()

        // 400 / nil -> setupNeeded
        let setupProbe = ScriptedKeyMaterial(.success(nil))
        let setupGate = makeCoordinator(
            billing: ScriptedBilling(.success(olderPaid)),
            keyMaterial: setupProbe
        )
        await setupGate.checkInitial()
        #expect(setupProbe.fetches == 1)
        #expect(setupGate.state == .setupNeeded(planName: "Pro"))
        #expect(setupGate.presentation == .setup(planName: "Pro"))

        // Non-nil key material -> unlockNeeded
        let unlockProbe = ScriptedKeyMaterial(
            .success(KeyMaterial(kdfSalt: salt, keyVerifier: "server-v", encryptionKeyState: nil))
        )
        let unlockGate = makeCoordinator(
            billing: ScriptedBilling(.success(olderPaid)),
            keyMaterial: unlockProbe
        )
        await unlockGate.checkInitial()
        #expect(unlockProbe.fetches == 1)
        #expect(unlockGate.state == .unlockNeeded)
        #expect(unlockGate.presentation == .unlock)

        // Unreachable -> stays local-only, never mints setup offline
        let offlineProbe = ScriptedKeyMaterial(.failure(ApiError.Transport(source: .Offline)))
        let offlineGate = makeCoordinator(
            billing: ScriptedBilling(.success(olderPaid)),
            keyMaterial: offlineProbe
        )
        await offlineGate.checkInitial()
        #expect(offlineProbe.fetches == 1)
        #expect(offlineGate.state == .notRequired)
        #expect(offlineGate.allowsSync == false)
    }

    @Test("H3: direct unlockNeeded entry and 409 alreadyConfigured both dismiss to local vault with banner")
    func directUnlockAndConflictDismissToLocalVaultWithBanner() async {
        let configured = makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured)
        let directGate = makeCoordinator(billing: ScriptedBilling(.success(configured)))

        await directGate.checkInitial()
        #expect(directGate.state == .unlockNeeded)
        #expect(directGate.setupDismissedForSession == false)
        #expect(directGate.presentation == .unlock)

        // User taps "Not now" directly on UnlockRouteView: returns to local vault with banner.
        directGate.dismissSetupForSession()
        #expect(directGate.state == .unlockNeeded)
        #expect(directGate.state?.pendingAction?.actionTitle == SettingsCopy.unlockSyncAction)
        #expect(directGate.presentation == .vaults(allowsSync: false))
        #expect(directGate.allowsSync == false)

        // Banner reopens unlock; unlock completion enables sync.
        directGate.requestGate()
        #expect(directGate.presentation == .unlock)
        directGate.markUnlocked()
        #expect(directGate.state == .ready)
        #expect(directGate.presentation == .vaults(allowsSync: true))

        // 409 conflict flow: setup -> alreadyConfigured -> Not now -> local vault with banner.
        let unconfigured = makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)
        let conflictGate = makeCoordinator(billing: ScriptedBilling(.success(unconfigured)))
        await conflictGate.checkInitial()
        conflictGate.markAlreadyConfigured()
        #expect(conflictGate.state == .unlockNeeded)
        #expect(conflictGate.presentation == .unlock)

        conflictGate.dismissSetupForSession()
        #expect(conflictGate.state == .unlockNeeded)
        #expect(conflictGate.presentation == .vaults(allowsSync: false))
    }

    @Test("prepareForWebCheckout bypasses the foreground throttle for immediate return from Safari")
    func webCheckoutBypassesThrottle() async {
        let billing = ScriptedBilling(.success(makeBilling(plan: "free", status: "inactive")))
        var clock = Date(timeIntervalSince1970: 3_000)
        let coordinator = makeCoordinator(billing: billing, now: { clock })

        await coordinator.checkInitial()
        #expect(coordinator.state == .notRequired)

        coordinator.prepareForWebCheckout()
        billing.set(.success(makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)))
        clock = clock.addingTimeInterval(5)
        await coordinator.refreshIfNeeded()

        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
        #expect(coordinator.presentation == .setup(planName: "Pro"))
    }

    @Test("Settings card and PendingActionCopy reflect pending gate states")
    func settingsCardAndPendingActionReflectGate() {
        let pro = makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)
        let card = AccountCardState.of(
            hasSession: true,
            billing: pro,
            vaultIsUnattached: true,
            encryptionGate: .setupNeeded(planName: "Pro")
        )
        #expect(card == .setupNeeded(email: "user@example.com", plan: "Pro"))

        let unlockCard = AccountCardState.of(
            hasSession: true,
            billing: makeBilling(plan: "pro", status: "active", encryptionKeyState: .configured),
            vaultIsUnattached: true,
            encryptionGate: .unlockNeeded
        )
        #expect(unlockCard == .unlockNeeded(email: "user@example.com", plan: "Pro"))

        let setupCopy = EncryptionGateState.setupNeeded(planName: "Pro").pendingAction
        #expect(setupCopy?.symbol == "key.horizontal")
        #expect(setupCopy?.statusTitle == SettingsCopy.recoveryKeySetupNeeded)
        #expect(setupCopy?.actionTitle == SettingsCopy.setUpRecoveryKey)
        #expect(setupCopy?.linkFooter == SettingsCopy.linkNeedsRecoveryKey)

        let unlockCopy = EncryptionGateState.unlockNeeded.pendingAction
        #expect(unlockCopy?.symbol == "lock.open")
        #expect(unlockCopy?.statusTitle == SettingsCopy.syncUnlockNeeded)
        #expect(unlockCopy?.actionTitle == SettingsCopy.unlockSyncAction)
        #expect(unlockCopy?.linkFooter == SettingsCopy.linkNeedsUnlock)

        #expect(EncryptionGateState.notRequired.pendingAction == nil)
        #expect(EncryptionGateState.ready.pendingAction == nil)
    }

    @Test("Quality 1.3: StoreKitBilling notifies the encryption gate exactly once per entitlement change")
    func storeKitNotifiesGateExactlyOnce() async {
        let store = StoreKitBilling()
        let keyProbe = ScriptedKeyMaterial(.success(nil))
        let coordinator = makeCoordinator(
            billing: ScriptedBilling(.success(makeBilling(plan: "free", status: "inactive"))),
            keyMaterial: keyProbe
        )
        var callbackCount = 0
        store.entitlementChanged = { status in
            callbackCount += 1
            coordinator.receiveStoreKitBilling(status)
        }

        // Immediate case: paid unconfigured applies once synchronously; duplicate is ignored.
        let paidUnconfigured = makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)
        store.accepted(paidUnconfigured)
        store.accepted(paidUnconfigured)
        #expect(callbackCount == 1)
        #expect(coordinator.storeKitRevision == 1)
        #expect(coordinator.state == .setupNeeded(planName: "Plus"))

        // Async verification case (older server): applies once and probes once.
        let olderServerPaid = makeBilling(plan: "pro", status: "active", encryptionKeyState: nil)
        store.accepted(olderServerPaid)
        await coordinator.waitForVerification()
        #expect(callbackCount == 2)
        #expect(keyProbe.fetches == 1)
        #expect(coordinator.storeKitRevision == 2)
        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
    }

    @Test("EnsuringLocalVaultRegistry creates a local vault when none exists and never touches network")
    func ensuringLocalVaultRegistryCreatesOnce() async throws {
        let defaults = try #require(UserDefaults(suiteName: "ensuring-local-\(UUID().uuidString)"))
        let store = LocalVaultStore(defaults: defaults, deviceNoun: "iPhone")
        let registry = EnsuringLocalVaultRegistry(store: store)

        let first = try await registry.vaults()
        let second = try await registry.vaults()

        #expect(first.count == 1)
        #expect(second.map(\.id) == first.map(\.id))
        #expect(store.isUnattached(first[0].id))
    }
}
