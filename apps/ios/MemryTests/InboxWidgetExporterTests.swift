import Foundation
import MemryCore
import Testing

@testable import Memry

// #4930. The Inbox exporter through a real vault and the real core: its count,
// rows and titles are what the Inbox screen shows, a type is filtered the way
// the screen's type filter does it, and with the content switch off no byte of
// the app group holds a title.

/// Seeded note titles: none may reach the app group with the content switch off.
private let secrets = (1 ... 11).map { "Widget secret note \($0)" }

/// Eleven notes and four links, one note snoozed: more than a list carries.
@MainActor
private func seed(_ vault: InboxTestVault) async throws {
    for title in secrets {
        _ = await vault.store.capture(title)
    }
    for index in 1 ... 4 {
        _ = await vault.store.capture("https://example.com/widget/\(index)")
    }
    let snoozed = try #require(vault.store.items.first { $0.itemType == "note" })
    await vault.store.snooze([snoozed.id], until: Date().addingTimeInterval(3600))
    await vault.store.refresh()
}

/// A locked keychain: every core handle made from it fails to open.
private final class LockedKeychain: SecureStore, Sendable {
    func get(key: SecureStoreKey) throws -> Data? { throw SecureStoreError.Locked }
    func set(key: SecureStoreKey, value: Data) throws { throw SecureStoreError.Locked }
    func delete(key: SecureStoreKey) throws { throw SecureStoreError.Locked }
    func clear() throws { throw SecureStoreError.Locked }
}

@MainActor
private func write(
    _ vault: InboxTestVault,
    to group: TemporaryGroup,
    keychain: any SecureStore = TaskTestKeychain(),
    features: WidgetMeta.Features = .allOn,
    showContent: Bool = true
) async -> InboxSnapshot? {
    await WidgetSnapshotWriter(
        vault: vault.vault,
        secureStore: keychain,
        exporters: [WidgetMetaExporter(), InboxWidgetExporter()],
        files: group.store,
        executor: CoreExecutor(label: "inbox-widget-exporter-tests"),
        device: { WidgetDeviceSettings(features: features, showContent: showContent) },
        reload: { _ in },
        now: { Date() }
    ).write()
    return group.store.read(InboxSnapshot.self).value
}

/// What the widget draws for `filter` from `file`, as its timeline resolves it.
private func page(_ file: InboxSnapshot, _ filter: InboxTypeFilter, showContent: Bool = true) -> InboxPage? {
    let meta = WidgetMeta(
        vaultId: file.vaultId, writtenAt: file.writtenAt, features: .allOn, calendarWeekStartsOn: 1,
        accentHex: "#6366f1", showContent: showContent
    )
    let entry = InboxTimeline.entry(filter, file: .found(file), meta: .found(meta), at: file.writtenAt)
    if case let .content(page) = entry.state { return page }
    return nil
}

@MainActor
@Suite("Inbox widget exporter")
struct InboxWidgetExporterTests {
    @Test("the count, rows and titles are the Inbox screen's")
    func matchesTheScreen() async throws {
        let vault = try InboxTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try await seed(vault)
        let group = try TemporaryGroup()

        let file = try #require(await write(vault, to: group))

        #expect(vault.store.toProcess == 14)
        #expect(file.count == vault.store.toProcess)
        let screen = vault.store.visibleItems
        #expect(file.rows == screen.prefix(InboxSnapshot.rowLimit).map(\.id))
        let shown = try #require(page(file, .all))
        #expect(shown.waiting == vault.store.toProcess)
        for row in shown.rows {
            let item = try #require(screen.first { $0.id == row.id })
            #expect(row.item.title == InboxRowText.make(item, now: Date()).title)
            #expect(row.item.type == item.itemType)
        }
    }

    @Test("a type shows what the screen's type filter shows", arguments: ["link", "note", "voice"])
    func typeMatchesTheFilter(type: String) async throws {
        let vault = try InboxTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try await seed(vault)
        let group = try TemporaryGroup()
        let file = try #require(await write(vault, to: group))
        let filter = try #require(InboxTypeFilter(rawValue: type))

        vault.store.typeFilter = [type]

        let screen = vault.store.visibleItems
        let shown = try #require(page(file, filter))
        #expect(shown.waiting == screen.count)
        #expect(shown.rows.map(\.id) == screen.prefix(InboxSnapshot.rowLimit).map(\.id))
        #expect(shown.rows.allSatisfy { $0.item.type == type })
    }

    @Test("archiving every capture leaves Inbox Zero")
    func archivedAllIsInboxZero() async throws {
        let vault = try InboxTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try await seed(vault)
        await vault.store.archive(vault.store.items.map(\.id))
        let group = try TemporaryGroup()

        let file = try #require(await write(vault, to: group))

        #expect(vault.store.items.isEmpty)
        #expect(file.count == vault.store.toProcess)
        #expect(file.rows.isEmpty)
        #expect(page(file, .all)?.isEmpty == true)
    }

    @Test("with the content switch off, no byte of the app group holds a title")
    func contentOffWritesNoTitle() async throws {
        let vault = try InboxTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try await seed(vault)

        for showContent in [true, false] {
            let group = try TemporaryGroup()
            let file = try #require(await write(vault, to: group, showContent: showContent))
            #expect(file.count == 14)
            let bytes = try group.allBytes()
            // The snoozed note is not in the file either way.
            let found = secrets.filter { bytes.range(of: Data($0.utf8)) != nil }
            #expect(found.count == (showContent ? 10 : 0), "with content \(showContent): \(found)")
            if !showContent {
                #expect(!file.items.isEmpty)
                #expect(file.items.values.allSatisfy { $0.title == nil })
            }
        }
    }

    @Test("a failed write after the content switch goes off removes inbox.json; meta.json stays")
    func failedWriteAfterContentOffLeavesNoTitle() async throws {
        let vault = try InboxTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try await seed(vault)
        let group = try TemporaryGroup()
        _ = await write(vault, to: group)
        #expect(try group.allBytes().range(of: Data(secrets[1].utf8)) != nil)

        // The switch goes off, and the next export cannot read the vault.
        let file = await write(vault, to: group, keychain: LockedKeychain(), showContent: false)

        #expect(file == nil)
        #expect(group.store.read(WidgetMeta.self).value != nil, "meta.json holds no vault text")
        let bytes = try group.allBytes()
        for secret in secrets {
            #expect(bytes.range(of: Data(secret.utf8)) == nil, "\(secret) survived the content switch")
        }
    }

    @Test("with the Inbox off the file holds no row")
    func inboxOffWritesNoRow() async throws {
        let vault = try InboxTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try await seed(vault)
        let off = WidgetMeta.Features(inbox: false, journal: true, tasks: true, calendar: true)
        let group = try TemporaryGroup()

        let file = try #require(await write(vault, to: group, features: off))

        #expect(file.count < 1)
        #expect(file.rows.isEmpty)
        #expect(file.byType.isEmpty)
        #expect(file.items.isEmpty)
        #expect(file.vaultId == "vault-inbox-test")
    }
}
