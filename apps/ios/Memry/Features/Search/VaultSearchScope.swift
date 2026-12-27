import MemryCore
import SwiftUI

/// Either a pre-opened vault search handle shared across every scope for one
/// opened vault (including `nil` when `index.db` failed to open so downstream
/// scopes do not retry it), or `.unshared` for standalone callers and tests.
enum SharedVaultSearch: Sendable {
    case unshared
    case shared(CoreVaultSearch?)

    func resolve(
        vault: Vault,
        executor: CoreExecutor,
        reindexExecutor: CoreExecutor = .background,
        semantic: SemanticSearch? = nil
    ) -> CoreVaultSearch? {
        switch self {
        case let .shared(search):
            return search
        case .unshared:
            return try? CoreVaultSearch(
                vault: vault,
                executor: executor,
                reindexExecutor: reindexExecutor,
                semantic: semantic
            )
        }
    }
}

/// Owns the single `CoreVaultSearch` handle and single `VaultBrowseViewModel`
/// for one opened `Vault`. Switching to a different `Vault` instance releases
/// the previous handle immediately so its `index.db` connections close cleanly
/// alongside `VaultLease` teardown.
@MainActor
final class VaultSearchSession {
    private struct BrowseKey: Equatable {
        let vault: ObjectIdentifier
        let hasFiller: Bool
        let hasStore: Bool
    }

    private var vaultKey: ObjectIdentifier?
    private var searchAttempted = false
    private(set) var search: CoreVaultSearch?
    private var browseKey: BrowseKey?
    private(set) var browse: VaultBrowseViewModel?
    private(set) var searchOpenAttempts = 0

    func resolve(
        vault: Vault,
        executor: CoreExecutor = .shared,
        reindexExecutor: CoreExecutor = .background,
        filler: (any VaultFilling)? = nil,
        store: (any SecureStore)? = nil,
        semantic: SemanticSearch? = nil
    ) -> (search: CoreVaultSearch?, browse: VaultBrowseViewModel) {
        let currentVaultKey = ObjectIdentifier(vault)
        if vaultKey != currentVaultKey {
            release()
            vaultKey = currentVaultKey
        }
        if !searchAttempted {
            searchAttempted = true
            searchOpenAttempts += 1
            search = try? CoreVaultSearch(
                vault: vault,
                executor: executor,
                reindexExecutor: reindexExecutor,
                semantic: semantic
            )
        }
        let nextBrowseKey = BrowseKey(
            vault: currentVaultKey,
            hasFiller: filler != nil,
            hasStore: store != nil
        )
        if let existing = browse, browseKey == nextBrowseKey {
            return (search, existing)
        }
        browse?.linkIndexStore.clear()
        let created = VaultBrowseViewModel(
            vault: vault,
            executor: executor,
            filler: filler,
            store: store,
            semantic: semantic,
            sharedSearch: .shared(search)
        )
        browse = created
        browseKey = nextBrowseKey
        return (search, created)
    }

    func release() {
        browse?.linkIndexStore.clear()
        browse = nil
        browseKey = nil
        search = nil
        vaultKey = nil
        searchAttempted = false
    }
}

/// Builds one `CoreVaultSearch` and one `VaultBrowseViewModel` per opened
/// vault and injects them into Tasks, Settings, Journal and Notes.
struct VaultSearchScope<Content: View>: View {
    let vault: Vault
    let filler: (any VaultFilling)?
    let secureStore: (any SecureStore)?
    @ViewBuilder let content: (CoreVaultSearch?, VaultBrowseViewModel) -> Content

    @State private var session = VaultSearchSession()
    @Environment(\.semanticSearch) private var semanticSearch
    @Environment(\.firstSyncLanded) private var firstSyncLanded

    var body: some View {
        let resolved = session.resolve(
            vault: vault,
            executor: .shared,
            reindexExecutor: .background,
            filler: filler,
            store: secureStore,
            semantic: semanticSearch as? SemanticSearch
        )
        content(resolved.search, resolved.browse)
            .onReceive(NotificationCenter.default.publisher(for: NoteReadViewModel.vaultChanged)) { _ in
                resolved.browse.linkIndexStore.invalidate()
            }
            .onReceive(NotificationCenter.default.publisher(for: NoteReadViewModel.titleSaved)) { _ in
                resolved.browse.linkIndexStore.invalidate()
            }
            .onChange(of: firstSyncLanded) {
                resolved.browse.linkIndexStore.invalidate()
            }
    }
}
