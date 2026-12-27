import MemryCore
import SwiftUI

// The vault-wide search, Quick Open: behind the magnifier every root screen
// carries in the same top trailing slot, and a pull down past the top of a
// main list (`pullToQuickOpen`). One palette over the whole shell at every
// width, so a query reads the same whichever page it started on. With the
// field empty it lists the notes and days this device opened.
//
// **Where a hit opens.** A note opens on the Notes page, a task in Tasks, an
// inbox capture in Inbox and a journal hit on its day in Journal, each closing
// the palette first, wherever those pages sit in the bar (`GlobalSearchRoutes`).

extension EnvironmentValues {
    /// Opens Quick Open, the vault-wide search palette. `nil` outside the vault shell.
    @Entry var openGlobalSearch: (@MainActor () -> Void)?
    /// The opened vault's browse surface (reader, writers, search), set by
    /// the settings scope that builds it.
    @Entry var vaultBrowse: VaultBrowseViewModel?
}

/// The magnifier a root screen puts in its top trailing slot.
struct GlobalSearchToolbarItem: ToolbarContent {
    @Environment(\.openGlobalSearch) private var openGlobalSearch

    var body: some ToolbarContent {
        if let openGlobalSearch {
            ToolbarItem(placement: .topBarTrailing) {
                Button(GlobalSearchCopy.open, systemImage: "magnifyingglass") { openGlobalSearch() }
                    .accessibilityIdentifier("search.open")
            }
        }
    }
}

enum GlobalSearchCopy {
    static let open = String(localized: "Search")
    static let prompt = String(localized: "Quick Open")
    static let unavailable = String(localized: "Search is not available")
    static let unavailableDetail = String(
        localized: "This vault's search index could not be opened on this \(ThisDevice.noun)."
    )
    static let stale = String(localized: "Search may be out of date")
    static let retry = String(localized: "Retry")
}

struct GlobalSearchSheet: View {
    let browse: VaultBrowseViewModel?
    let openNote: (String) -> Void
    let openTask: (String) -> Void
    let openInboxItem: (String) -> Void
    let openJournalDay: (String) -> Void

    @State private var model: VaultSearchViewModel?
    @State private var opened: RecentNotesViewModel?
    @State private var query = ""
    /// The palette's keyboard selection (`SearchRowKey`).
    @State private var highlighted: String?
    @State private var contentHeight: CGFloat = .infinity
    @FocusState private var isFocused: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.vaultSearchIndex) private var searchIndex

    var body: some View {
        let currentRows = rows
        let rowIds = currentRows.map(\.id)
        let terms = QuickOpenRow.queryTerms(for: query)
        SearchPaletteFrame(
            query: $query, isFocused: $isFocused, model: model, opened: opened,
            move: move, submit: submit, close: close
        ) { results(rows: currentRows, queryTerms: terms) }
        .onChange(of: query) { _, query in
            highlighted = nil
            model?.run(query)
        }
        .onChange(of: rowIds) {
            highlighted = nil
            // Allow the palette's LazyVStack to expand cleanly when a new
            // result set has more rows than the previous clamped height.
            contentHeight = .infinity
        }
        .task {
            if model == nil, let searcher = browse?.searcher {
                model = VaultSearchViewModel(search: searcher, index: searchIndex)
            }
            if opened == nil, let opens = browse?.opens {
                opened = RecentNotesViewModel(opens: opens, searches: browse?.recents)
            }
            isFocused = true
            await opened?.load()
            // Until the sheet goes: a dismissed sheet's model stays alive.
            await model?.followIndex()
        }
    }

    @ViewBuilder private func results(rows currentRows: [Row], queryTerms: [String]) -> some View {
        if browse != nil, model == nil, browse?.searcher == nil {
            ContentUnavailableView(GlobalSearchCopy.unavailable, systemImage: "magnifyingglass", description: Text(GlobalSearchCopy.unavailableDetail))
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        if let model, model.isIndexStale {
                            ViewThatFits(in: .horizontal) {
                                HStack { staleNotice; Spacer(); retry(model) }
                                VStack(alignment: .leading) { staleNotice; retry(model) }
                            }
                            .padding()
                        }
                        list(rows: currentRows, queryTerms: queryTerms)
                    }
                    .padding(.vertical, Tokens.Space.small)
                    .frame(maxWidth: .infinity)
                    .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { contentHeight = $0 }
                }
                .frame(maxHeight: contentHeight)
                .scrollBounceBehavior(.basedOnSize)
                .accessibilityIdentifier("search.results")
                .onChange(of: highlighted) { _, key in
                    if let key { proxy.scrollTo(key) }
                }
            }
        }
    }

    @ViewBuilder private func list(rows currentRows: [Row], queryTerms: [String]) -> some View {
        switch model?.phase {
        case .results where currentRows.isEmpty:
            VStack(spacing: Tokens.Space.tight) {
                Text("No results for “\(query)”")
                    .font(.headline)
                    .lineLimit(2)
                Text("Check the spelling or try another word.")
                    .font(.subheadline)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            .multilineTextAlignment(.center)
            .padding(Tokens.Space.inset)
        case let .failed(error):
            ErrorNotice(error: error, code: nil)
        case .searching:
            ProgressView()
        default:
            ForEach(currentRows) { row in
                let selected = highlighted == row.id
                Button(action: row.open) {
                    QuickOpenRow(hit: row.hit, query: query, queryTerms: queryTerms, stamp: row.stamp)
                        .background {
                            if selected { SelectedRowFill() }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier(row.stamp == nil
                    ? "search.result.\(row.hit.kind)" : "quickOpen.recent.\(row.hit.kind)")
                .id(row.id)
            }
        }
    }

    private struct Row: Identifiable {
        let hit: SearchResult
        let stamp: Int64?
        let open: () -> Void
        var id: String { SearchRowKey.of(hit) }
    }

    private var rows: [Row] {
        let routes = routes
        switch model?.phase {
        case let .results(hits):
            return (hits + (model?.taskHits ?? []) + (model?.inboxHits ?? [])).map { hit in
                Row(hit: hit, stamp: nil) { routes.open(hit, query: query) }
            }
        case .idle, .none:
            return (opened?.items ?? []).map { item in
                Row(hit: item.result, stamp: item.stamp) { routes.open(item) }
            }
        case .searching, .failed:
            return []
        }
    }

    private func move(_ step: Int) {
        let keys = rows.map(\.id)
        guard !keys.isEmpty else { return }
        let index = highlighted.flatMap(keys.firstIndex(of:)).map { $0 + step } ?? 0
        highlighted = keys[min(max(index, 0), keys.count - 1)]
    }

    private func submit() {
        let current = rows
        (current.first { $0.id == highlighted } ?? current.first)?.open()
    }

    /// The palette comes and goes in place, as on desktop.
    private func close() {
        withTransaction(\.disablesAnimations, true) { dismiss() }
    }

    private var routes: GlobalSearchRoutes {
        GlobalSearchRoutes(
            record: { [opened] hit, query in
                guard let opened else { return }
                Task { await opened.recordSearch(hit, query: query) }
            },
            finds: .shared,
            dismiss: close,
            openNote: openNote,
            openTask: openTask,
            openInboxItem: openInboxItem,
            openJournalDay: openJournalDay
        )
    }

    private var staleNotice: some View {
        Text(GlobalSearchCopy.stale)
            .foregroundStyle(Tokens.Text.secondary.color)
    }

    private func retry(_ model: VaultSearchViewModel) -> some View {
        Button(GlobalSearchCopy.retry) { Task { await model.retryIndex() } }
            .accessibilityIdentifier("search.stale.retry")
    }
}
