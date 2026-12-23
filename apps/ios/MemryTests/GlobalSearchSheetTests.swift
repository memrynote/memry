import MemryCore
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import Memry

// VERIFY-4419 #2: the open search palette follows the index owner. A reindex
// finishing while the palette shows a query runs that query again, so a sync
// landing under an open palette reaches its results. This hosts the real
// palette and types through its real field.

extension KeyWindowSuites {
    @MainActor
    @Suite("Global search sheet", .serialized, .timeLimit(.minutes(1)))
    struct GlobalSearchSheetTests {
        /// Answers nothing and counts the queries it was asked.
        private final class CountedSearch: VaultSearching, @unchecked Sendable {
            let queries = Mutex(0)
            let changes = Changes()

            func search(query: String, filter: SearchFilter?, limit: UInt32) async throws -> SearchGroups {
                queries.withLock { $0 += 1 }
                changes.changed()
                return SearchGroups(notes: [], journals: [], tasks: [], inbox: [])
            }
            func semanticModelLoaded() async -> Bool { false }
            func reindex() async throws {}
            func backlinks(noteId: String, order: BacklinkOrder) async throws -> [Backlink] { [] }
            func linksTo(targetId: String, order: BacklinkOrder) async throws -> [BacklinkRow] { [] }
            func unlinkedMentions(targetId: String) async throws -> [UnlinkedMention] { [] }
        }

        private func field(in view: UIView) -> UITextField? {
            if let field = view as? UITextField { return field }
            return view.subviews.lazy.compactMap { field(in: $0) }.first
        }

        /// The real palette in a scene's window.
        private func hostSheet(
            search: CountedSearch,
            index: VaultSearchIndex,
            vault: TasksTestVault
        ) throws -> UIWindow {
            let browse = VaultBrowseViewModel(
                reader: CoreNotesReader(vault: vault.vault, executor: .shared), search: search
            )
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(
                rootView: GlobalSearchSheet(
                    browse: browse,
                    openNote: { _ in },
                    openTask: { _ in },
                    openInboxItem: { _ in },
                    openJournalDay: { _ in }
                )
                .environment(\.vaultSearchIndex, index)
            )
            window.makeKeyAndVisible()
            return window
        }

        @Test("a reindex under the open palette runs its query again")
        func aReindexRerunsTheSheetsQuery() async throws {
            let search = CountedSearch()
            let index = VaultSearchIndex(search: search, debounce: .zero)
            let scratch = try TasksTestVault()
            let window = try hostSheet(search: search, index: index, vault: scratch)
            defer { window.isHidden = true }

            var found: UITextField?
            try await wait { found = field(in: window); return found != nil }
            let searchField = try #require(found)
            searchField.text = "dune"
            searchField.sendActions(for: .editingChanged)
            try await wait { search.queries.withLock { $0 } >= 1 }
            #expect(search.queries.withLock { $0 } == 1, "the typed query never ran")

            index.schedule()
            await search.changes.until { search.queries.withLock { $0 } >= 2 }

            #expect(search.queries.withLock { $0 } == 2, "the reindex never reached the open palette")
        }

        @Test("the opening palette focuses its field")
        func theFieldIsFocusedOnOpen() async throws {
            let search = CountedSearch()
            let index = VaultSearchIndex(search: search, debounce: .zero)
            let scratch = try TasksTestVault()
            let window = try hostSheet(search: search, index: index, vault: scratch)
            defer { window.isHidden = true }

            try await wait { field(in: window)?.isFirstResponder == true }
            #expect(field(in: window)?.isFirstResponder == true, "the palette never focused its field")
        }
    }
}
