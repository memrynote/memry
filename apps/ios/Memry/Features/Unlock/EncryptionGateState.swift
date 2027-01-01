import Foundation
import MemryCore

// Deferred recovery key setup on paid entitlement activation.
//
// Free signed-in accounts keep a local-only vault with no recovery key setup
// and no sync. When a paid sync entitlement becomes active, this gate decides
// whether the account needs first-time (or legacy-key replacement) setup,
// recovery/linking unlock, or is ready to sync.
//
// Legacy free accounts holding an unused `kdf_salt` (zero synced cloud data)
// report `encryptionKeyState == .unconfigured`. Even if this device still holds
// a stale `.masterKey` in its keychain from an older signup, sync stays blocked
// until a fresh 24-word recovery key is confirmed or an existing confirmed key
// is verified live against `GET /auth/key-verifier`.

/// Whether a registered account requires E2EE recovery key setup or unlock
/// before cloud sync may run.
enum EncryptionGateState: Equatable, Sendable {
    /// Shared UI descriptor for pending gate states (`setupNeeded`, `unlockNeeded`).
    struct PendingActionCopy: Equatable, Sendable {
        let symbol: String
        let statusTitle: String
        let detail: String
        let actionTitle: String
        let actionIdentifier: String
        let linkFooter: String
    }

    /// Signed-in free account (or inactive/expired paid plan): local vault only,
    /// no recovery key setup or sync required.
    case notRequired
    case verificationRequired
    case recoveryRequired
    case offlineConfirmed
    /// Active paid plan AND server reports `encryptionKeyState == .unconfigured`
    /// (or an older server returns 400 / no keys configured).
    case setupNeeded(planName: String?)
    /// Active paid plan AND server has a confirmed key AND this device holds no
    /// matching `.masterKey`.
    case unlockNeeded
    /// Active paid plan AND encryption configured AND confirmed local `.masterKey`,
    /// or offline on cold launch with a confirmed local `.masterKey`.
    case ready

    /// Whether cloud sync (vault registry calls, vault attachment, sync filler)
    /// is allowed in this state.
    var allowsSync: Bool {
        self == .ready
    }

    /// Whether an active paid plan is waiting on recovery key setup or unlock.
    var isPending: Bool {
        pendingAction != nil
    }

    /// Shared copy, icon, and accessibility identifier for pending gate UI.
    var pendingAction: PendingActionCopy? {
        switch self {
        case .setupNeeded:
            PendingActionCopy(
                symbol: "key.horizontal",
                statusTitle: SettingsCopy.recoveryKeySetupNeeded,
                detail: "Sync is paused until you save your 24-word recovery key.",
                actionTitle: SettingsCopy.setUpRecoveryKey,
                actionIdentifier: "settings.account.setupRecoveryKey",
                linkFooter: SettingsCopy.linkNeedsRecoveryKey
            )
        case .unlockNeeded:
            PendingActionCopy(
                symbol: "lock.open",
                statusTitle: SettingsCopy.syncUnlockNeeded,
                detail: "Enter your recovery phrase or scan another device to turn sync on.",
                actionTitle: SettingsCopy.unlockSyncAction,
                actionIdentifier: "settings.account.unlockSyncGate",
                linkFooter: SettingsCopy.linkNeedsUnlock
            )
        case .notRequired, .verificationRequired, .recoveryRequired, .offlineConfirmed, .ready:
            nil
        }
    }

    /// Pure resolution from server billing status and local master-key state.
    ///
    /// Never returns `.ready` unless `hasMasterKey && isMasterKeyConfirmed`:
    /// - Offline (`billing == nil`) with a confirmed `.masterKey`: `.ready`.
    /// - Offline with an unconfirmed or absent `.masterKey`: `.notRequired`
    ///   (local-only with sync blocked until online verification succeeds).
    /// - Paid active with an unconfirmed `.masterKey`: `.notRequired` here so
    ///   sync stays blocked unless `EncryptionGateCoordinator` verifies it live.
    static func resolve(
        billing: BillingStatus?,
        hasMasterKey: Bool,
        isMasterKeyConfirmed: Bool,
        now: Date = .now
    ) -> EncryptionGateState {
        guard let billing else {
            return (hasMasterKey && isMasterKeyConfirmed) ? .ready : .notRequired
        }
        guard isPaidActive(billing, now: now) else {
            return .notRequired
        }
        if billing.encryptionKeyState == .unconfigured {
            return .setupNeeded(planName: displayPlanName(billing.plan))
        }
        if hasMasterKey {
            return isMasterKeyConfirmed ? .ready : .notRequired
        }
        return .unlockNeeded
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
