import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

@MainActor
@Suite("Tasks time-zone changes")
struct TasksTimeZoneChangeTests {
    @Test("same-date zone switch refreshes only the Tasks widgets and Today without a sync pass")
    func refreshesAcrossSameDateSwitch() async throws {
        let berlin = try #require(TimeZone(identifier: "Europe/Berlin"))
        let newYork = try #require(TimeZone(identifier: "America/New_York"))
        let now = try Date("2026-01-14T12:00:00Z", strategy: .iso8601)
        let stamp = try Date("2026-01-14T01:00:00Z", strategy: .iso8601)
        let day = "2026-01-14"
        #expect(TaskDates.key(now, zone: berlin) == day)
        #expect(TaskDates.key(now, zone: newYork) == day)

        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let project = try vault.project()
        _ = try vault.task("Still open", project: project, due: day)
        let done = try vault.task("Done in Berlin", project: project)
        try vault.complete(done, at: stamp, zone: berlin)
        let zone = Mutex(berlin)
        vault.store.clock = { now }
        vault.store.timeZone = { zone.withLock { $0 } }
        await vault.store.load()
        await vault.store.selectTab(.today)
        #expect(vault.store.todayProgress?.done == 1)

        let group = try TemporaryGroup()
        let keychain = TaskTestKeychain()
        let notes = try vault.vault.notesWriter(store: keychain)
        let pin = try notes.create(title: "Pinned note", folderPath: nil)
        var discoveries = 0
        var pinPublished = false
        var reloads: [String] = []
        let writer = WidgetSnapshotWriter(
            vault: vault.vault, secureStore: keychain,
            exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: vault.defaultsSuite), NotesWidgetExporter()],
            files: group.store, executor: CoreExecutor(label: "tasks-zone-test"),
            device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
            reload: { kind in
                reloads.append(kind)
                if kind == WidgetKind.note, group.store.read(NotesSnapshot.self).value?.pinned?[pin] != nil {
                    pinPublished = true
                }
            }, now: { now }, timeZone: { zone.withLock { $0 } },
            discover: {
                discoveries += 1
                return WidgetPlacements(notes: .init(notes: [pin]))
            }
        )
        await writer.write()
        await waitUntil(timeoutIterations: 1_000) { pinPublished }
        try #require(pinPublished)
        #expect(discoveries == 1)
        reloads.removeAll()

        let notesURL = group.folder.appendingPathComponent(NotesSnapshot.fileName)
        let metaURL = group.folder.appendingPathComponent(WidgetMeta.fileName)
        let originalNotes = try Data(contentsOf: notesURL)
        let originalMeta = try Data(contentsOf: metaURL)
        // A full export would pick up these unrelated changes.
        _ = try notes.create(title: "Not yet exported", folderPath: nil)
        let settings = try vault.vault.settings(store: keychain)
        try settings.set(path: "general.accentColor", json: "\"#10B981\"")
        func entry(in zone: TimeZone) -> TasksEntry {
            TasksTimeline.entry(
                .tab(.today), file: group.store.read(TasksSnapshot.self),
                meta: group.store.read(WidgetMeta.self), at: now, zone: zone
            )
        }
        if case let .content(page) = entry(in: berlin).state {
            #expect(page.list.done == [done])
        } else {
            Issue.record("Berlin export did not produce Today")
        }
        switch entry(in: newYork).state {
        case .stale: break
        default: Issue.record("New York accepted Berlin's counts for the same date")
        }

        zone.withLock { $0 = newYork }
        NotificationCenter.default.post(name: .NSSystemTimeZoneDidChange, object: nil)
        await waitUntil(timeoutIterations: 1_000) {
            vault.store.todayProgress?.done == 0 && reloads.contains(WidgetKind.taskProgress)
        }
        #expect(vault.store.todayProgress?.done == 0)
        #expect(vault.store.todayProgress?.total == 1)
        #expect(vault.store.syncPasses == 0)
        #expect(reloads.sorted() == [WidgetKind.tasks, WidgetKind.taskProgress, WidgetKind.today].sorted())
        #expect(discoveries == 1)
        #expect(try Data(contentsOf: notesURL) == originalNotes)
        #expect(try Data(contentsOf: metaURL) == originalMeta)
        if case let .content(page) = entry(in: newYork).state {
            #expect(page.list.done.isEmpty)
            #expect(page.list.total == 1)
        } else {
            Issue.record("The new-zone export did not produce Today")
        }
        #expect(try vault.tasks.get(id: done)?.completedAt == TaskDates.iso(stamp))
    }
}
