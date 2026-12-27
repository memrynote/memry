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

        /// Returns scripted groups per query to exercise 200-hit LazyVStack
        /// rendering and small -> large -> small height transitions.
        private final class ScriptedSearch: VaultSearching, @unchecked Sendable {
            let queries = Mutex(0)
            let responder: @Sendable (String) -> SearchGroups

            init(_ responder: @escaping @Sendable (String) -> SearchGroups) {
                self.responder = responder
            }

            func search(query: String, filter: SearchFilter?, limit: UInt32) async throws -> SearchGroups {
                queries.withLock { $0 += 1 }
                return responder(query)
            }
            func semanticModelLoaded() async -> Bool { false }
            func reindex() async throws {}
            func backlinks(noteId: String, order: BacklinkOrder) async throws -> [Backlink] { [] }
            func linksTo(targetId: String, order: BacklinkOrder) async throws -> [BacklinkRow] { [] }
            func unlinkedMentions(targetId: String) async throws -> [UnlinkedMention] { [] }
        }

        private static func makeHits(kind: String, count: Int, prefix: String) -> [SearchResult] {
            (0 ..< count).map { idx in
                SearchResult(
                    id: "\(kind)-\(idx)",
                    title: "\(prefix) \(kind) result \(idx)",
                    kind: kind,
                    journalDate: kind == "journal" ? "2026-01-14" : nil,
                    emoji: kind == "note" ? "📝" : nil,
                    iconColor: nil,
                    folderPath: kind == "note" ? "Folder/Sub" : nil,
                    score: Double(count - idx),
                    snippet: [
                        SnippetSegment(text: "Matched ", highlighted: false),
                        SnippetSegment(text: prefix, highlighted: true),
                        SnippetSegment(text: " inside item \(idx)", highlighted: false)
                    ],
                    matchKind: .body,
                    matchedName: nil
                )
            }
        }

        @Test("200 hits render lazily and palette height expands cleanly after a small result set")
        func twoHundredHitsRenderLazilyAndExpandHeight() async throws {
            let smallGroups = SearchGroups(
                notes: Self.makeHits(kind: "note", count: 2, prefix: "tiny"),
                journals: [], tasks: [], inbox: []
            )
            let largeGroups = SearchGroups(
                notes: Self.makeHits(kind: "note", count: 50, prefix: "bulk"),
                journals: Self.makeHits(kind: "journal", count: 50, prefix: "bulk"),
                tasks: Self.makeHits(kind: "task", count: 50, prefix: "bulk"),
                inbox: Self.makeHits(kind: "inbox", count: 50, prefix: "bulk")
            )
            let search = ScriptedSearch { query in
                if query == "tiny" { return smallGroups }
                if query == "bulk" { return largeGroups }
                return SearchGroups(notes: [], journals: [], tasks: [], inbox: [])
            }
            let index = VaultSearchIndex(search: search, debounce: .zero)
            let scratch = try TasksTestVault()
            let browse = VaultBrowseViewModel(
                reader: CoreNotesReader(vault: scratch.vault, executor: .shared), search: search
            )
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(
                rootView: GlobalSearchSheet(
                    browse: browse,
                    openNote: { _ in }, openTask: { _ in }, openInboxItem: { _ in }, openJournalDay: { _ in }
                )
                .environment(\.vaultSearchIndex, index)
            )
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            func resultsScrollView(in view: UIView) -> UIScrollView? {
                if view is UITextField { return nil }
                if let sv = view as? UIScrollView { return sv }
                return view.subviews.lazy.compactMap { resultsScrollView(in: $0) }.first
            }

            var found: UITextField?
            try await wait { found = field(in: window); return found != nil }
            let searchField = try #require(found)

            // 1. Small result set (2 hits) clamps scroll view to a compact height.
            searchField.text = "tiny"
            searchField.sendActions(for: .editingChanged)
            try await wait { search.queries.withLock { $0 } >= 1 }
            try await wait {
                let h = resultsScrollView(in: window)?.frame.height ?? 0
                return h > 80 && h < 300
            }
            let smallHeight = resultsScrollView(in: window)?.frame.height ?? 0
            #expect(smallHeight > 80 && smallHeight < 300, "small result set height was \(smallHeight)")

            // 2. Switching to 200 hits must expand past the previous small clamp.
            searchField.text = "bulk"
            searchField.sendActions(for: .editingChanged)
            try await wait { search.queries.withLock { $0 } >= 2 }
            try await wait { (resultsScrollView(in: window)?.frame.height ?? 0) > smallHeight + 100 }
            let largeHeight = resultsScrollView(in: window)?.frame.height ?? 0
            #expect(largeHeight > smallHeight + 100, "200-hit list stayed clamped at \(largeHeight) vs \(smallHeight)")

            // 3. Switching back to 2 hits shrinks the palette cleanly again.
            searchField.text = "tiny"
            searchField.sendActions(for: .editingChanged)
            try await wait { search.queries.withLock { $0 } >= 3 }
            try await wait {
                let h = resultsScrollView(in: window)?.frame.height ?? 0
                return h > 80 && h < 300
            }
            let shrunkHeight = resultsScrollView(in: window)?.frame.height ?? 0
            #expect(shrunkHeight > 80 && shrunkHeight < 300, "shrunk height was \(shrunkHeight)")

            // 4. Transitioning to an empty result set still measures cleanly.
            searchField.text = "none"
            searchField.sendActions(for: .editingChanged)
            try await wait { search.queries.withLock { $0 } >= 4 }
            try await wait {
                let h = resultsScrollView(in: window)?.frame.height ?? 0
                return h > 40 && h < 220
            }
            let emptyHeight = resultsScrollView(in: window)?.frame.height ?? 0
            #expect(emptyHeight > 40 && emptyHeight < 220, "empty result height was \(emptyHeight)")
        }
    }
}
