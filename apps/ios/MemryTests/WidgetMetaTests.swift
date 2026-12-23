import Foundation
import MemryCore
import Testing
import WidgetKit

@testable import Memry

// #4922. `meta.json` from a real vault, the content switch, the state every
// data widget resolves first, and Quick Actions following the module switches.

@MainActor
private struct OpenedVault {
    let vault: Vault
    let keychain = TaskTestKeychain()
    let directory: URL
}

@MainActor
private func openVault(_ id: String = "vault-meta-test") throws -> OpenedVault {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("widget-meta-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    return OpenedVault(vault: try Vault.open(vaultId: id, directory: directory.path), directory: directory)
}

@MainActor
private final class Reloads {
    var kinds: [String] = []
}

@MainActor
private func productionWriter(
    _ vault: Vault, _ keychain: TaskTestKeychain, group: TemporaryGroup, device: WidgetDeviceSettings
) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: vault, secureStore: keychain, exporters: WidgetSnapshotWriter.exporters, files: group.store,
        executor: CoreExecutor(label: "widget-meta-tests"), device: { device }, reload: { _ in }
    )
}

@MainActor
@Suite("Widget meta and states")
struct WidgetMetaTests {
    @Test("meta.json holds the vault's id, accent and week start, and this device's switches")
    func metaMirrorsTheSettings() async throws {
        let opened = try openVault()
        let (vault, keychain, directory) = (opened.vault, opened.keychain, opened.directory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let settings = try vault.settings(store: keychain)
        try settings.set(path: "general.accentColor", json: "\"#10B981\"")
        try settings.set(path: "calendar.weekStartDay", json: "\"sunday\"")
        let group = try TemporaryGroup()
        let features = WidgetMeta.Features(inbox: true, journal: false, tasks: false, calendar: true)
        let writer = productionWriter(
            vault, keychain, group: group, device: WidgetDeviceSettings(features: features, showContent: false)
        )

        await writer.write()

        let meta = try #require(group.store.read(WidgetMeta.self).value)
        #expect(meta.vaultId == "vault-meta-test")
        #expect(meta.accentHex == "#10b981")
        #expect(meta.calendarWeekStartsOn == 0)
        #expect(meta.features == features)
        #expect(meta.showContent == false)
    }

    @Test("an unset accent and week start mirror the app's defaults")
    func metaDefaults() async throws {
        let opened = try openVault()
        let (vault, keychain, directory) = (opened.vault, opened.keychain, opened.directory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let group = try TemporaryGroup()
        let writer = productionWriter(
            vault, keychain, group: group, device: WidgetDeviceSettings(features: .allOn, showContent: true)
        )

        await writer.write()

        let meta = try #require(group.store.read(WidgetMeta.self).value)
        #expect(meta.accentHex == AccentColor.defaultHex)
        #expect(meta.calendarWeekStartsOn == 1)
    }

    @Test("with content off, no title or text of the vault is anywhere in the app group")
    func contentOffWritesNoText() async throws {
        let opened = try openVault()
        let (vault, keychain, directory) = (opened.vault, opened.keychain, opened.directory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let notes = try vault.notesWriter(store: keychain)
        let title = "Zebra quarterly secret"
        let id = try notes.create(title: title, folderPath: nil)
        let edit = BlockEdit.insertParagraph(
            afterBlockId: nil, text: "Okapi body excerpt", newBlockId: UUID().uuidString.lowercased()
        )
        _ = try notes.editBlock(noteId: id, edit: edit)
        let group = try TemporaryGroup()
        let writer = productionWriter(
            vault, keychain, group: group, device: WidgetDeviceSettings(features: .allOn, showContent: false)
        )

        await writer.write()

        let bytes = try group.allBytes()
        #expect(!bytes.isEmpty, "the writer wrote nothing, so this proves nothing")
        #expect(bytes.range(of: Data("Zebra".utf8)) == nil)
        #expect(bytes.range(of: Data("Okapi".utf8)) == nil)
    }

    /// The content switch's `.onChange` asks the open vault's writer for a
    /// write (`WidgetSnapshotScope`). That write runs at once, not after the
    /// sync debounce, reads the switch as it is now, and reloads only the
    /// affected kinds from meta.json and notes.json.
    @Test("turning content off rewrites meta.json at once and reloads only the affected kinds")
    func contentOffRewritesMetaAtOnce() async throws {
        let opened = try openVault()
        let (vault, keychain, directory) = (opened.vault, opened.keychain, opened.directory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let defaults = try #require(UserDefaults(suiteName: "widget-content-switch-\(UUID().uuidString)"))
        let local = LocalSettings(defaults: defaults)
        let group = try TemporaryGroup()
        let reloads = Reloads()
        let writer = WidgetSnapshotWriter(
            vault: vault, secureStore: keychain, exporters: WidgetSnapshotWriter.exporters, files: group.store,
            executor: CoreExecutor(label: "widget-meta-tests"), device: { .current(local) },
            reload: { reloads.kinds.append($0) },
            sleep: { _ in Issue.record("the write waited for the sync debounce") }
        )
        await writer.write()
        #expect(group.store.read(WidgetMeta.self).value?.showContent == true)
        reloads.kinds = []

        local.widgetContent = false
        await writer.request().value

        #expect(group.store.read(WidgetMeta.self).value?.showContent == false)
        let affected = WidgetMetaExporter().kinds + [WidgetKind.note, WidgetKind.notes]
        #expect(reloads.kinds == affected.sorted())
    }

    /// Every data widget reads meta.json first, so a meta write (module or
    /// content switch) reloads every kind any exporter serves.
    @Test("a meta write reloads every registered widget kind")
    func metaKindsCoverEveryExporter() {
        let meta = Set(WidgetMetaExporter().kinds)
        for exporter in WidgetSnapshotWriter.exporters {
            #expect(Set(exporter.kinds).isSubset(of: meta), "\(type(of: exporter)) kinds missing from meta")
        }
    }

    /// An empty Inbox writes the same `inbox.json` with the module on or off,
    /// so only `meta.json` changes: its reload has to reach the Inbox widget.
    @Test("turning Inbox off on an empty Inbox reloads the Inbox widget")
    func inboxOffReloadsInbox() async throws {
        let opened = try openVault()
        let (vault, keychain, directory) = (opened.vault, opened.keychain, opened.directory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let defaults = try #require(UserDefaults(suiteName: "widget-inbox-switch-\(UUID().uuidString)"))
        let local = LocalSettings(defaults: defaults)
        let group = try TemporaryGroup()
        let reloads = Reloads()
        let writer = WidgetSnapshotWriter(
            vault: vault, secureStore: keychain, exporters: WidgetSnapshotWriter.exporters, files: group.store,
            executor: CoreExecutor(label: "widget-meta-tests"), device: { .current(local) },
            reload: { reloads.kinds.append($0) }
        )
        await writer.write()
        reloads.kinds = []

        local.set(.inbox, on: false)
        await writer.request().value

        #expect(group.store.read(WidgetMeta.self).value?.features.inbox == false)
        #expect(reloads.kinds.contains(WidgetKind.inbox))
    }

    @Test("the device settings mirror LocalSettings, the content switch on by default")
    func deviceSettings() throws {
        let defaults = try #require(UserDefaults(suiteName: "widget-device-\(UUID().uuidString)"))
        let local = LocalSettings(defaults: defaults)
        #expect(WidgetDeviceSettings.current(local) == WidgetDeviceSettings(features: .allOn, showContent: true))

        local.widgetContent = false
        local.set(.tasks, on: false)

        let reopened = LocalSettings(defaults: defaults)
        #expect(defaults.object(forKey: "settings.widgets.showContent") as? Bool == false)
        let expected = WidgetMeta.Features(inbox: true, journal: true, tasks: false, calendar: true)
        #expect(WidgetDeviceSettings.current(reopened) == WidgetDeviceSettings(features: expected, showContent: false))
    }

    @Test("the fixture argument turns the named switches off and the rest back on")
    func fixtureSwitches() throws {
        let defaults = try #require(UserDefaults(suiteName: "widget-fixture-switches-\(UUID().uuidString)"))
        let local = LocalSettings(defaults: defaults)
        defaults.set("tasks content", forKey: WidgetFixture.offKey)
        WidgetFixture.applySwitches(defaults: defaults, local: local)
        #expect(!local.isOn(.tasks) && local.isOn(.inbox) && !local.widgetContent)

        defaults.removeObject(forKey: WidgetFixture.offKey)
        WidgetFixture.applySwitches(defaults: defaults, local: local)
        #expect(local.isOn(.tasks) && local.widgetContent)
    }

    // MARK: States

    private struct DayFile: WidgetSnapshotFile {
        static let fileName = "days.json"
        static let supportedSchema = 1
        var schema = 1
        var vaultId: String
        var writtenAt: Date
        var days: [String: Int]
    }

    private func resolve(
        _ file: SnapshotRead<DayFile>, meta: SnapshotRead<WidgetMeta> = .found(sampleMeta())
    ) -> WidgetState<DayFile> {
        .resolve(file, meta: meta, module: .tasks, coversToday: { $0.days["2027-01-15"] != nil },
                 isEmpty: { $0.days["2027-01-15"] == 0 })
    }

    private func day(_ days: [String: Int], vault: String = "vault-1") -> SnapshotRead<DayFile> {
        .found(DayFile(vaultId: vault, writtenAt: .now, days: days))
    }

    @Test("a widget resolves no snapshot, module off, stale, empty and content in that order")
    func states() {
        #expect(resolve(day(["2027-01-15": 3]), meta: .missing).message == .openMemry)
        #expect(resolve(day(["2027-01-15": 3]), meta: .incompatible).message == .openMemry)
        let tasksOff = sampleMeta(
            features: WidgetMeta.Features(inbox: true, journal: true, tasks: false, calendar: true)
        )
        #expect(resolve(day(["2027-01-15": 3]), meta: .found(tasksOff)).message == .moduleOff(.tasks))
        #expect(resolve(.missing).message == .openMemry)
        #expect(resolve(.unreadable).message == .openMemry)
        #expect(resolve(.incompatible).message == .openMemry)
        #expect(resolve(day(["2027-01-15": 3], vault: "other")).message == .openMemry)
        #expect(resolve(day(["2027-01-14": 3])).message == .update)
        guard case .empty = resolve(day(["2027-01-15": 0])) else {
            Issue.record("an empty today did not resolve as empty")
            return
        }
        guard case let .content(file) = resolve(day(["2027-01-15": 3])) else {
            Issue.record("today's answer did not resolve as content")
            return
        }
        #expect(file.days["2027-01-15"] == 3)
    }

    @Test("schema 99 on disk draws Open Memry")
    func incompatibleFileDrawsOpenMemry() throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())
        let text = try String(contentsOf: group.metaURL, encoding: .utf8)
        try Data(text.replacingOccurrences(of: "\"schema\":1", with: "\"schema\":99").utf8).write(to: group.metaURL)

        let state = resolve(day(["2027-01-15": 3]), meta: group.store.read(WidgetMeta.self))

        #expect(state.message == .openMemry)
        #expect(state.message?.text == "Open Memry")
    }

    @Test("the copy of the three message states")
    func copy() {
        #expect(WidgetMessage.openMemry.text == "Open Memry")
        #expect(WidgetMessage.update.text == "Open Memry to update")
        #expect(WidgetMessage.moduleOff(.tasks).text == "Tasks is turned off")
    }

    // MARK: Quick Actions

    @Test("quick actions dim where the app's link guard says the page is off")
    func quickActionsFollowTheModules() {
        let off = WidgetMeta.Features(inbox: false, journal: false, tasks: false, calendar: false)
        #expect(QuickAction.allCases.filter { $0.isOff(in: off) } == [.newTask, .journalToday, .inbox])
        #expect(QuickAction.allCases.filter { $0.isOff(in: .allOn) }.isEmpty)

        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let meta = sampleMeta(features: off)
        let entry = QuickActionTimeline.quickActions(QuickActionsConfigurationIntent(), meta: .found(meta), now: now)
        #expect(entry.entries.first?.features == off)
        let unread = QuickActionTimeline.quickAction(QuickActionConfigurationIntent(), meta: .unreadable, now: now)
        #expect(unread.entries.first?.features == .allOn)
    }
}
