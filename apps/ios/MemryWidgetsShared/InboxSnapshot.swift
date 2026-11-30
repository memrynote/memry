import Foundation

// #4930. `inbox.json`: the captures waiting in the Inbox, written by the app
// from the core's Inbox list (`Inbox.list`) with the Inbox screen's own count,
// type filter and row title. The widget never filters, sorts or counts
// captures: it draws these lists.
//
// A shipped format (see `WidgetSnapshotStore`): fields are added
// optional-with-default; any other change bumps `schema`.

/// The Inbox widget's `type` parameter. The raw values are stored by iOS for
/// every placed widget: they never change. Desktop's inbox widget filter
/// (`inbox-widget-filter.ts`), which leaves out video.
enum InboxTypeFilter: String, CaseIterable, Sendable {
    case all, link, note, image, voice, clip, pdf, social, reminder

    /// The capture type it keeps; nil keeps every type.
    var itemType: String? { self == .all ? nil : rawValue }

    /// The edit sheet's label: the Inbox filter menu's plural, or "All types".
    var title: String { itemType.map(InboxCopy.typePlural) ?? InboxWidgetCopy.allTypes }
}

struct InboxSnapshot: WidgetSnapshotFile, Equatable {
    static let fileName = "inbox.json"
    static let supportedSchema = 1
    /// Most rows a list carries.
    static let rowLimit = 12
    /// How long after `writtenAt` the widget shows the file; then it asks for
    /// the app.
    static let lifetime: TimeInterval = 7 * 86_400

    /// One capture a list refers to.
    struct Item: Codable, Equatable, Sendable {
        /// The capture type: `link`, `note`, `image`, `voice`, `video`, `clip`,
        /// `pdf`, `social` or `reminder`.
        var type: String
        /// The Inbox row's title. Absent with "Show Content in Widgets" off.
        var title: String?
        var createdAt: Date
    }

    var schema = InboxSnapshot.supportedSchema
    var vaultId: String
    var writtenAt: Date
    /// The number the Inbox screen shows over its list (`InboxStore.toProcess`).
    var count: Int
    /// Waiting captures per type, as the screen's type filter counts them.
    /// A type with none is absent.
    var typeCounts: [String: Int]
    /// The newest waiting captures' ids, newest first, at most `rowLimit`.
    var rows: [String]
    /// Per type, its newest waiting captures' ids, at most `rowLimit`.
    var byType: [String: [String]]
    /// Keyed by capture id: every id `rows` and `byType` name.
    var items: [String: Item]

    /// The count the screen shows with `filter` chosen.
    func count(_ filter: InboxTypeFilter) -> Int {
        filter.itemType.map { typeCounts[$0] ?? 0 } ?? count
    }

    /// The rows the screen lists first with `filter` chosen.
    func rows(_ filter: InboxTypeFilter) -> [String] {
        filter.itemType.map { byType[$0] ?? [] } ?? rows
    }

    /// When the widget stops showing the file.
    var staleAt: Date { writtenAt.addingTimeInterval(Self.lifetime) }
}
