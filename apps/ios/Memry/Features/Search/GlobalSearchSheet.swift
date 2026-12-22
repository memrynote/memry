import MemryCore
import SwiftUI

// One vault-wide palette for pull-down, the magnifier and ⌘K.
//
// **Where a hit opens.** A note opens on the Notes page, a task in Tasks, an
// inbox capture in Inbox and a journal hit on its day in Journal, each closing
// the sheet first, wherever those pages sit in the bar (`GlobalSearchRoutes`).

extension EnvironmentValues {
    /// Opens Quick Open. `nil` outside the vault shell.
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
    static let open = "Search"
    static let prompt = String(localized: "Quick Open")
    static let unavailable = "Search is not available"
    static let unavailableDetail = "This vault's search index could not be opened on this \(ThisDevice.noun)."
    static let stale = "Search may be out of date"
    static let retry = "Retry"
}

struct GlobalSearchSheet: View {
    let browse: VaultBrowseViewModel?
    let openNote: (String) -> Void
    let openTask: (String) -> Void
    let openInboxItem: (String) -> Void
    let openJournalDay: (String) -> Void

    @State private var model: VaultSearchViewModel?
    @State private var recents: SearchRecentsViewModel?
    @State private var opened: [NoteOpen] = []
    @State private var query = ""
    /// The palette's keyboard selection (`SearchRowKey`).
    @State private var highlighted: String?
    @FocusState private var isFocused: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.vaultSearchIndex) private var searchIndex

    var body: some View {
        SearchPaletteFrame(
            query: $query, isFocused: $isFocused, model: model,
            move: move, submit: submit, close: close
        ) { results }
        .onChange(of: query) { _, query in model?.run(query) }
        // A new list highlights its first row.
        .onChange(of: keyboardRows.map(\.key), initial: true) { _, keys in highlighted = keys.first }
        .task {
            if model == nil, let searcher = browse?.searcher {
                let created = VaultSearchViewModel(search: searcher, index: searchIndex)
                model = created
                // The search field takes text from its first layout, which can
                // come before this task: such a query reached no model (#5484).
                created.run(query)
            }
            if recents == nil, let store = browse?.recents {
                recents = SearchRecentsViewModel(store: store)
            }
            isFocused = true
            opened = await browse?.opens?.list() ?? []
            await recents?.load()
            // Until the sheet goes: a dismissed sheet's model stays alive.
            await model?.followIndex()
        }
    }

    private var results: some View {
        ScrollViewReader { proxy in
            list
                .environment(\.searchHighlight, SearchPaletteHighlight(key: highlighted))
                .onChange(of: highlighted) { _, key in
                    if let key { proxy.scrollTo(key) }
                }
        }
    }

    private enum Content {
        case recents([QuickOpenRecent])
        case hits(notes: [SearchResult], tasks: [SearchResult], inbox: [SearchResult])
        case noMatches, unavailable, searching
        case failed(UserFacingError)
    }

    // The rendered list and keyboard navigation use the same content state.
    private var content: Content {
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let items = QuickOpenRecent.merge(opened: opened, searched: recents?.items ?? [])
            return items.isEmpty && browse != nil && browse?.searcher == nil ? .unavailable : .recents(items)
        }
        guard browse?.searcher != nil else { return .unavailable }
        guard let model else { return .searching }
        switch model.phase {
        case .idle, .searching:
            return .searching
        case let .failed(error):
            return .failed(error)
        case let .results(notes):
            if notes.isEmpty && model.taskHits.isEmpty && model.inboxHits.isEmpty { return .noMatches }
            return .hits(notes: notes, tasks: model.taskHits, inbox: model.inboxHits)
        }
    }

    private var list: some View {
        List {
            if let model, model.isIndexStale {
                Section {
                    // Stacked when the line cannot hold both at large text.
                    ViewThatFits(in: .horizontal) {
                        HStack { staleNotice; Spacer(); retry(model) }
                        VStack(alignment: .leading, spacing: Tokens.Space.tight) { staleNotice; retry(model) }
                    }
                }
            }
            switch content {
            case let .hits(notes, tasks, inbox):
                ForEach(notes, id: \.id) { hit in
                    let journal = hit.kind == "journal"
                    Button { routes.open(hit, query: query) } label: {
                        SearchHitLabel(hit: hit)
                            .frame(minHeight: Tokens.Size.minimumHitArea)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(journal ? JournalCopy.openInJournal : "")
                    .accessibilityIdentifier(journal ? "search.result.journal" : "search.result.note")
                    .searchRow(SearchRowKey.of(hit))
                }
                if !tasks.isEmpty {
                    Section {
                        ForEach(tasks, id: \.id) { hit in
                            Button { routes.open(hit, query: query) } label: {
                                TaskSearchHitLabel(hit: hit)
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint(TasksCopy.openInTasks)
                            .accessibilityIdentifier("search.result.task")
                            .searchRow(SearchRowKey.of(hit))
                        }
                    } header: {
                        Text(TasksCopy.searchTasksSection)
                            .accessibilityAddTraits(.isHeader)
                    }
                }
                SearchInboxSection(hits: inbox) { routes.open($0, query: query) }
            case .noMatches:
                ContentUnavailableView.search(text: query)
                    .listRowSeparator(.hidden)
            case .unavailable:
                ContentUnavailableView(GlobalSearchCopy.unavailable, systemImage: "magnifyingglass", description: Text(GlobalSearchCopy.unavailableDetail))
                    .listRowSeparator(.hidden)
            case let .failed(error):
                ErrorNotice(error: error, code: nil)
                    .listRowSeparator(.hidden)
            case .searching:
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowSeparator(.hidden)
            case let .recents(items):
                SearchRecentsSection(items: items, clear: {
                    await recents?.clear()
                }, hasSearchHistory: !(recents?.items.isEmpty ?? true), open: routes.reopen)
            }
        }
        .listStyle(.plain)
        .accessibilityIdentifier("search.results")
    }

    /// The rows the palette's arrow keys walk, in the order the list shows
    /// them, each with what Return does.
    private var keyboardRows: [(key: String, open: () -> Void)] {
        let routes = routes
        switch content {
        case let .hits(notes, tasks, inbox):
            return (notes + tasks + inbox).map { hit in
                (SearchRowKey.of(hit), { routes.open(hit, query: query) })
            }
        case let .recents(items):
            return items.map { recent in
                (recent.id, { routes.reopen(recent) })
            }
        case .noMatches, .unavailable, .searching, .failed:
            return []
        }
    }

    private func move(_ step: Int) {
        let keys = keyboardRows.map(\.key)
        guard !keys.isEmpty else { return }
        let index = highlighted.flatMap(keys.firstIndex(of:)).map { $0 + step } ?? 0
        highlighted = keys[min(max(index, 0), keys.count - 1)]
    }

    private func submit() {
        let rows = keyboardRows
        (rows.first { $0.key == highlighted } ?? rows.first)?.open()
    }

    private func close() {
        withTransaction(\.disablesAnimations, true) { dismiss() }
    }

    private var routes: GlobalSearchRoutes {
        GlobalSearchRoutes(
            record: { [recents] hit, query in
                guard let recents else { return }
                Task { await recents.record(hit, query: query) }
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
