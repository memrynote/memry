import Foundation
import MemryCore
import Observation
import SwiftUI

// Every sentence the plans sheet and the account card show, and the two
// app-wide routes into them.

enum BillingCopy {
    static let plansTitle = String(localized: "Your vault, on every device.")
    static let plansSubtitle = String(
        localized: """
            Memry stays free on this \(ThisDevice.noun). Sync is end-to-end encrypted — we never see your notes.
            """
    )
    static let monthly = String(localized: "Monthly")
    static let yearly = String(localized: "Yearly")
    static let popular = String(localized: "POPULAR")
    static let oneTime = String(localized: "One time")
    static let plusLimits = String(localized: "1 GB · 1 vault · 30-day history")
    static let proLimits = String(localized: "10 GB · 10 vaults · 1-year history")
    static let believerLimits = String(localized: "50 GB · unlimited vaults · founder supporter, for life")
    static func subscribe(_ price: String, _ period: String) -> String {
        String(localized: "Subscribe · \(price)/\(period)", comment: "Button: price per billing period")
    }
    static func buy(_ price: String) -> String { String(localized: "Buy · \(price)") }
    static func price(_ price: String, per period: String) -> String {
        String(localized: "\(price)/\(period)", comment: "A price per billing period, e.g. $4/mo")
    }
    static func yearlySaving(_ percent: Int) -> String { String(localized: "Yearly · Save \(percent)%") }
    static let month = String(localized: "mo", comment: "Abbreviation for month in a price, e.g. $4/mo")
    static let year = String(localized: "yr", comment: "Abbreviation for year in a price, e.g. $40/yr")
    static let billedByApple = String(localized: "Billed through the App Store")
    static let payOnWeb = String(localized: "Pay on memrynote.com")
    static let payOnWebDetail = String(localized: "Card or PayPal via Paddle · opens Safari")
    static let restore = String(localized: "Restore purchases")
    static let restored = String(localized: "Purchases restored.")
    static let signInToSubscribe = String(localized: "Sign in to subscribe")
    static let signInReason = String(localized: "A plan belongs to your account, so it follows you to every device.")
    static let footer = String(localized: "Cancel anytime. 14-day money-back guarantee.")
    static let terms = String(localized: "Terms", comment: "Link: terms of service")
    static let privacy = String(localized: "Privacy")
    static let paddleActive = String(localized: "You subscribe on memrynote.com")
    static let paddleActiveDetail = String(localized: "Change or cancel your plan from Manage subscription in Account.")
    static let purchasePending = String(
        localized: "Your purchase is waiting for approval. Sync turns on once it goes through."
    )
    static let thanks = String(localized: "Sync is on. Thank you for supporting Memry.")
    static let close = String(localized: "Close", comment: "Button: close the plans sheet")

    // Account card
    static let onThisDevice = String(localized: "On this \(ThisDevice.noun)")
    static let localLine = String(localized: "Free · Not signed in")
    static let localDetail = String(
        localized: "Sign in to back up your vault and keep it in step with your other devices."
    )
    static let signIn = String(localized: "Sign in")
    static let createAccount = String(localized: "Create account")
    static let freeLine = String(localized: "Free plan · Sync off")
    static let needsPlanLine = String(localized: "Sync needs a plan")
    static let needsPlanDetail = String(
        localized: "This vault stays on this \(ThisDevice.noun) until your plan has room for it."
    )
    static let unlockSync = String(localized: "Unlock sync")
    static func unlockDetail(_ price: String?) -> String {
        guard let price else { return String(localized: "Encrypted sync across all your devices.") }
        return String(localized: "Encrypted sync across all your devices, from \(price)/mo")
    }

    // Subscription group
    static let subscription = String(localized: "Subscription")
    static let plan = String(localized: "Plan", comment: "Row label: the subscription plan")
    static let renews = String(localized: "Renews")
    static let expires = String(localized: "Expires")
    static let billedThrough = String(localized: "Billed through")
    static let appStore = String(localized: "App Store")
    static let web = "memrynote.com"
    static let manage = String(localized: "Manage subscription")
    static let refresh = String(localized: "Refresh status")
    static let activationPending = String(
        localized: """
            Activation pending. The payment can take a moment to confirm. Refresh status, or email \
            support@memrynote.com.
            """
    )

    static func status(_ status: String) -> String {
        switch status {
        case "active": String(localized: "Active")
        case "past_due": String(localized: "Past due")
        case "paused": String(localized: "Paused")
        case "canceled": String(localized: "Canceled")
        case "inactive": String(localized: "Inactive")
        default: status.prefix(1).uppercased() + status.dropFirst()
        }
    }

    static func cadence(_ cadence: String?) -> String? {
        switch cadence {
        case "monthly": String(localized: "Monthly")
        case "annual": String(localized: "Yearly")
        case "lifetime": String(localized: "Lifetime")
        default: nil
        }
    }

    static let storeUnavailable = UserFacingError(
        code: "billing.storeUnavailable",
        title: String(localized: "The App Store could not be reached."),
        guidance: String(localized: "Check your connection and try again. Nothing was charged."),
        recourse: .retry, isUserVisible: true
    )
    static let signInFirst = UserFacingError(
        code: "billing.signInFirst",
        title: String(localized: "Sign in to buy a plan."),
        guidance: String(localized: "A plan belongs to your account. Nothing was charged."),
        recourse: .blocked, isUserVisible: true
    )
    static let noAccountToken = UserFacingError(
        code: "billing.noAccountToken",
        title: String(localized: "Memry could not link this purchase to your account."),
        guidance: String(
            localized: "Nothing was charged. Try again in a moment; if it keeps happening, pay on memrynote.com."
        ),
        recourse: .retryLater, isUserVisible: true
    )
    static let purchaseFailed = UserFacingError(
        code: "billing.purchaseFailed",
        title: String(localized: "The purchase did not go through."),
        guidance: String(localized: "Nothing was charged. Try again."),
        recourse: .retry, isUserVisible: true
    )
    static let notConfirmed = UserFacingError(
        code: "billing.notConfirmed",
        title: String(localized: "Your purchase went through, but Memry has not confirmed it yet."),
        guidance: String(
            localized: "You were not charged twice. Memry confirms it the next time it opens, or tap Restore purchases."
        ),
        recourse: .retryLater, isUserVisible: true
    )
    static let restoreFailed = UserFacingError(
        code: "billing.restoreFailed",
        title: String(localized: "Purchases could not be restored."),
        guidance: String(localized: "Check that you are signed in to the App Store, then try again."),
        recourse: .retry, isUserVisible: true
    )
    static let manageFailed = UserFacingError(
        code: "billing.manageFailed",
        title: String(localized: "Subscription settings could not be opened."),
        guidance: String(localized: "Open Settings › Apple Account › Subscriptions on this \(ThisDevice.noun)."),
        recourse: .retry, isUserVisible: true
    )
}

/// The app-wide way to the plans sheet. One flag, so the sheet can be asked
/// for before sign-in and appear once a signed-in vault opens.
@MainActor
@Observable
final class BillingRouter {
    static let shared = BillingRouter()
    var showsPlans = false
}

extension EnvironmentValues {
    /// Leaves the local vault for the sign-in flow. `nil` once signed in.
    @Entry var startSignIn: (@MainActor () -> Void)?
}
