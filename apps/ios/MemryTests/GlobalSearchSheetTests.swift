import MemryCore
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import Memry

// VERIFY-4419 #2: the open search sheet follows the index owner. A reindex
// finishing while the sheet shows a query runs that query again, so a sync
// landing under an open sheet reaches its results. This hosts the real sheet
// and types through its real search bar.

extension KeyWindowSuites {
    @MainActor
    @Suite("Global search sheet", .serialized)
    struct GlobalSearchSheetTests {
        /// Answers nothing and counts the queries it was asked.
        private final class CountedSearch: VaultSearching, @unchecked Sendable {
            let queries = Mutex(0)

            func search(query: String, filter: SearchFilter?, limit: UInt32) async throws -> SearchGroups {
                queries.withLock { $0 += 1 }
                return SearchGroups(notes: [], journals: [], tasks: [], inbox: [])
            }
            func semanticModelLoaded() async -> Bool { false }
            func reindex() async throws {}
            func backlinks(noteId: String, order: BacklinkOrder) async throws -> [Backlink] { [] }
            func linksTo(targetId: String, order: BacklinkOrder) async throws -> [BacklinkRow] { [] }
            func unlinkedMentions(targetId: String) async throws -> [UnlinkedMention] { [] }
        }

        private func searchBar(in view: UIView) -> UISearchBar? {
            if let bar = view as? UISearchBar { return bar }
            return view.subviews.lazy.compactMap { searchBar(in: $0) }.first
        }

        /// The real sheet in a scene's window: a bare `UIWindow(frame:)`
        /// draws no navigation bar.
        private func hostSheet(search: CountedSearch, index: VaultSearchIndex, vault: TasksTestVault) throws -> UIWindow {
            let browse = VaultBrowseViewModel(
                reader: CoreNotesReader(vault: vault.vault, executor: .shared), search: search
            )
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(
                rootView: GlobalSearchSheet(
                    presentation: .sheet, browse: browse, openNote: { _ in }, openTask: { _ in }, openInboxItem: { _ in }, openJournalDay: { _ in }
                )
                .environment(\.vaultSearchIndex, index)
            )
            window.makeKeyAndVisible()
            return window
        }

        @Test("a reindex under the open sheet runs its query again")
        func aReindexRerunsTheSheetsQuery() async throws {
            let search = CountedSearch()
            let index = VaultSearchIndex(search: search, debounce: .zero)
            let scratch = try TasksTestVault()
            let window = try hostSheet(search: search, index: index, vault: scratch)
            defer { window.isHidden = true }

            var bar: UISearchBar?
            try await wait { bar = searchBar(in: window); return bar != nil }
            let field = try #require(bar)
            field.text = "dune"
            field.delegate?.searchBar?(field, textDidChange: "dune")
            try await wait { search.queries.withLock { $0 } >= 1 }
            #expect(search.queries.withLock { $0 } == 1, "the typed query never ran")

            index.schedule()
            try await wait { search.queries.withLock { $0 } >= 2 }

            #expect(search.queries.withLock { $0 } == 2, "the reindex never reached the open sheet")
        }

        /// #7288: the sheet focuses its field as it opens. That activation
        /// hid the bar on iPhone, so the field jumped up past the title.
        @Test("the opening sheet focuses its field under a visible title")
        func theFieldStaysUnderTheTitleWhenFocused() async throws {
            let search = CountedSearch()
            let index = VaultSearchIndex(search: search, debounce: .zero)
            let scratch = try TasksTestVault()
            let window = try hostSheet(search: search, index: index, vault: scratch)
            defer { window.isHidden = true }

            var field: UISearchTextField?
            try await wait { field = searchBar(in: window)?.searchTextField; return field?.isFirstResponder == true }
            let focused = try #require(field)
            #expect(focused.isFirstResponder, "the sheet never focused its field")
            // Past the activation's animation.
            try await Task.sleep(for: .seconds(1))

            let title = try #require(
                labels(in: window).first { $0.text == GlobalSearchCopy.open && isShown($0) },
                "the title went away when the search activated"
            )
            let titleBottom = title.convert(title.bounds, to: window).maxY
            #expect(focused.convert(focused.bounds, to: window).minY >= titleBottom, "the field moved over the title")
        }

        private func labels(in view: UIView) -> [UILabel] {
            ((view as? UILabel).map { [$0] } ?? []) + view.subviews.flatMap { labels(in: $0) }
        }

        private func isShown(_ view: UIView) -> Bool {
            sequence(first: view, next: \.superview).allSatisfy { !$0.isHidden && $0.alpha > 0.01 }
        }
    }
}
