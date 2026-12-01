import Foundation
import Observation

/// A parsed `memry://` deep link that arrived before the vault shell existed
/// (sign-in, unlock, the vault list) waits here until `VaultTabsView` takes it.
@MainActor
@Observable
final class AppLinks {
    static let shared = AppLinks()
    private(set) var pending: AppLink?

    /// Where every `memry://` URL enters the app: `onOpenURL` and a control's
    /// `OpenQuickActionIntent` (#4937).
    static func open(_ url: URL) {
        DeepLinkTelemetry.opened(url)
        if let link = AppLink(url: url) { shared.request(link) }
    }

    func request(_ link: AppLink) { pending = link }

    func take() -> AppLink? {
        defer { pending = nil }
        return pending
    }
}
