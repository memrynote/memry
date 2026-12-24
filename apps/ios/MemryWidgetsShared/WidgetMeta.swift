import Foundation

// #4922. `meta.json`: the settings a widget honors, mirrored by the app because
// the extension cannot read them. Clock format, date format and theme are not
// mirrored: widgets format dates the way the app's screens do and follow the
// system appearance.

/// A module a widget belongs to, as the app's Features settings name it.
enum WidgetModule: String, CaseIterable, Sendable {
    case inbox, journal, tasks, calendar

    /// The tab's title in the app.
    var title: String {
        switch self {
        case .inbox: String(localized: "Inbox")
        case .journal: String(localized: "Journal")
        case .tasks: String(localized: "Tasks")
        case .calendar: String(localized: "Calendar")
        }
    }

    /// The tab's symbol in the app (`VaultTab.symbol`).
    var symbol: String {
        switch self {
        case .inbox: "tray"
        case .journal: "book"
        case .tasks: "checkmark.circle"
        case .calendar: "calendar"
        }
    }
}

struct WidgetMeta: WidgetSnapshotFile, Equatable {
    static let fileName = "meta.json"
    static let supportedSchema = 1
    static let byteLimit: Int? = 16 * 1024

    /// The module switches of Settings › Features.
    struct Features: Codable, Equatable, Sendable {
        var inbox: Bool
        var journal: Bool
        var tasks: Bool
        var calendar: Bool

        static let allOn = Features(inbox: true, journal: true, tasks: true, calendar: true)

        func isOn(_ module: WidgetModule) -> Bool {
            switch module {
            case .inbox: inbox
            case .journal: journal
            case .tasks: tasks
            case .calendar: calendar
            }
        }
    }

    var schema = WidgetMeta.supportedSchema
    var vaultId: String
    var writtenAt: Date
    var features: Features
    /// The calendar's week start: 0 Sunday, 1 Monday.
    var calendarWeekStartsOn: Int
    /// The vault's accent, `#rrggbb`.
    var accentHex: String
    /// "Show Content in Widgets". Off: no file holds a title or an excerpt.
    var showContent: Bool
}

extension WidgetMeta {
    /// Reads `meta.json` for a provider and sets the extension's accent from
    /// it, so every entry built after this call draws in the vault's accent.
    /// The extension only: the app sets its own accent from the vault.
    static func loadForTimeline(from store: WidgetSnapshotStore = .shared) -> SnapshotRead<WidgetMeta> {
        let meta = store.read(WidgetMeta.self)
        AccentRuntime.set(AccentColor.palette(for: meta.value?.accentHex ?? AccentColor.defaultHex))
        return meta
    }
}
