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
    ///   - module: the module the widget belongs to.
    ///   - coversToday: whether the file holds today's day key.
    ///   - isEmpty: whether today's answer is empty.
    static func resolve(
        _ file: SnapshotRead<Value>,
        meta: SnapshotRead<WidgetMeta>,
        module: WidgetModule,
        coversToday: (Value) -> Bool,
        isEmpty: (Value) -> Bool
    ) -> WidgetState {
        guard let meta = meta.value else { return .noSnapshot }
        guard meta.features.isOn(module) else { return .moduleOff(module) }
        // A file of another vault is never shown under this vault's settings.
        guard let value = file.value, value.vaultId == meta.vaultId else { return .noSnapshot }
        guard coversToday(value) else { return .stale }
        return isEmpty(value) ? .empty : .content(value)
    }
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
    static let openMemry = "Open Memry"
    static let update = "Open Memry to update"

    static func moduleOff(_ module: WidgetModule) -> String {
        "\(module.title) is turned off"
    }
}
