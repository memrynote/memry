import AppIntents
import Foundation
import WidgetKit

// #4930. The Inbox widget's timeline: one entry now, then a stale entry seven
// days after the app wrote the file. A pure function of the snapshot and the
// date, so a test pins both. The kind, the intent's type name, its `type`
// parameter and the filter's raw values are stored by iOS for every placed
// widget and never change.

extension WidgetKind {
    static let inbox = "memry.inbox"
}

/// The Inbox widget's configuration. `type` is an `InboxTypeFilter` raw
/// value; an unset or unknown value is every type (see
/// `QuickActionIntents.swift` for why parameters are strings).
struct InboxConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Inbox"
    static let description = IntentDescription("Choose the type of capture.")

    @Parameter(title: "Type", optionsProvider: InboxTypeOptions())
    var type: String?

    var filter: InboxTypeFilter { type.flatMap(InboxTypeFilter.init(rawValue:)) ?? .all }
}

/// The edit sheet's picker: the filters by raw value, shown by title.
struct InboxTypeOptions: DynamicOptionsProvider {
    func results() async throws -> ItemCollection<String> {
        ItemCollection {
            ItemSection(items: InboxTypeFilter.allCases.map { filter in
                IntentItem(filter.rawValue, title: LocalizedStringResource(stringLiteral: filter.title))
            })
        }
    }
}

/// What one entry draws: the captures waiting under one filter.
struct InboxPage: Equatable {
    struct Row: Equatable, Identifiable {
        let id: String
        let item: InboxSnapshot.Item
    }

    let filter: InboxTypeFilter
    /// The count the Inbox screen shows with the filter chosen.
    let waiting: Int
    /// The newest captures, newest first.
    let rows: [Row]
    let vaultId: String
    /// "Show Content in Widgets": off draws counts and type symbols only.
    let showContent: Bool

    /// Inbox Zero.
    var isEmpty: Bool { waiting < 1 }

    /// The header's title: "Inbox", or the filter's plural.
    var title: String { filter.itemType.map(InboxCopy.typePlural) ?? WidgetModule.inbox.title }
}

struct InboxEntry: TimelineEntry {
    let date: Date
    let filter: InboxTypeFilter
    let state: WidgetState<InboxPage>

    /// Above zero while captures wait.
    var relevance: TimelineEntryRelevance? {
        guard case let .content(page) = state, !page.isEmpty else { return TimelineEntryRelevance(score: 0) }
        return TimelineEntryRelevance(score: 0.5)
    }
}

enum InboxTimeline {
    static func timeline(
        _ filter: InboxTypeFilter,
        file: SnapshotRead<InboxSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> Timeline<InboxEntry> {
        let first = entry(filter, file: file, meta: meta, at: now)
        // Only a page turns stale later; the other states wait for the app.
        guard case .content = first.state, let staleAt = file.value?.staleAt else {
            return Timeline(entries: [first], policy: .never)
        }
        return Timeline(entries: [first, entry(filter, file: file, meta: meta, at: staleAt)], policy: .never)
    }

    /// The entry for `date`.
    static func entry(
        _ filter: InboxTypeFilter,
        file: SnapshotRead<InboxSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date
    ) -> InboxEntry {
        let resolved = WidgetState<InboxSnapshot>.resolve(
            file,
            meta: meta,
            module: .inbox,
            coversToday: { date < $0.staleAt },
            // Inbox Zero is content: it still links into this vault.
            isEmpty: { _ in false }
        )
        let state: WidgetState<InboxPage>
        switch resolved {
        case let .content(file):
            state = .content(InboxPage(
                filter: filter,
                waiting: file.count(filter),
                rows: file.rows(filter).compactMap { id in file.items[id].map { InboxPage.Row(id: id, item: $0) } },
                vaultId: file.vaultId,
                showContent: meta.value?.showContent ?? false
            ))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return InboxEntry(date: date, filter: filter, state: state)
    }
}
