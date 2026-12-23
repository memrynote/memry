import Foundation
import os

// #4932. A write a widget asked for, kept in `<group>/widgets/outbox/` until
// the app applies it to the vault. The widget extension cannot open the vault,
// so a tap appends an action here before it patches what the widget draws;
// the app replays the outbox through the core (`WidgetActionReplay`).
//
// One file per action, `<id>.json`, written the way snapshot files are: whole
// files only, at the vault's protection class, out of backups. The fields are
// a shipped format: an action this build writes replays on every later build.
// A field is added optional-with-default (`order`); any other change bumps
// `schema`.
// `WidgetSnapshotStore.clear()` removes the outbox with the folder.

/// One widget tap.
struct WidgetAction: Codable, Equatable, Sendable {
    /// The raw values are stored in outbox files and never change.
    enum Kind: String, Codable, Sendable {
        case completeTask
        case reopenTask
    }

    static let supportedSchema = 1

    var schema = WidgetAction.supportedSchema
    /// A UUID, and the file's name.
    var id: String
    /// The vault the widget showed. The app applies the action to this vault
    /// only.
    var vaultId: String
    /// When the widget was tapped, UTC with milliseconds, which orders two
    /// taps in one second.
    var createdAt: Date
    var kind: Kind
    var taskId: String
    /// The local wall clock of the tap, `YYYY-MM-DDTHH:MM:SS`, as the core's
    /// `complete(id:localNow:)` takes it.
    var localNow: String
    /// Orders taps within one boot whatever the wall clock does. Absent from
    /// files written before it, and when the boot session cannot be read.
    var order: Order?

    /// A boot session and a clock that only moves forward within it.
    struct Order: Codable, Equatable, Sendable {
        /// `kern.bootsessionuuid`: new on every boot.
        var boot: String
        /// `mach_continuous_time()`, which counts through sleep.
        var tick: UInt64

        /// Now, or nil when the boot session cannot be read.
        static func current() -> Order? {
            var size = 0
            guard sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0) == 0, size > 1 else { return nil }
            var bytes = [UInt8](repeating: 0, count: size)
            guard sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0) == 0 else { return nil }
            guard let boot = String(bytes: bytes.prefix { $0 != 0 }, encoding: .utf8), !boot.isEmpty else { return nil }
            return Order(boot: boot, tick: mach_continuous_time())
        }
    }

    init(
        id: String = UUID().uuidString, vaultId: String, createdAt: Date, kind: Kind, taskId: String,
        localNow: String, order: Order? = nil
    ) {
        self.id = id
        self.vaultId = vaultId
        self.createdAt = createdAt
        self.kind = kind
        self.taskId = taskId
        self.localNow = localNow
        self.order = order
    }
}

/// `<group>/widgets/outbox/`. The extension appends; the app reads and removes.
struct WidgetOutbox: Sendable {
    static let folderName = "outbox"

    /// An action older than this is dropped unapplied: the user has long
    /// seen the widget redraw from the vault.
    static let maxAge: TimeInterval = 7 * 24 * 3600

    /// `<group>/widgets/outbox`, or nil without a container.
    let folder: URL?

    init(_ files: WidgetSnapshotStore = .shared) {
        folder = files.folder?.appendingPathComponent(Self.folderName, isDirectory: true)
    }

    /// Writes the action's file and returns once it is on disk whole.
    func append(_ action: WidgetAction) throws {
        guard let folder else { throw WidgetSnapshotError.noContainer }
        try WidgetSnapshotStore.prepare(folder.deletingLastPathComponent())
        try WidgetSnapshotStore.prepare(folder)
        try Self.encoder.encode(action).write(to: url(action.id, in: folder), options: WidgetSnapshotStore.writeOptions)
    }

    /// Every action this build reads, oldest first. A file it cannot read (a
    /// device not unlocked since it started) stays where it is and is left
    /// out. One it reads but cannot decode (a newer schema or kind, a damaged
    /// file) stays until it is `maxAge` old by its file date, then goes.
    func pending(now: Date = Date()) -> [WidgetAction] {
        guard let folder,
              let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return [] }
        var actions: [WidgetAction] = []
        for name in names where name.hasSuffix(".json") {
            let url = folder.appendingPathComponent(name)
            guard let data = try? Data(contentsOf: url) else {
                Self.log.error("an outbox action could not be read")
                continue
            }
            guard let action = Self.decode(data) else {
                Self.expireUndecodable(url, now: now)
                continue
            }
            actions.append(action)
        }
        return Self.ordered(actions)
    }

    /// Oldest first by `createdAt`. The actions of one boot then take those
    /// same places in their `order.tick` order, so a wall clock stepped back
    /// between two taps does not swap them.
    static func ordered(_ actions: [WidgetAction]) -> [WidgetAction] {
        var sorted = actions.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
        let slots = Dictionary(grouping: sorted.indices.filter { sorted[$0].order != nil }) { sorted[$0].order?.boot }
        for places in slots.values {
            let inBoot = places.map { sorted[$0] }.sorted {
                ($0.order?.tick ?? 0, $0.id) < ($1.order?.tick ?? 0, $1.id)
            }
            for (place, action) in zip(places, inBoot) { sorted[place] = action }
        }
        return sorted
    }

    private static func expireUndecodable(_ url: URL, now: Date) {
        let written = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
        guard let written, now.timeIntervalSince(written) > maxAge else {
            log.error("an outbox action is not one this build reads")
            return
        }
        do {
            try FileManager.default.removeItem(at: url)
            log.error("an outbox action this build never read expired")
        } catch {
            log.fault("an expired outbox action stayed")
        }
    }

    /// Removes the action's file; nothing when there is none.
    func remove(_ id: String) throws {
        guard let folder else { throw WidgetSnapshotError.noContainer }
        let url = url(id, in: folder)
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        try FileManager.default.removeItem(at: url)
    }

    /// The action, or nil when its schema or kind is one this build does not
    /// know, or the bytes are not an action.
    static func decode(_ data: Data) -> WidgetAction? {
        guard let header = try? decoder.decode(Header.self, from: data),
              header.schema == WidgetAction.supportedSchema else { return nil }
        return try? decoder.decode(WidgetAction.self, from: data)
    }

    static func encode(_ action: WidgetAction) throws -> Data {
        try encoder.encode(action)
    }

    /// An id is a UUID; anything else is kept to one path component.
    private func url(_ id: String, in folder: URL) -> URL {
        let name = id.replacingOccurrences(of: "/", with: "_")
        return folder.appendingPathComponent("\(name).json")
    }

    private struct Header: Decodable {
        let schema: Int
    }

    static let log = Logger(subsystem: "com.memrynote.app.widgets", category: "outbox")

    private static let milliseconds = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(date.formatted(milliseconds))
        }
        return encoder
    }()

    /// Reads a date with or without its milliseconds.
    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            if let date = try? milliseconds.parse(text) { return date }
            return try Date.ISO8601FormatStyle().parse(text)
        }
        return decoder
    }()
}
