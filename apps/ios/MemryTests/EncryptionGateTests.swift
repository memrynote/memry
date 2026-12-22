import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// Deferred E2EE recovery key setup on paid activation:
// state resolution, legacy stale-key blocking, offline behavior, session
// dismissal, foreground throttling, entitlement transitions, and Settings/card
// integration.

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

@Suite("Encryption gate state resolution")
struct EncryptionGateStateTests {
    @Test("free and inactive accounts do not require recovery key setup and keep sync off")
    func freeAndInactiveAccountsAreNotRequired() {
        let free = makeBilling(plan: "free", status: "inactive", encryptionKeyState: .unconfigured)
        let freeWithLegacyKey = EncryptionGateState.resolve(billing: free, hasMasterKey: true)
        #expect(freeWithLegacyKey == .notRequired)
        #expect(freeWithLegacyKey.allowsSync == false)
        #expect(EncryptionGateState.resolve(billing: free, hasMasterKey: false) == .notRequired)

        let canceled = makeBilling(plan: "pro", status: "canceled", encryptionKeyState: .unconfigured)
        #expect(EncryptionGateState.resolve(billing: canceled, hasMasterKey: false) == .notRequired)

        let pastDue = makeBilling(plan: "plus", status: "past_due", encryptionKeyState: .configured)
        #expect(EncryptionGateState.resolve(billing: pastDue, hasMasterKey: true) == .notRequired)

        let expired = makeBilling(
            plan: "pro",
            status: "active",
            expiresAt: Int64(Date.now.timeIntervalSince1970) - 60,
            encryptionKeyState: .unconfigured
        )
        #expect(EncryptionGateState.resolve(billing: expired, hasMasterKey: false) == .notRequired)
    }

    @Test("active paid plan with unconfigured key requires setup and blocks sync")
    func paidUnconfiguredRequiresSetup() {
        let pro = makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)
        let resolved = EncryptionGateState.resolve(billing: pro, hasMasterKey: false)
        #expect(resolved == .setupNeeded(planName: "Pro"))
        #expect(resolved.allowsSync == false)
        #expect(resolved.isPending)
    }

    @Test("legacy free user with stale local master key still enters setupNeeded with sync blocked")
    func legacyStaleMasterKeyDoesNotBypassSetup() {
        let plus = makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)
        let resolved = EncryptionGateState.resolve(billing: plus, hasMasterKey: true)
        #expect(resolved == .setupNeeded(planName: "Plus"))
        #expect(resolved.allowsSync == false)
    }

    @Test("active paid plan with configured or legacy-absent key state resolves by local master key")
    func paidConfiguredResolvesByLocalMasterKey() {
        for keyState: EncryptionKeyState? in [.configured, nil] {
            let billing = makeBilling(plan: "pro", status: "active", encryptionKeyState: keyState)
            let locked = EncryptionGateState.resolve(billing: billing, hasMasterKey: false)
            #expect(locked == .unlockNeeded)
            #expect(locked.allowsSync == false)
            #expect(locked.isPending)

            let ready = EncryptionGateState.resolve(billing: billing, hasMasterKey: true)
            #expect(ready == .ready)
            #expect(ready.allowsSync)
            #expect(ready.isPending == false)
        }
    }

    @Test("offline launch with local master key stays ready; offline without key never mints setup")
    func offlineResolution() {
        let withKey = EncryptionGateState.resolve(billing: nil, hasMasterKey: true)
        #expect(withKey == .ready)
        #expect(withKey.allowsSync)

        let withoutKey = EncryptionGateState.resolve(billing: nil, hasMasterKey: false)
        #expect(withoutKey == .notRequired)
        #expect(withoutKey.allowsSync == false)
        if case .setupNeeded = withoutKey {
            Issue.record("offline launch without a master key must never trigger setup phrase minting")
        }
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

    @Test("free user skips setup and opens local-only vaults, then paid upgrade prompts setup")
    func freeToPaidActivationTriggersSetup() async {
        let billing = ScriptedBilling(.success(makeBilling(plan: "free", status: "inactive")))
        let coordinator = EncryptionGateCoordinator(
            fetchBilling: { try await billing.fetch() },
            hasMasterKey: { false }
        )

        #expect(coordinator.presentation == .checking)
        await coordinator.checkInitial()
        #expect(coordinator.state == .notRequired)
        #expect(coordinator.presentation == .vaults(allowsSync: false))

        // Paid entitlement activates (e.g., StoreKit purchase or web checkout).
        coordinator.applyBilling(makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured))
        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
        #expect(coordinator.presentation == .setup(planName: "Pro"))
        #expect(coordinator.allowsSync == false)
    }

    @Test("Not now dismisses for the session, blocks sync, and foreground refresh does not re-prompt")
    func notNowStaysDismissedAcrossForegroundRefreshes() async {
        let pro = makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)
        let billing = ScriptedBilling(.success(pro))
        var clock = Date(timeIntervalSince1970: 1_000)

        let coordinator = EncryptionGateCoordinator(
            fetchBilling: { try await billing.fetch() },
            hasMasterKey: { false },
            now: { clock }
        )

        await coordinator.checkInitial()
        #expect(coordinator.presentation == .setup(planName: "Pro"))
        #expect(billing.fetches == 1)

        // Tap "Not now": stay on local-only vault for this session.
        coordinator.dismissSetupForSession()
        #expect(coordinator.setupDismissedForSession)
        #expect(coordinator.presentation == .vaults(allowsSync: false))
        #expect(coordinator.allowsSync == false)

        // Foreground within throttle window (< 30s): skipped.
        clock = clock.addingTimeInterval(10)
        await coordinator.refreshIfNeeded()
        #expect(billing.fetches == 1)
        #expect(coordinator.presentation == .vaults(allowsSync: false))

        // Foreground after throttle window (>= 30s): refreshes billing, still does NOT auto-reopen.
        clock = clock.addingTimeInterval(35)
        await coordinator.refreshIfNeeded()
        #expect(billing.fetches == 2)
        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
        #expect(coordinator.setupDismissedForSession)
        #expect(coordinator.presentation == .vaults(allowsSync: false))

        // User explicitly taps the persistent banner or Settings action.
        coordinator.requestGate()
        #expect(coordinator.presentation == .setup(planName: "Pro"))

        // User finishes setup: sync immediately unlocks.
        coordinator.markSetupCompleted()
        #expect(coordinator.state == .ready)
        #expect(coordinator.setupDismissedForSession == false)
        #expect(coordinator.presentation == .vaults(allowsSync: true))
        #expect(coordinator.allowsSync)

        // Confirmed `.ready` skips further foreground billing polls.
        clock = clock.addingTimeInterval(120)
        await coordinator.refreshIfNeeded()
        #expect(billing.fetches == 2)
    }

    @Test("409 / alreadyConfigured routes cleanly to unlock, and unlock enables sync")
    func alreadyConfiguredRoutesToUnlockThenReady() async {
        let plus = makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)
        let billing = ScriptedBilling(.success(plus))
        let coordinator = EncryptionGateCoordinator(
            fetchBilling: { try await billing.fetch() },
            hasMasterKey: { false }
        )

        await coordinator.checkInitial()
        #expect(coordinator.presentation == .setup(planName: "Plus"))

        coordinator.markAlreadyConfigured()
        #expect(coordinator.state == .unlockNeeded)
        #expect(coordinator.presentation == .unlock)
        #expect(coordinator.allowsSync == false)

        coordinator.markUnlocked()
        #expect(coordinator.state == .ready)
        #expect(coordinator.presentation == .vaults(allowsSync: true))
        #expect(coordinator.allowsSync)
    }

    @Test("offline launch with stale local master key rechecks on reconnect and catches unconfigured legacy key")
    func offlineStaleKeyRechecksWhenOnline() async {
        let billing = ScriptedBilling(.failure(ApiError.Transport(source: .Offline)))
        var clock = Date(timeIntervalSince1970: 2_000)

        let coordinator = EncryptionGateCoordinator(
            fetchBilling: { try await billing.fetch() },
            hasMasterKey: { true },
            now: { clock }
        )

        await coordinator.checkInitial()
        #expect(coordinator.state == .ready)
        #expect(coordinator.lastBilling == nil)

        // Reconnect after throttle: server reports active paid plan with unconfigured legacy key.
        billing.set(.success(makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)))
        clock = clock.addingTimeInterval(40)
        await coordinator.refreshIfNeeded()

        #expect(coordinator.state == .setupNeeded(planName: "Plus"))
        #expect(coordinator.presentation == .setup(planName: "Plus"))
        #expect(coordinator.allowsSync == false)
    }

    @Test("prepareForWebCheckout bypasses the foreground throttle for immediate return from Safari")
    func webCheckoutBypassesThrottle() async {
        let billing = ScriptedBilling(.success(makeBilling(plan: "free", status: "inactive")))
        var clock = Date(timeIntervalSince1970: 3_000)

        let coordinator = EncryptionGateCoordinator(
            fetchBilling: { try await billing.fetch() },
            hasMasterKey: { false },
            now: { clock }
        )

        await coordinator.checkInitial()
        #expect(coordinator.state == .notRequired)

        coordinator.prepareForWebCheckout()
        billing.set(.success(makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)))
        clock = clock.addingTimeInterval(5)
        await coordinator.refreshIfNeeded()

        #expect(coordinator.state == .setupNeeded(planName: "Pro"))
        #expect(coordinator.presentation == .setup(planName: "Pro"))
    }

    @Test("Settings card and banner copy reflect pending setup instead of needsPlan")
    func settingsCardAndBannerReflectPendingGate() {
        let pro = makeBilling(plan: "pro", status: "active", encryptionKeyState: .unconfigured)
        // Unattached local vault on a paid account with deferred setup must NOT show needsPlan.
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

        let setupBanner = EncryptionGateBannerCopy.forState(.setupNeeded(planName: "Pro"))
        #expect(setupBanner?.actionTitle == SettingsCopy.setUpRecoveryKey)
        #expect(EncryptionGateBannerCopy.forState(.unlockNeeded)?.actionTitle == SettingsCopy.unlockSyncAction)
        #expect(EncryptionGateBannerCopy.forState(.notRequired) == nil)
        #expect(EncryptionGateBannerCopy.forState(.ready) == nil)
    }

    @Test("StoreKitBilling notifies gateEntitlementChanged on key state or plan changes")
    func storeKitNotifiesGateListener() {
        let billing = StoreKitBilling()
        var seen: [EncryptionKeyState?] = []
        billing.gateEntitlementChanged = { seen.append($0.encryptionKeyState) }

        let paidUnconfigured = makeBilling(plan: "plus", status: "active", encryptionKeyState: .unconfigured)
        billing.accepted(paidUnconfigured)
        billing.accepted(paidUnconfigured)
        #expect(seen == [.unconfigured])

        let paidConfigured = makeBilling(plan: "plus", status: "active", encryptionKeyState: .configured)
        billing.accepted(paidConfigured)
        #expect(seen == [.unconfigured, .configured])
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
