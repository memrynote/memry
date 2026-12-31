import Foundation
import MemryCore

/// Membership comes from the signed-in directory. A folder alone never identifies its owner.
final class ResetVaultCopies: @unchecked Sendable {
    private let local: LocalVaultStore
    private let downloaded: @MainActor @Sendable (String) -> Bool
    private let lock = NSLock()
    private var retired = Set<String>()
    private var reset = false

    init(local: LocalVaultStore, downloaded: @escaping @MainActor @Sendable (String) -> Bool) {
        self.local = local
        self.downloaded = downloaded
    }

    var afterReset: Bool { lock.withLock { reset } }

    func isLocalOnly(_ id: String) -> Bool { lock.withLock { retired.contains(id) } }

    @MainActor
    func load(_ session: any AuthSessionProtocol) async throws -> [VaultSummary] {
        let directory = try await session.mobileVaults(history: local.membership)
        try Task.checkCancellation()
        local.membership = directory.history
        lock.withLock {
            retired = Set(directory.localOnlyIds)
            reset = directory.afterReset
        }
        var rows = directory.vaults
        for id in directory.localOnlyIds where downloaded(id) {
            let name = String(localized: "Offline") + " · " + id.prefix(8)
            rows.append(VaultSummary(id: id, name: name, encryptedName: nil, nameNonce: nil))
        }
        return rows
    }
}
