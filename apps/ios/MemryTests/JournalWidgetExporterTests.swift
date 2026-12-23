import Foundation
import MemryCore
import Testing

@testable import Memry

// #4927. The Journal exporter through a real vault and the real core: each
// day's streak and best are what the Journal screens show with that day as
// today, levels and previews are the Month view's, a day whose body is not on
// this device keeps that state, no read creates a day, and with the content
// switch off no byte of the app group holds the entry.

private let today = JournalTestVault.today
/// Noon of the test vault's today, where the writer runs.
private let noon = CalendarDates.start(of: today).addingTimeInterval(12 * 3600)
private let secret = "Widget secret journal: met Ana at the lake #private"

/// A locked keychain: every core handle made from it fails to open.
private final class LockedJournalKeychain: SecureStore, Sendable {
    func get(key: SecureStoreKey) throws -> Data? { throw SecureStoreError.Locked }
    func set(key: SecureStoreKey, value: Data) throws { throw SecureStoreError.Locked }
    func delete(key: SecureStoreKey) throws { throw SecureStoreError.Locked }
    func clear() throws { throw SecureStoreError.Locked }
}

@MainActor
private func write(
    _ vault: JournalTestVault,
    to group: TemporaryGroup,
    keychain: any SecureStore = TaskTestKeychain(),
    features: WidgetMeta.Features = .allOn,
    showContent: Bool = true,
    now: Date = noon
) async -> JournalSnapshot? {
    await WidgetSnapshotWriter(
        vault: vault.vault,
        secureStore: keychain,
        exporters: [WidgetMetaExporter(), JournalWidgetExporter()],
        files: group.store,
        executor: CoreExecutor(label: "journal-widget-exporter-tests"),
        device: { WidgetDeviceSettings(features: features, showContent: showContent) },
        reload: { _ in },
        now: { now }
    ).write()
    return group.store.read(JournalSnapshot.self).value
}

/// What the widget draws at `date` from the group's files.
private func page(_ group: TemporaryGroup, at date: Date = noon) -> JournalWidgetPage? {
    let entry = JournalTimeline.entry(
        file: group.store.read(JournalSnapshot.self), meta: group.store.read(WidgetMeta.self), at: date
    )
    if case let .content(page) = entry.state { return page }
    return nil
}

/// The streak the Journal screens show with `day` as today.
@MainActor
private func screenStreak(_ vault: JournalTestVault, on day: String) async -> JournalStreakRecord? {
    let store = JournalStore(
        core: vault.journal, clock: JournalClock(pinned: day), vaultId: "vault-journal-test", executor: CoreExecutor()
    )
    await store.loadStreak()
    return store.streak
}

/// Removes `date`'s body as a first sync leaves a peer's entry: the day is
/// listed, its body not here.
private func unpull(_ vault: JournalTestVault, _ date: String) throws {
    let id = try #require(try vault.journal.entryId(date: date))
    let docs = "('\(id)', 'local.\(id)')"
    try execute(
        """
        DELETE FROM yjs_updates WHERE doc_id IN \(docs);
        DELETE FROM yjs_snapshots WHERE doc_id IN \(docs);
        DELETE FROM note_bodies WHERE note_id = '\(id)';
        """,
        in: vault.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path
    )
}

@MainActor
@Suite("Journal widget exporter", .serialized)
struct JournalWidgetExporterTests {
    @Test("each day's streak and best, and every level and preview, are the Journal screens'")
    func matchesTheJournal() async throws {
        let vault = try JournalTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        for (date, text) in [
            ("2099-05-31", "Last of May."), ("2099-06-13", "Rain all day."),
            ("2099-06-14", String(repeating: "Long. ", count: 120)),
            (today, "Walked to the lake and back before breakfast."), ("2099-07-02", "Planned the trip.")
        ] {
            try vault.write(text, on: date)
        }
        let group = try TemporaryGroup()

        let file = try #require(await write(vault, to: group))

        #expect(file.days.map(\.date) == (0 ..< 7).map { CalendarDates.addDays(today, $0) })
        for day in file.days {
            let streak = try #require(await screenStreak(vault, on: day.date))
            #expect(day.streak == Int(streak.current) && day.longest == Int(streak.longest), "\(day.date)")
            #expect(day.startAt == CalendarDates.start(of: day.date))
        }
        #expect(file.days.map(\.streak) == [3, 3, 0, 0, 0, 0, 0])
        var rows: [String: JournalMonthRowModel] = [:]
        for month in 5 ... 7 {
            let record = try #require(await vault.store.loadMonth(year: 2099, month: month))
            for day in record.days where day.hasEntry {
                rows[day.date] = JournalMonthRowModel(day)
                #expect(file.entries[day.date]?.preview == day.preview)
            }
        }
        #expect(Set(file.entries.keys) == Set(rows.keys))
        #expect(rows.count == 5)
        for (date, row) in rows {
            #expect(file.entries[date]?.level == Int(row.level), "\(date)")
            #expect(file.entries[date]?.body == .present)
        }
        #expect(page(group)?.todayState == .written(preview: "Walked to the lake and back before breakfast."))
    }

    @Test("a day whose body is not on this device keeps that state and its streak")
    func notPulledDay() async throws {
        let vault = try JournalTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try vault.write("Yesterday on the laptop.", on: "2099-06-14")
        try vault.write("Desktop wrote today.", on: today)
        try unpull(vault, today)
        let group = try TemporaryGroup()

        let file = try #require(await write(vault, to: group))

        let row = try #require(await vault.store.loadMonth(year: 2099, month: 6)?.days.first { $0.date == today })
        #expect(JournalMonthRowModel(row).state == .notPulled)
        #expect(file.entries[today]?.body == .notPulled)
        #expect(file.days.first?.streak == 2)
        let shown = try #require(page(group))
        #expect(shown.todayState == .notPulled)
        #expect(shown.todayState.text == JournalCopy.notOnThisPhone)
    }

    @Test("before today's entry the widget draws the placeholder; after it, the preview; no read creates a day")
    func placeholderThenPreview() async throws {
        let vault = try JournalTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()

        _ = try #require(await write(vault, to: group))

        #expect(page(group)?.todayState == JournalTodayState.unwritten)
        #expect(page(group)?.todayState.text == JournalCopy.placeholderToday)
        for offset in -40 ... 40 {
            #expect(try vault.journal.entryId(date: CalendarDates.addDays(today, offset)) == nil)
        }

        try vault.write("First line of today.", on: today)
        _ = try #require(await write(vault, to: group))

        #expect(page(group)?.todayState == .written(preview: "First line of today."))
        #expect(page(group)?.streak == 1)
    }

    @Test("with the content switch off, no byte of the app group holds the entry")
    func contentOffWritesNoPreview() async throws {
        let vault = try JournalTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try vault.write(secret, on: today)
        try vault.write(secret + " yesterday", on: "2099-06-14")

        for showContent in [true, false] {
            let group = try TemporaryGroup()
            let file = try #require(await write(vault, to: group, showContent: showContent))
            let bytes = try group.allBytes()
            #expect((bytes.range(of: Data("Widget secret".utf8)) != nil) == showContent)
            #expect((bytes.range(of: Data(#""preview""#.utf8)) != nil) == showContent)
            #expect(file.entries.count == 2)
            if !showContent {
                #expect(file.entries.values.allSatisfy { $0.preview == nil })
                #expect(page(group)?.todayState == .written(preview: nil))
                #expect(page(group)?.todayState.text == JournalWidgetCopy.writtenToday)
            }
        }
    }

    @Test("a failed write after the content switch goes off removes journal.json; meta.json stays")
    func failedWriteAfterContentOffLeavesNoPreview() async throws {
        let vault = try JournalTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try vault.write(secret, on: today)
        let group = try TemporaryGroup()
        _ = await write(vault, to: group)
        #expect(try group.allBytes().range(of: Data("Widget secret".utf8)) != nil)

        let file = await write(vault, to: group, keychain: LockedJournalKeychain(), showContent: false)

        #expect(file == nil)
        #expect(group.store.read(WidgetMeta.self).value != nil, "meta.json holds no vault text")
        #expect(try group.allBytes().range(of: Data("Widget secret".utf8)) == nil)
    }

    @Test("with Journal off the file holds no day and the widget draws module-off")
    func journalOffWritesNoDay() async throws {
        let vault = try JournalTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        try vault.write(secret, on: today)
        let group = try TemporaryGroup()
        let off = WidgetMeta.Features(inbox: true, journal: false, tasks: true, calendar: true)

        let file = try #require(await write(vault, to: group, features: off))

        #expect(file.days.isEmpty && file.entries.isEmpty)
        #expect(try group.allBytes().range(of: Data("Widget secret".utf8)) == nil)
        let entry = JournalTimeline.entry(
            file: group.store.read(JournalSnapshot.self), meta: group.store.read(WidgetMeta.self), at: noon
        )
        guard case .moduleOff(.journal) = entry.state else {
            Issue.record("Journal off drew \(entry.state)")
            return
        }
    }
}
