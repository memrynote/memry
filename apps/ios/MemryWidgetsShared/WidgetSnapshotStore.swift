import Foundation
import Synchronization

// #4922. The snapshot the app writes for its widgets, in `<group>/widgets/`.
// The extension never opens the vault: it reads these files and nothing else.
// Each file is a JSON object holding `schema`, `vaultId` and `writtenAt`
// (UTC ISO 8601) beside its own fields. A file is a shipped format: a reader
// accepts what an older build wrote, a field is added optional-with-default,
// and any other change bumps `schema`. The files carry the vault's protection
// class and are written the way `ShareQueue` writes a drop.

/// One file of the snapshot.
protocol WidgetSnapshotFile: Codable, Sendable {
    /// The file's name in the snapshot folder.
    static var fileName: String { get }
    /// The only `schema` this build reads.
    static var supportedSchema: Int { get }
    static var byteLimit: Int? { get }
    var schema: Int { get }
    var vaultId: String { get }
    var writtenAt: Date { get set }
}

extension WidgetSnapshotFile {
    static var byteLimit: Int? { nil }
}

/// What reading one snapshot file found.
enum SnapshotRead<Value> {
    case found(Value)
    /// No file: the app has not written it, or a sign-out or a vault switch
    /// removed the folder.
    case missing
    /// The file could not be read or decoded. A device not unlocked since it
    /// started cannot read a file at this protection class either.
    case unreadable
    /// The file's `schema` is one this build does not know.
    case incompatible

    var value: Value? {
        if case let .found(value) = self { value } else { nil }
    }
}

/// Owns `<group>/widgets/`. The app writes and clears it; the extension reads it.
final class WidgetSnapshotStore: Sendable {
    static let appGroup = "group.com.memrynote.app"
    static let folderName = "widgets"

    /// The app group's store, or a store that holds nothing where the
    /// entitlement is missing.
    static let shared = WidgetSnapshotStore(
        root: FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
    )

    /// `<root>/widgets`, or nil without a container.
    let folder: URL?

    /// Bumped by every `clear()`. A writer records it when it starts, and a
    /// write made for an older value is dropped, so nothing a run started
    /// before a sign-out or a vault switch lands after the clear.
    private let state = Mutex<UInt64>(0)

    init(root: URL?) {
        folder = root?.appendingPathComponent(Self.folderName, isDirectory: true)
    }

    var generation: UInt64 { state.withLock { $0 } }

    // MARK: Reading

    func read<File: WidgetSnapshotFile>(_ type: File.Type) -> SnapshotRead<File> {
        guard let url = folder?.appendingPathComponent(File.fileName),
              FileManager.default.fileExists(atPath: url.path) else { return .missing }
        guard let data = try? Self.readBytes(url, limit: File.byteLimit) else { return .unreadable }
        return Self.decode(data)
    }

    /// WidgetKit's edit sheets read consent after the catalog, so a newly
    /// published meta file takes effect even while the catalog is still old.
    func readCatalog<File: WidgetSnapshotFile>(
        _ type: File.Type, module: WidgetModule? = nil, requiresContent: Bool = false
    ) -> (file: File?, showContent: Bool) {
        let file = read(type).value
        guard let meta = read(WidgetMeta.self).value, file?.vaultId == meta.vaultId,
              module.map(meta.features.isOn) != false,
              !requiresContent || meta.showContent else { return (nil, false) }
        return (file, meta.showContent)
    }

    private static func readBytes(_ url: URL, limit: Int?) throws -> Data {
        guard let limit else { return try Data(contentsOf: url) }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: limit + 1) ?? Data()
        guard data.count <= limit else { throw WidgetSnapshotError.tooLarge }
        return data
    }

    static func decode<File: WidgetSnapshotFile>(_ data: Data) -> SnapshotRead<File> {
        if let limit = File.byteLimit, data.count > limit { return .unreadable }
        guard let header = try? decoder.decode(Header.self, from: data) else { return .unreadable }
        guard header.schema == File.supportedSchema else { return .incompatible }
        guard let file = try? decoder.decode(File.self, from: data) else { return .unreadable }
        return .found(file)
    }

    // MARK: Writing (app)

    /// Writes `value` when its bytes differ from the file's, `writtenAt` aside,
    /// or when the file's `writtenAt` is `refresh` or more older than
    /// `value`'s: a widget calls a file stale by its age, so an unchanged
    /// file still moves its `writtenAt`, at most once per `refresh`.
    ///
    /// - Parameter generation: the `generation` the caller started under. A
    ///   `clear()` since then drops the write.
    /// - Returns: whether the file changed.
    @discardableResult
    func write<File: WidgetSnapshotFile>(_ value: File, generation: UInt64? = nil) throws -> Bool {
        guard let folder else { throw WidgetSnapshotError.noContainer }
        return try state.withLock { current in
            if let generation, generation != current { return false }
            let url = folder.appendingPathComponent(File.fileName)
            if let existing = try? Self.readBytes(url, limit: File.byteLimit),
               let header = try? Self.decoder.decode(Header.self, from: existing),
               let writtenAt = header.writtenAt,
               value.writtenAt.timeIntervalSince(writtenAt) < Self.refresh {
                var same = value
                same.writtenAt = writtenAt
                if try Self.encoder.encode(same) == existing { return false }
            }
            let bytes = try Self.encoder.encode(value)
            if let limit = File.byteLimit, bytes.count > limit { throw WidgetSnapshotError.tooLarge }
            try Self.prepare(folder)
            try bytes.write(to: url, options: Self.writeOptions)
            return true
        }
    }

    /// Removes `File`'s file.
    ///
    /// - Parameter generation: as for ``write(_:generation:)``: a `clear()`
    ///   since then leaves the folder alone.
    /// - Returns: whether a file was removed.
    @discardableResult
    func remove<File: WidgetSnapshotFile>(_ type: File.Type, generation: UInt64? = nil) throws -> Bool {
        guard let folder else { throw WidgetSnapshotError.noContainer }
        return try state.withLock { current in
            if let generation, generation != current { return false }
            let url = folder.appendingPathComponent(File.fileName)
            guard FileManager.default.fileExists(atPath: url.path) else { return false }
            try FileManager.default.removeItem(at: url)
            return true
        }
    }

    /// Removes the folder, the outbox in it included. The generation moves
    /// first, so a failed removal still stops every write started before it.
    func clear() throws {
        try state.withLock { current in
            current &+= 1
            guard let folder, FileManager.default.fileExists(atPath: folder.path) else { return }
            try FileManager.default.removeItem(at: folder)
        }
    }

    /// The folder at the vault's protection class, out of backups like the
    /// vault's own folder.
    static func prepare(_ folder: URL) throws {
        guard !FileManager.default.fileExists(atPath: folder.path) else { return }
        try FileManager.default.createDirectory(
            at: folder,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: protection]
        )
        var target = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try target.setResourceValues(values)
    }

    private struct Header: Decodable {
        let schema: Int
        let writtenAt: Date?
    }

    /// How long an unchanged file keeps its `writtenAt`.
    static let refresh: TimeInterval = 3_600

    /// The vault's class (`Memry.entitlements`): readable by background work
    /// after the first unlock since boot.
    static let protection = FileProtectionType.completeUntilFirstUserAuthentication
    /// Whole files only, at `protection`: written beside the file and renamed.
    static let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]

    /// Sorted keys, so the same value always encodes to the same bytes.
    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
}

enum WidgetSnapshotError: Error {
    /// No app group container: the entitlement is missing.
    case noContainer
    case tooLarge
}
