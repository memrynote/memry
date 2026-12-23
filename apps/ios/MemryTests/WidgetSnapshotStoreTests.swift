import Foundation
import Testing

@testable import Memry

// #4922. The widget snapshot's file store, through real files in a temporary
// directory: what the extension reads back from each kind of file on disk,
// and what the app's writes and clears leave there.

/// A temporary app group root, removed when the test ends.
final class TemporaryGroup {
    let root: URL
    let store: WidgetSnapshotStore

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("widget-group-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        store = WidgetSnapshotStore(root: root)
    }

    deinit { try? FileManager.default.removeItem(at: root) }

    var folder: URL { root.appendingPathComponent("widgets", isDirectory: true) }
    var metaURL: URL { folder.appendingPathComponent("meta.json") }

    /// Every byte under the group root, files of any name included.
    func allBytes() throws -> Data {
        var bytes = Data()
        let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
        while let url = files?.nextObject() as? URL {
            if let data = FileManager.default.contents(atPath: url.path) { bytes.append(data) }
        }
        return bytes
    }
}

func sampleMeta(
    vaultId: String = "vault-1",
    at seconds: TimeInterval = 1_800_000_000,
    features: WidgetMeta.Features = .allOn,
    showContent: Bool = true
) -> WidgetMeta {
    WidgetMeta(
        vaultId: vaultId,
        writtenAt: Date(timeIntervalSince1970: seconds),
        features: features,
        calendarWeekStartsOn: 1,
        accentHex: "#6366f1",
        showContent: showContent
    )
}

@Suite("Widget snapshot store")
struct WidgetSnapshotStoreTests {
    @Test("a written file reads back as the value, with schema, vaultId and a UTC writtenAt")
    func roundTrip() throws {
        let group = try TemporaryGroup()
        let meta = sampleMeta()

        #expect(try group.store.write(meta))

        #expect(group.store.read(WidgetMeta.self).value == meta)
        let object = try #require(
            try JSONSerialization.jsonObject(with: Data(contentsOf: group.metaURL)) as? [String: Any]
        )
        #expect(object["schema"] as? Int == 1)
        #expect(object["vaultId"] as? String == "vault-1")
        #expect(object["writtenAt"] as? String == "2027-01-15T08:00:00Z")
    }

    /// `meta.json` schema 1 is a shipped format: the app of one build writes
    /// it and the extension of another reads it. Its key names and bytes are
    /// pinned here, and a newer build's file with fields this one does not
    /// know still reads.
    @Test("meta.json schema 1 keeps its key names, and a newer file with extra fields still reads")
    func metaSchemaOne() throws {
        let group = try TemporaryGroup()
        let schemaOne = ##"{"accentHex":"#6366f1","calendarWeekStartsOn":1,"##
            + ##""features":{"calendar":true,"inbox":true,"journal":true,"tasks":true},"##
            + ##""schema":1,"showContent":true,"vaultId":"vault-1","writtenAt":"2027-01-15T08:00:00Z"}"##

        try group.store.write(sampleMeta())

        let written = try Data(contentsOf: group.metaURL)
        #expect(String(bytes: written, encoding: .utf8) == schemaOne)
        let object = try #require(try JSONSerialization.jsonObject(with: written) as? [String: Any])
        #expect(Set(object.keys) == [
            "schema", "vaultId", "writtenAt", "features", "calendarWeekStartsOn", "accentHex", "showContent"
        ])
        let features = try #require(object["features"] as? [String: Any])
        #expect(Set(features.keys) == ["inbox", "journal", "tasks", "calendar"])
        #expect((WidgetSnapshotStore.decode(Data(schemaOne.utf8)) as SnapshotRead<WidgetMeta>).value == sampleMeta())

        let newer = schemaOne
            .replacingOccurrences(of: #""calendar":true,"#, with: #""calendar":true,"projects":false,"#)
            .replacingOccurrences(of: #""schema":1,"#, with: #""schema":1,"density":"compact","#)
        #expect((WidgetSnapshotStore.decode(Data(newer.utf8)) as SnapshotRead<WidgetMeta>).value == sampleMeta())
    }

    @Test("no file reads as missing, and a store with no container holds nothing")
    func missing() throws {
        let group = try TemporaryGroup()
        guard case .missing = group.store.read(WidgetMeta.self) else {
            Issue.record("an absent file did not read as missing")
            return
        }
        let homeless = WidgetSnapshotStore(root: nil)
        guard case .missing = homeless.read(WidgetMeta.self) else {
            Issue.record("a store without a container did not read as missing")
            return
        }
        #expect(throws: WidgetSnapshotError.self) { try homeless.write(sampleMeta()) }
    }

    @Test("a schema this build does not know reads as incompatible")
    func unknownSchema() throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())
        let text = try String(contentsOf: group.metaURL, encoding: .utf8)
            .replacingOccurrences(of: "\"schema\":1", with: "\"schema\":99")
        try Data(text.utf8).write(to: group.metaURL)

        guard case .incompatible = group.store.read(WidgetMeta.self) else {
            Issue.record("schema 99 did not read as incompatible")
            return
        }
    }

    @Test("a half-written or garbled file reads as unreadable")
    func unreadable() throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())
        let whole = try Data(contentsOf: group.metaURL)
        for broken in [whole.prefix(whole.count / 2), Data("not json".utf8), Data(#"{"schema":1}"#.utf8)] {
            try broken.write(to: group.metaURL)
            guard case .unreadable = group.store.read(WidgetMeta.self) else {
                Issue.record("\(String(bytes: broken, encoding: .utf8) ?? "?") did not read as unreadable")
                return
            }
        }
    }

    @Test("a value that differs only in writtenAt is not written again")
    func unchangedBytesSkipTheWrite() throws {
        let group = try TemporaryGroup()
        #expect(try group.store.write(sampleMeta(at: 1_800_000_000)))
        let before = try FileManager.default.attributesOfItem(atPath: group.metaURL.path)[.systemFileNumber]

        #expect(try group.store.write(sampleMeta(at: 1_800_000_600)) == false)

        let after = try FileManager.default.attributesOfItem(atPath: group.metaURL.path)[.systemFileNumber]
        #expect(after as? Int == before as? Int, "the file was replaced")
        #expect(group.store.read(WidgetMeta.self).value?.writtenAt == Date(timeIntervalSince1970: 1_800_000_000))

        #expect(try group.store.write(sampleMeta(at: 1_800_000_900, showContent: false)))
        #expect(group.store.read(WidgetMeta.self).value?.showContent == false)
    }

    /// A file with no day-keyed data keeps its bytes for days. Its `writtenAt`
    /// still has to move, or the widget calls it stale a week after the first
    /// write: an unchanged value is skipped only within the hour.
    @Test("an unchanged value is skipped within the hour and written again past it")
    func unchangedBytesRefreshWrittenAtHourly() throws {
        let group = try TemporaryGroup()
        let start: TimeInterval = 1_800_000_000
        #expect(try group.store.write(sampleMeta(at: start)))

        #expect(try group.store.write(sampleMeta(at: start + 3_599)) == false)
        #expect(group.store.read(WidgetMeta.self).value?.writtenAt == Date(timeIntervalSince1970: start))

        #expect(try group.store.write(sampleMeta(at: start + 6 * 86_400)))
        #expect(group.store.read(WidgetMeta.self).value?.writtenAt == Date(timeIntervalSince1970: start + 6 * 86_400))
    }

    @Test("files are written whole, at the vault's protection class, in a folder kept out of backups")
    func writeDiscipline() throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())

        // The simulator applies no protection class and reads none back
        // (`FileProtectionTests`), so the class is pinned where the writes take
        // it from; a device shows it on the file (#4946).
        #expect(WidgetSnapshotStore.protection == .completeUntilFirstUserAuthentication)
        #expect(WidgetSnapshotStore.writeOptions.contains(.atomic))
        #expect(WidgetSnapshotStore.writeOptions.contains(.completeFileProtectionUntilFirstUserAuthentication))
        #expect(try group.folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        // `.atomic` writes beside the file and renames: no temporary is left.
        let names = try FileManager.default.contentsOfDirectory(atPath: group.folder.path)
        #expect(names == ["meta.json"])
    }

    @Test("clear removes the folder, the outbox in it included, and is idempotent")
    func clear() throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())
        let outbox = group.folder.appendingPathComponent("outbox", isDirectory: true)
        try FileManager.default.createDirectory(at: outbox, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: outbox.appendingPathComponent("a.json"))

        try group.store.clear()
        try group.store.clear()

        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
        guard case .missing = group.store.read(WidgetMeta.self) else {
            Issue.record("a cleared snapshot still read as present")
            return
        }
    }

    /// A clear that fails leaves the old vault's files in the group. It runs
    /// again at the next launch or vault open, and only then: with no failed
    /// clear behind it, the retry keeps the snapshot.
    @Test("a failed clear runs again at the next retry, and a retry with none behind it keeps the snapshot")
    func aFailedClearIsRetried() throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())
        WidgetSnapshots.retryFailedClear(group.store)
        #expect(group.store.read(WidgetMeta.self).value == sampleMeta())

        // A folder whose entries cannot be removed: the clear fails part way.
        let fileManager = FileManager.default
        try fileManager.setAttributes([.posixPermissions: 0o555], ofItemAtPath: group.folder.path)
        defer { try? fileManager.setAttributes([.posixPermissions: 0o755], ofItemAtPath: group.folder.path) }
        WidgetSnapshots.clear(group.store)
        #expect(group.store.read(WidgetMeta.self).value == sampleMeta(), "the removal did not fail")

        WidgetSnapshots.retryFailedClear(group.store)
        #expect(group.store.read(WidgetMeta.self).value == sampleMeta())

        try fileManager.setAttributes([.posixPermissions: 0o755], ofItemAtPath: group.folder.path)
        WidgetSnapshots.retryFailedClear(group.store)
        #expect(!fileManager.fileExists(atPath: group.folder.path))

        try group.store.write(sampleMeta())
        WidgetSnapshots.retryFailedClear(group.store)
        #expect(group.store.read(WidgetMeta.self).value == sampleMeta(), "a retry ran with no failed clear behind it")
    }

    @Test("a write started before a clear does not land after it")
    func clearRetiresEarlierGenerations() throws {
        let group = try TemporaryGroup()
        let started = group.store.generation
        try group.store.clear()

        #expect(try group.store.write(sampleMeta(), generation: started) == false)
        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
        #expect(try group.store.write(sampleMeta(), generation: group.store.generation))
    }
}
