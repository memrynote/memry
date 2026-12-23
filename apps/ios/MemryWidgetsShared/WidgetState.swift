import Foundation

// #4922. The states every data widget draws. A widget resolves its state first
// and draws its content only for `.content`.

enum WidgetState<Value> {
    case content(Value)
    /// The module has nothing for today.
    case empty
    /// No snapshot this build can read: never written, cleared by a sign-out
    /// or a vault switch, unreadable, or from an unknown `schema`.
    case noSnapshot
    /// The snapshot has no answer for today: the app has not run for longer
    /// than the snapshot covers.
    case stale
    case moduleOff(WidgetModule)

    /// What the shared message view says, for the three states that have no
    /// content of their own.
    var message: WidgetMessage? {
        switch self {
        case .noSnapshot: .openMemry
        case .stale: .update
        case let .moduleOff(module): .moduleOff(module)
        case .content, .empty: nil
        }
    }
}

extension WidgetState where Value: WidgetSnapshotFile {
    /// Resolves a data widget's state.
    ///
    /// - Parameters:
    ///   - file: the widget's own snapshot file.
    ///   - meta: `meta.json`, which names the vault and the module switches.
    ///   - module: the module the widget belongs to; nil for Notes, which
    ///     has no switch.
    ///   - coversToday: whether the file holds today's day key.
    ///   - isEmpty: whether today's answer is empty.
    static func resolve(
        _ file: SnapshotRead<Value>,
        meta: SnapshotRead<WidgetMeta>,
        module: WidgetModule?,
        coversToday: (Value) -> Bool,
        isEmpty: (Value) -> Bool
    ) -> WidgetState {
        guard let meta = meta.value else { return .noSnapshot }
        if let module, !meta.features.isOn(module) { return .moduleOff(module) }
        // A file of another vault is never shown under this vault's settings.
        guard let value = file.value, value.vaultId == meta.vaultId else { return .noSnapshot }
        guard coversToday(value) else { return .stale }
        return isEmpty(value) ? .empty : .content(value)
    }

    /// #4928. Resolves the state of a file that holds no days (Inbox, Notes):
    /// it is shown until `staleAt`, then it asks for the app.
    static func resolve(
        _ file: SnapshotRead<Value>,
        meta: SnapshotRead<WidgetMeta>,
        module: WidgetModule?,
        at date: Date,
        isEmpty: (Value) -> Bool
    ) -> WidgetState {
        resolve(file, meta: meta, module: module, coversToday: { date < $0.staleAt }, isEmpty: isEmpty)
    }
}

extension WidgetSnapshotFile {
    /// How long after `writtenAt` a widget shows a file that holds no days.
    static var lifetime: TimeInterval { 7 * 86_400 }

    /// When a widget stops showing a file that holds no days.
    var staleAt: Date { writtenAt.addingTimeInterval(Self.lifetime) }
}

/// The one line of the shared message view.
enum WidgetMessage: Equatable, Sendable {
    case openMemry
    case update
    case moduleOff(WidgetModule)
    /// #4931. Every module a widget composes is turned off.
    case modulesOff([WidgetModule])

    var text: String {
        switch self {
        case .openMemry: WidgetCopy.openMemry
        case .update: WidgetCopy.update
        case let .moduleOff(module): WidgetCopy.moduleOff(module)
        case let .modulesOff(modules): WidgetCopy.modulesOff(modules)
        }
    }
}

enum WidgetCopy {
    static let openMemry = String(localized: "Open Memry")
    static let update = String(localized: "Open Memry to update")

    static func moduleOff(_ module: WidgetModule) -> String {
        String(localized: "\(module.title) is turned off")
    }
}
