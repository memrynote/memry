import Foundation
import Observation

/// A parsed `memry://` deep link that arrived before the vault shell existed
/// (sign-in, unlock, the vault list) waits here until `VaultTabsView` takes it.
@MainActor
@Observable
final class AppLinks {
    static let shared = AppLinks()
    private(set) var pending: AppLink?

    func request(_ link: AppLink) { pending = link }

    func take() -> AppLink? {
        defer { pending = nil }
        return pending
    }
}
