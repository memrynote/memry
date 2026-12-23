import Foundation
import MemryCore

// #4930. `inbox.json`: the Inbox screen's list, read from the core in one call
// (`Inbox.list`, waiting captures newest first, snoozed ones left out) and
// laid out with the screen's own rules: its count (`InboxStore.toProcess`),
// its type filter (`InboxStore.filtered`) and its row title
// (`InboxMeta.displayTitle`). A capture whose snooze ended comes back when the
// app next runs `resurfaceDue()`, as it does on the screen.

struct InboxWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.inbox, WidgetKind.today]

    /// Row titles, with the content switch on.
    let carriesContent = true

    func build(_ context: WidgetExportContext) throws -> InboxSnapshot {
        var file = InboxSnapshot(
            vaultId: context.vault.id(), writtenAt: context.now, count: 0, typeCounts: [:], rows: [], byType: [:],
            items: [:]
        )
        // With the Inbox off the file holds no row: the widget draws module-off.
        guard context.device.features.inbox else { return file }
        let items = try context.vault.inbox(store: context.secureStore).list(includeSnoozed: false)
        let limit = InboxSnapshot.rowLimit
        var referenced: [InboxItemRecord] = Array(items.prefix(limit))
        file.count = items.count
        file.rows = referenced.map(\.id)
        for type in Set(items.map(\.itemType)) {
            let ofType = InboxStore.filtered(items, types: [type])
            file.typeCounts[type] = ofType.count
            file.byType[type] = ofType.prefix(limit).map(\.id)
            referenced += ofType.prefix(limit)
        }
        for item in referenced {
            file.items[item.id] = InboxSnapshot.Item(
                type: item.itemType,
                title: context.device.showContent ? InboxMeta.displayTitle(item) : nil,
                createdAt: Date(timeIntervalSince1970: TimeInterval(item.createdAtMs) / 1000)
            )
        }
        return file
    }
}
