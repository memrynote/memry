import Foundation
import MemryCore

/// Which account card Settings shows, decided in one place.
enum AccountCardState: Equatable {
    /// No session: the free path's vault on this iPhone.
    case local
    /// Signed in on an active paid plan waiting for recovery key setup.
    case setupNeeded(email: String?, plan: String?)
    /// Signed in on an active paid plan waiting for recovery phrase or device link.
    case unlockNeeded(email: String?, plan: String?)
    /// Signed in, and this vault is the local one the account could not take.
    case needsPlan(email: String?)
    /// Signed in on a paid plan whose synced vaults are all used, and this
    /// vault is the local one the account could not take. Never "needs a
    /// plan": the user has one.
    case vaultLimit(BillingStatus)
    /// Signed in with no paid plan (or the status has not loaded yet).
    case free(email: String?)
    /// Signed in on a paid plan, whatever its status.
    case paid(BillingStatus)

    static func of(
        hasSession: Bool,
        billing: BillingStatus?,
        vaultIsUnattached: Bool,
        encryptionGate: EncryptionGateState? = nil
    ) -> AccountCardState {
        guard hasSession else { return .local }
        if case let .setupNeeded(planName) = encryptionGate {
            let resolvedPlan = planName ?? billing.flatMap { EncryptionGateState.displayPlanName($0.plan) }
            return .setupNeeded(email: billing?.email, plan: resolvedPlan)
        }
        if case .unlockNeeded = encryptionGate {
            let resolvedPlan = billing.flatMap { EncryptionGateState.displayPlanName($0.plan) }
            return .unlockNeeded(email: billing?.email, plan: resolvedPlan)
        }
        if vaultIsUnattached {
            if let billing, billing.plan != "free", !BillingFacts.isKnownUnpaid(billing) { return .vaultLimit(billing) }
            return .needsPlan(email: billing?.email)
        }
        guard let billing, billing.plan != "free" else { return .free(email: billing?.email) }
        return .paid(billing)
    }
}

/// What Plans and Account read off one billing status.
enum BillingFacts {
    static func isAppStore(_ billing: BillingStatus?) -> Bool { billing?.store == "app_store" }
    static func isWeb(_ billing: BillingStatus?) -> Bool { billing?.store == "paddle" }

    /// A web subscription that is running: the App Store must not sell a
    /// second one on top of it.
    static func hidesPurchase(_ billing: BillingStatus?) -> Bool {
        guard let billing else { return false }
        return isWeb(billing) && billing.status == "active" && billing.plan != "free"
    }

    /// Paid sync refuses this account with a 402: free, a plan that is not
    /// active, or an active one past its expiry (the server's
    /// `isPaidSyncEntitlementActive`, as desktop's `isPaidBillingStatus`
    /// mirrors it). An unknown status (`nil`) is not known to be unpaid.
    static func isKnownUnpaid(_ billing: BillingStatus?) -> Bool {
        guard let billing else { return false }
        if billing.plan == "free" || billing.status != "active" { return true }
        guard let expiry = date(billing.expiresAt) else { return false }
        return expiry <= .now
    }

    /// Desktop's "activation pending": a plan is named and it is not active.
    static func isActivationPending(_ billing: BillingStatus?) -> Bool {
        guard let billing else { return false }
        return billing.plan != "free" && billing.status == "inactive"
    }

    /// `Pro · Yearly`, or `Pro` when the cadence is unknown.
    static func planLine(_ billing: BillingStatus) -> String {
        let plan = PaidPlan(rawValue: billing.plan)?.title ?? SettingsLabels.plan(billing.plan)
        guard let cadence = BillingCopy.cadence(billing.cadence) else { return plan }
        return "\(plan) · \(cadence)"
    }

    /// The server sends seconds or milliseconds.
    static func date(_ epoch: Int64?) -> Date? {
        guard let epoch, epoch > 0 else { return nil }
        let seconds = epoch > 10_000_000_000 ? epoch / 1000 : epoch
        return Date(timeIntervalSince1970: TimeInterval(seconds))
    }
}
