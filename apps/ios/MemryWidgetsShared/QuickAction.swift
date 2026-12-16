import Foundation

// #4920. A shortcut the Quick Actions and Quick Action widgets open. Each
// placed widget stores the raw value of its choice, so the raw values never
// change. `QuickActionOptions` lists the cases in the widget's edit sheet.

enum QuickAction: String, CaseIterable, Sendable {
    case newTask, newNote, capture, journalToday, search, inbox

    var title: String {
        switch self {
        case .newTask: QuickActionCopy.newTask
        case .newNote: QuickActionCopy.newNote
        case .capture: QuickActionCopy.capture
        case .journalToday: QuickActionCopy.journalToday
        case .search: QuickActionCopy.search
        case .inbox: QuickActionCopy.inbox
        }
    }

    var symbol: String {
        switch self {
        case .newTask: "checkmark.circle.badge.plus"
        case .newNote: "square.and.pencil"
        case .capture: "tray.and.arrow.down"
        case .journalToday: "book"
        case .search: "magnifyingglass"
        case .inbox: "tray"
        }
    }

    /// The module whose switch gates this action, as the app's link guard
    /// decides it (`VaultAppLinkRouting.availabilityMissing`). A capture with
    /// no kind and a new note are never gated by a module switch.
    var module: WidgetModule? {
        switch self {
        case .newTask: .tasks
        case .journalToday: .journal
        case .inbox: .inbox
        case .newNote, .capture, .search: nil
        }
    }

    /// Whether `features` turns this action's module off.
    func isOff(in features: WidgetMeta.Features) -> Bool {
        module.map { !features.isOn($0) } ?? false
    }

    var link: AppLink {
        switch self {
        case .newTask: AppLink(destination: .newTask)
        case .newNote: AppLink(destination: .newNote)
        case .capture: AppLink(destination: .capture(kind: nil))
        case .journalToday: AppLink(destination: .journalToday)
        case .search: AppLink(destination: .search)
        case .inbox: AppLink(destination: .inbox)
        }
    }
}

/// The app's names for these actions: `CommandCopy`, `QuickCaptureCopy` and
/// `InboxCopy`, which the extension cannot compile. `QuickActionWidgetTests`
/// holds them equal. The app has no name for `journalToday`, so the widget
/// owns that copy.
enum QuickActionCopy {
    static let newTask = String(localized: "New Task")
    static let newNote = String(localized: "New Note")
    static let capture = String(localized: "Quick Capture")
    static let journalToday = String(localized: "Today's Journal")
    static let search = String(localized: "Search")
    static let inbox = String(localized: "Inbox")

    static let quickActionsName = String(localized: "Quick Actions")
    static let quickActionsDescription = String(localized: "Start a task, a note, a capture or a search.")
    static let quickActionName = String(localized: "Quick Action")
    static let quickActionDescription = String(localized: "Open Memry on one shortcut.")
}
