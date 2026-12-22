import Foundation
import MemryCore
import Observation
import SwiftUI

// Deferred recovery key setup on paid entitlement activation.
//
// Free signed-in accounts keep a local-only vault with no recovery key setup
// and no sync. When a paid sync entitlement becomes active, this gate decides
// whether the account needs first-time (or legacy-key replacement) setup,
// recovery/linking unlock, or is ready to sync.
//
// Legacy free accounts holding an unused `kdf_salt` (zero synced cloud data)
// report `encryptionKeyState == .unconfigured`. Even if this device still holds
// a stale `.masterKey` in its keychain from an older signup, the gate stays in
// `.setupNeeded` with sync blocked until a fresh 24-word recovery key is
// confirmed and replaces the old key on both server and keychain.

/// Whether a registered account requires E2EE recovery key setup or unlock
/// before cloud sync may run.
enum EncryptionGateState: Equatable, Sendable {
    /// Signed-in free account (or inactive/expired paid plan): local vault only,
    /// no recovery key setup or sync required.
    case notRequired
    /// Active paid plan AND server reports `encryptionKeyState == .unconfigured`.
    /// Covers brand-new paid users and legacy free users with an unused key.
    case setupNeeded(planName: String?)
    /// Active paid plan AND server reports `encryptionKeyState == .configured`
    /// (or `nil` from an older server) AND local keychain holds no `.masterKey`.
    case unlockNeeded
    /// Active paid plan AND encryption configured AND local `.masterKey` present,
    /// or offline on cold launch with a local `.masterKey` already present.
    case ready

    /// Whether cloud sync (vault registry calls, vault attachment, sync filler)
    /// is allowed in this state.
    var allowsSync: Bool {
        self == .ready
    }

    /// Whether an active paid plan is waiting on recovery key setup or unlock.
    var isPending: Bool {
        switch self {
        case .setupNeeded, .unlockNeeded: true
        case .notRequired, .ready: false
        }
    }

    /// Resolves the gate from server billing status and local master-key state.
    ///
    /// When `billing` is `nil` (offline or unreachable):
    /// - With a local `.masterKey`: `.ready`, preserving local-first vault access.
    /// - Without a local `.masterKey`: `.notRequired`, so free and deferred users
    ///   keep local vault access offline, sync stays blocked, and no new phrase
    ///   is ever minted offline.
    static func resolve(
        billing: BillingStatus?,
        hasMasterKey: Bool,
        now: Date = .now
    ) -> EncryptionGateState {
        guard let billing else {
            return hasMasterKey ? .ready : .notRequired
        }
        guard isPaidActive(billing, now: now) else {
            return .notRequired
        }
        if billing.encryptionKeyState == .unconfigured {
            // Checked before `hasMasterKey`: a stale local `.masterKey` from a
            // legacy free signup must never unblock sync under an unconfirmed key.
            return .setupNeeded(planName: displayPlanName(billing.plan))
        }
        return hasMasterKey ? .ready : .unlockNeeded
    }

    static func isPaidActive(_ billing: BillingStatus, now: Date = .now) -> Bool {
        guard billing.plan != "free", billing.status == "active" else { return false }
        if let expiry = BillingFacts.date(billing.expiresAt), expiry <= now { return false }
        return true
    }

    static func displayPlanName(_ plan: String) -> String? {
        guard !plan.isEmpty, plan != "free" else { return nil }
        return PaidPlan(rawValue: plan)?.title ?? SettingsLabels.plan(plan)
    }
}

/// Owns the signed-in account's encryption gate for the current app session:
/// resolves billing + key state, throttles foreground re-checks, tracks
/// session-scoped "Not now" dismissal, and handles entitlement updates.
@MainActor
@Observable
final class EncryptionGateCoordinator {
    /// Minimum interval between automatic foreground billing refreshes.
    static let foregroundRefreshInterval: TimeInterval = 30

    enum Phase: Equatable {
        case checking
        case resolved(EncryptionGateState)
    }

    enum Presentation: Equatable {
        case checking
        case setup(planName: String?)
        case unlock
        case vaults(allowsSync: Bool)
    }

    private(set) var phase: Phase = .checking
    /// Set when the user taps "Not now" on setup. Suppresses automatic
    /// re-presentation for the rest of this app session; cleared on sign-out
    /// or fresh launch.
    private(set) var setupDismissedForSession = false
    /// Set when the user explicitly opens setup or unlock from a banner or Settings.
    private(set) var userRequestedGate = false
    /// Most recent server billing snapshot read in this session.
    private(set) var lastBilling: BillingStatus?

    private let fetchBilling: @Sendable () async throws -> BillingStatus
    private let hasMasterKey: @MainActor () -> Bool
    private let now: () -> Date
    private var lastRefreshAt: Date?
    private var isRefreshing = false

    init(
        fetchBilling: @escaping @Sendable () async throws -> BillingStatus,
        hasMasterKey: @escaping @MainActor () -> Bool,
        now: @escaping () -> Date = { .now }
    ) {
        self.fetchBilling = fetchBilling
        self.hasMasterKey = hasMasterKey
        self.now = now
    }

    var state: EncryptionGateState? {
        guard case let .resolved(state) = phase else { return nil }
        return state
    }

    var allowsSync: Bool {
        state?.allowsSync ?? false
    }

    var presentation: Presentation {
        switch phase {
        case .checking:
            return .checking
        case let .resolved(gate):
            switch gate {
            case .notRequired:
                return .vaults(allowsSync: false)
            case .ready:
                return .vaults(allowsSync: true)
            case let .setupNeeded(planName):
                return (!setupDismissedForSession || userRequestedGate)
                    ? .setup(planName: planName)
                    : .vaults(allowsSync: false)
            case .unlockNeeded:
                return (!setupDismissedForSession || userRequestedGate)
                    ? .unlock
                    : .vaults(allowsSync: false)
            }
        }
    }

    /// Cold-launch / sign-in resolution. Runs once while in `.checking`.
    func checkInitial() async {
        guard phase == .checking, !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        lastRefreshAt = now()
        do {
            let billing = try await fetchBilling()
            applyBilling(billing)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.auth.error("could not check billing for encryption gate", .code(mapped.code))
            let resolved = EncryptionGateState.resolve(
                billing: nil,
                hasMasterKey: hasMasterKey(),
                now: now()
            )
            phase = .resolved(resolved)
        }
    }

    /// Foreground re-check (throttled to `foregroundRefreshInterval`) while
    /// signed in and not yet confirmed `.ready` against the server.
    func refreshIfNeeded(force: Bool = false) async {
        if phase == .checking {
            await checkInitial()
            return
        }
        if state == .ready, lastBilling != nil { return }
        if !force, let lastRefreshAt,
           now().timeIntervalSince(lastRefreshAt) < Self.foregroundRefreshInterval {
            return
        }
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        lastRefreshAt = now()
        do {
            let billing = try await fetchBilling()
            applyBilling(billing)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.auth.info("foreground encryption gate refresh did not reach server", .code(mapped.code))
        }
    }

    /// Applies a fresh `BillingStatus` from initial check, foreground refresh,
    /// StoreKit purchase/restore, or Settings account refresh.
    func applyBilling(_ billing: BillingStatus) {
        let previous = state
        lastBilling = billing
        lastRefreshAt = now()
        let resolved = EncryptionGateState.resolve(
            billing: billing,
            hasMasterKey: hasMasterKey(),
            now: now()
        )
        // A fresh upgrade from free to paid activation always prompts setup.
        if previous == .notRequired, case .setupNeeded = resolved {
            setupDismissedForSession = false
        }
        if resolved == .ready || resolved == .notRequired {
            setupDismissedForSession = false
            userRequestedGate = false
        }
        phase = .resolved(resolved)
    }

    /// User tapped "Not now": stay in local-only mode for the rest of this session.
    func dismissSetupForSession() {
        setupDismissedForSession = true
        userRequestedGate = false
    }

    /// User tapped a persistent reminder banner or Settings action.
    func requestGate() {
        guard state?.isPending == true else { return }
        userRequestedGate = true
    }

    /// User is leaving for web checkout: clear the foreground throttle so
    /// returning from Safari checks billing immediately.
    func prepareForWebCheckout() {
        lastRefreshAt = nil
    }

    /// Recovery key setup succeeded and the new `.masterKey` is in keychain.
    func markSetupCompleted() {
        if var billing = lastBilling {
            billing.encryptionKeyState = .configured
            lastBilling = billing
        }
        setupDismissedForSession = false
        userRequestedGate = false
        phase = .resolved(.ready)
    }

    /// Unlock by recovery phrase or device linking succeeded.
    func markUnlocked() {
        setupDismissedForSession = false
        userRequestedGate = false
        phase = .resolved(.ready)
    }

    /// Setup discovered that the account already has a confirmed key (via
    /// `GET /auth/key-verifier` or `409` on `POST /auth/setup`): route to unlock.
    func markAlreadyConfigured() {
        if var billing = lastBilling {
            billing.encryptionKeyState = .configured
            lastBilling = billing
        }
        setupDismissedForSession = false
        userRequestedGate = true
        phase = .resolved(.unlockNeeded)
    }
}

extension EnvironmentValues {
    /// The signed-in session's encryption gate coordinator. `nil` when signed out.
    @Entry var encryptionGate: EncryptionGateCoordinator?
}
