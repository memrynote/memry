import Foundation

// #4930. The Inbox widget's own copy, and the gallery's sample page, which
// holds no vault text.

enum InboxWidgetCopy {
    static let name = String(localized: "Inbox")
    static let description = String(localized: "The captures waiting in your Inbox.")
    /// Desktop's label for the unset filter.
    static let allTypes = String(localized: "All types")
    /// What the count stands for, under it.
    static let toProcess = String(localized: "to process", comment: "Under the number of inbox items waiting")
}

extension InboxPage {
    /// The gallery's preview and the placeholder.
    static func sample(_ filter: InboxTypeFilter, now: Date = .now) -> InboxPage {
        let seeds = [
            InboxSnapshot.Item(
                type: "link", title: String(localized: "A long read for the weekend"), createdAt: now - 12 * 60
            ),
            InboxSnapshot.Item(
                type: "voice", title: String(localized: "Idea for the garden"), createdAt: now - 2 * 3600
            ),
            InboxSnapshot.Item(
                type: "note", title: String(localized: "Gift ideas"), createdAt: now - 26 * 3600
            ),
            InboxSnapshot.Item(
                type: "image", title: String(localized: "Whiteboard sketch"), createdAt: now - 3 * 86_400
            ),
            InboxSnapshot.Item(
                type: "pdf", title: String(localized: "Lease agreement"), createdAt: now - 5 * 86_400
            )
        ]
        let rows = seeds.enumerated()
            .filter { filter.itemType == nil || $0.element.type == filter.itemType }
            .map { InboxPage.Row(id: "sample-\($0.offset)", item: $0.element) }
        return InboxPage(
            filter: filter, waiting: filter == .all ? 8 : rows.count, rows: rows, vaultId: "sample", showContent: true
        )
    }
}
