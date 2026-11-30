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
